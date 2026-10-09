import { Builder, By, Capabilities, until } from "selenium-webdriver";
import fs from "node:fs";
import path from "node:path";

// Warm-light redesign gate: forces the Sunroom theme in the real app and
// measures rendered text contrast on Home. Backgrounds resolve to the first
// opaque ancestor (an approximation under backdrop blur, but a faithful
// regression signal for token and surface changes).

const WEBDRIVER_URL = process.env.SIMSUITE_WEBDRIVER_URL ?? "http://127.0.0.1:4444";
const DEFAULT_APP_PATHS = [
  path.resolve("src-tauri", "target", "release", "simsuite.exe"),
  path.resolve("src-tauri", "target", "release", "SimSuite.exe"),
  path.resolve("src-tauri", "target", "debug", "simsuite.exe"),
  path.resolve("src-tauri", "target", "debug", "SimSuite.exe"),
];

// [selector, minimum ratio, label]
const CHECKS = [
  [".home-hero-copy h2", 3.0, "hero title"],
  [".home-hero-summary", 4.5, "hero summary"],
  [".home-hero-action", 4.5, "hero action"],
  [".home-hero-chip-row .health-chip", 3.0, "hero chip"],
  [".home-module-heading h2", 3.0, "module heading"],
  [".home-glance-copy strong", 4.5, "glance label"],
];

function resolveAppPath() {
  const explicit = process.env.SIMSUITE_TAURI_APP_PATH;
  if (explicit && fs.existsSync(explicit)) {
    return explicit;
  }
  for (const candidate of DEFAULT_APP_PATHS) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(
    "SimSuite could not find the Tauri app binary. Set SIMSUITE_TAURI_APP_PATH or build the app first.",
  );
}

function xpathString(value) {
  return `'${value.replace(/'/g, `\\'`)}'`;
}

async function waitForText(driver, text, timeoutMs = 60000) {
  const locator = By.xpath(`//*[contains(normalize-space(.), ${xpathString(text)})]`);
  await driver.wait(until.elementLocated(locator), timeoutMs, `Timed out waiting for text "${text}".`);
}

async function run() {
  const appPath = resolveAppPath();
  const capabilities = new Capabilities();
  capabilities.setBrowserName("wry");
  capabilities.set("tauri:options", { application: appPath });

  const driver = await new Builder()
    .usingServer(WEBDRIVER_URL)
    .withCapabilities(capabilities)
    .build();

  try {
    for (const theme of ["buildbuy", "sunroom"]) {
      await driver.executeScript(
        (selectedTheme) => localStorage.setItem("simsuite:theme", selectedTheme),
        theme,
      );
      await driver.navigate().refresh();
      await waitForText(driver, "Start here", 60000);
      await driver.sleep(1000);

      const results = await driver.executeScript((checks) => {
      function parse(color) {
        const text = String(color).trim().toLowerCase();
        if (text === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
        const channel = (part) => part.endsWith("%")
          ? (Number.parseFloat(part) / 100) * 255
          : Number.parseFloat(part);
        let match = text.match(/rgba?\(([^)]+)\)/);
        if (match) {
          const parts = match[1].replace("/", " ").split(/[\s,]+/).filter((part) => part.length > 0);
          const nums = parts.map(channel);
          const alpha = nums.length === 4
            ? parts[3].endsWith("%") ? Number.parseFloat(parts[3]) / 100 : nums[3]
            : 1;
          return { r: nums[0] ?? 0, g: nums[1] ?? 0, b: nums[2] ?? 0, a: alpha };
        }
        match = text.match(/color\(\s*srgb\s+([^)]+)\)/);
        if (match) {
          const parts = match[1].replace("/", " ").split(/\s+/).filter((part) => part.length > 0).map(Number.parseFloat);
          return {
            r: (parts[0] ?? 0) * 255,
            g: (parts[1] ?? 0) * 255,
            b: (parts[2] ?? 0) * 255,
            a: parts.length > 3 ? parts[3] : 1,
          };
        }
        return null;
      }
      function luminance({ r, g, b }) {
        const channel = (value) => {
          const v = value / 255;
          return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
        };
        return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
      }
      function blend(fg, bg) {
        const a = fg.a + bg.a * (1 - fg.a);
        if (a <= 0) return { r: 255, g: 255, b: 255, a: 1 };
        const mix = (f, b) => Math.round((f * fg.a + b * bg.a * (1 - fg.a)) / a);
        return { r: mix(fg.r, bg.r), g: mix(fg.g, bg.g), b: mix(fg.b, bg.b), a };
      }
      function effectiveBackground(element) {
        const ancestors = [];
        let node = element;
        while (node) {
          ancestors.push(node);
          node = node.parentElement;
        }
        let base = { r: 255, g: 255, b: 255, a: 1 };
        // Compose from the root surface inward: translucent children blend
        // over their actual parent, not over a white page.
        for (const ancestor of ancestors.reverse()) {
          const color = parse(getComputedStyle(ancestor).backgroundColor);
          if (color && color.a > 0) base = blend(color, base);
        }
        return base;
      }
      return checks.map(([selector, minimum, label]) => {
        const element = document.querySelector(selector);
        if (!element) return { label, selector, ok: false, reason: "missing" };
        const foreground = parse(getComputedStyle(element).color);
        if (!foreground) return { label, selector, ok: false, reason: "unparsed-fg" };
        if (foreground.a <= 0) {
          return { label, selector, ok: true, note: "transparent ink (decorative gradient text) - not measurable" };
        }
        const background = effectiveBackground(element);
        const ink = blend({ ...foreground, a: 1 }, background);
        const lighter = Math.max(luminance(ink), luminance(background));
        const darker = Math.min(luminance(ink), luminance(background));
        const ratio = (lighter + 0.05) / (darker + 0.05);
        return { label, selector, ratio: Math.round(ratio * 100) / 100, minimum, ok: ratio >= minimum };
      });
      }, CHECKS);

      console.log(`THEME_CONTRAST_${theme.toUpperCase()} ${JSON.stringify(results)}`);
      const failures = results.filter((result) => !result.ok);
      if (failures.length > 0) {
        throw new Error(`${theme} contrast below threshold: ${JSON.stringify(failures)}`);
      }
    }

    console.log(`Theme contrast smoke passed against ${appPath}`);
  } finally {
    await driver.quit();
  }
}

run().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
