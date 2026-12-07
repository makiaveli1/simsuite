import { Builder, By, Capabilities, until } from "selenium-webdriver";
import fs from "node:fs";
import path from "node:path";

// Warm-light redesign gate: forces the Build/Buy and Sunroom themes in the
// real app and measures rendered text contrast on Home and Health. The page canvas uses layered
// background images, so the contrast check seeds transparent ancestor stacks from the active
// theme's opaque --bg token. (Backdrop blur remains an approximation.)

const WEBDRIVER_URL = process.env.SIMSUITE_WEBDRIVER_URL ?? "http://127.0.0.1:4444";
const DEFAULT_APP_PATHS = [
  path.resolve("src-tauri", "target", "release", "simsuite.exe"),
  path.resolve("src-tauri", "target", "release", "SimSuite.exe"),
  path.resolve("src-tauri", "target", "debug", "simsuite.exe"),
  path.resolve("src-tauri", "target", "debug", "SimSuite.exe"),
];

// [selector, minimum ratio, label]
const HOME_CHECKS = [
  [".home-hero-copy h2", 3.0, "hero title"],
  [".home-hero-summary", 4.5, "hero summary"],
  [".home-hero-action", 4.5, "hero action"],
  [".home-hero-chip-row .health-chip", 3.0, "hero chip"],
  [".home-module-heading h2", 3.0, "module heading"],
  [".home-glance-copy strong", 4.5, "glance label"],
];
const HEALTH_CHECKS = [
  [".health-verdict", 4.5, "health verdict"],
  [".health-row-label", 4.5, "health area label"],
  [".health-row-fact", 4.5, "health area facts"],
  [".health-chip", 4.5, "health status"],
  [".health-row-action", 4.5, "health next action"],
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

      const backdropMotion = await driver.executeAsyncScript((done) => {
        const backdrop = document.querySelector(".theme-backdrop");
        if (!backdrop) {
          done({ error: "ThemeBackdrop missing" });
          return;
        }
        let styleMutations = 0;
        const observer = new MutationObserver((records) => {
          styleMutations += records.filter((record) => record.attributeName === "style").length;
        });
        observer.observe(backdrop, {
          attributes: true,
          attributeFilter: ["style"],
          subtree: true,
        });
        setTimeout(() => {
          observer.disconnect();
          const layers = [...backdrop.querySelectorAll(
            ".theme-backdrop-orb-a, .theme-backdrop-orb-b, .theme-backdrop-band, .theme-backdrop-pulse, .theme-backdrop-trace",
          )];
          const styles = layers.map((layer) => getComputedStyle(layer));
          done({
            styleMutations,
            animationNames: styles.map((style) => style.animationName),
            animationDurations: styles.map((style) => style.animationDuration),
            reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
          });
        }, 1500);
      });
      console.log(`BACKDROP_MOTION_${theme.toUpperCase()} ${JSON.stringify(backdropMotion)}`);
      if (backdropMotion.error) {
        throw new Error(backdropMotion.error);
      }
      if (backdropMotion.styleMutations > 0) {
        throw new Error(`ThemeBackdrop made ${backdropMotion.styleMutations} inline-style mutations in 1.5s.`);
      }
      const allCssAnimationsActive =
        backdropMotion.animationNames.length === 5 &&
        backdropMotion.animationNames.every((name) => name !== "none");
      if (!backdropMotion.reducedMotion && !allCssAnimationsActive) {
        throw new Error("All ThemeBackdrop layers should remain animated when reduced motion is not requested.");
      }
      if (backdropMotion.reducedMotion && backdropMotion.animationNames.some((name) => name !== "none")) {
        throw new Error("ThemeBackdrop CSS animations must honor prefers-reduced-motion.");
      }
      if (!backdropMotion.reducedMotion) {
        const expectedDurations = theme === "buildbuy"
          ? [16, 20, 18, 9, 12.96]
          : [22, 26, 24, 10, 17.28];
        const actualDurations = backdropMotion.animationDurations.map(Number.parseFloat);
        if (actualDurations.some((duration, index) => Math.abs(duration - expectedDurations[index]) > 0.01)) {
          throw new Error(
            `ThemeBackdrop ${theme} animation durations changed: ${JSON.stringify(actualDurations)}.`,
          );
        }
      }

      const measureContrast = async (checks) => driver.executeScript((checks) => {
      function parse(color) {
        const text = String(color).trim().toLowerCase();
        if (text === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
        const hexMatch = text.match(/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/);
        if (hexMatch) {
          const hex = hexMatch[1];
          const short = hex.length <= 4;
          const channel = (index) => Number.parseInt(
            short ? hex[index] + hex[index] : hex.slice(index * 2, index * 2 + 2),
            16,
          );
          const alphaIndex = short ? 3 : 6;
          const hasAlpha = hex.length === 4 || hex.length === 8;
          const alpha = hasAlpha
            ? Number.parseInt(
                short ? hex[alphaIndex] + hex[alphaIndex] : hex.slice(alphaIndex, alphaIndex + 2),
                16,
              ) / 255
            : 1;
          return { r: channel(0), g: channel(1), b: channel(2), a: alpha };
        }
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
        const canvas = parse(getComputedStyle(document.documentElement).getPropertyValue("--bg"));
        let base = canvas ? { ...canvas, a: 1 } : { r: 255, g: 255, b: 255, a: 1 };
        // The body canvas is composed from CSS background images; its backgroundColor
        // is transparent, so begin with the theme's explicit opaque canvas token.
        // Compose from the root surface inward: translucent children blend over
        // their theme canvas, not the browser's white default.
        for (const ancestor of ancestors.reverse()) {
          const color = parse(getComputedStyle(ancestor).backgroundColor);
          if (color && color.a > 0) base = blend(color, base);
        }
        return base;
      }
      return checks.map(([selector, minimum, label]) => {
        const element = document.querySelector(selector);
        if (!element) return { label, selector, ok: false, reason: "missing" };
        const elementStyle = getComputedStyle(element);
        const foreground = parse(elementStyle.color);
        if (!foreground) return { label, selector, ok: false, reason: "unparsed-fg" };
        if (foreground.a <= 0) {
          return { label, selector, ok: true, note: "transparent ink (decorative gradient text) - not measurable" };
        }
        const background = effectiveBackground(element);
        const ink = blend({ ...foreground, a: 1 }, background);
        const lighter = Math.max(luminance(ink), luminance(background));
        const darker = Math.min(luminance(ink), luminance(background));
        const ratio = (lighter + 0.05) / (darker + 0.05);
        const diagnostics = selector.startsWith(".health-")
          ? {
              foregroundCss: elementStyle.color,
              elementBackgroundCss: elementStyle.backgroundColor,
              elementBackgroundImage: elementStyle.backgroundImage,
              bodyBackgroundCss: getComputedStyle(document.body).backgroundColor,
              bodyBackgroundImage: getComputedStyle(document.body).backgroundImage,
              rootBackground: getComputedStyle(document.documentElement).getPropertyValue("--bg").trim(),
              rootBackgroundDeep: getComputedStyle(document.documentElement).getPropertyValue("--bg-deep").trim(),
              effectiveBackground: background,
            }
          : {};
        return {
          label,
          selector,
          ratio: Math.round(ratio * 100) / 100,
          minimum,
          ok: ratio >= minimum,
          ...diagnostics,
        };
      });
      }, checks);
      const homeResults = await measureContrast(HOME_CHECKS);
      await driver.findElement(By.css('.rail-nav[title="Health"]')).click();
      await waitForText(driver, "What needs your eyes", 60000);
      await driver.sleep(250);
      const healthResults = await measureContrast(HEALTH_CHECKS);
      if (theme === "buildbuy") {
        const narrowLayout = await driver.executeScript(() => {
          const surface = document.querySelector(".health-surface");
          if (!surface) return { error: "Health surface missing" };
          const originalWidth = surface.style.width;
          try {
            surface.style.width = "580px";
            const surfaceRect = surface.getBoundingClientRect();
            const rows = [...surface.querySelectorAll(".health-summary-row")].map((row) => {
              const rowRect = row.getBoundingClientRect();
              const elements = [
                ...row.querySelectorAll(
                  ".health-row-label, .health-row-fact, .health-chip, .health-row-action",
                ),
              ];
              const rects = elements.map((element) => element.getBoundingClientRect());
              const overlaps = rects.some((left, index) =>
                rects.slice(index + 1).some(
                  (right) =>
                    left.left < right.right - 1 &&
                    right.left < left.right - 1 &&
                    left.top < right.bottom - 1 &&
                    right.top < left.bottom - 1,
                ),
              );
              return {
                width: row.clientWidth,
                scrollWidth: row.scrollWidth,
                outsideSurface: rowRect.left < surfaceRect.left - 1 || rowRect.right > surfaceRect.right + 1,
                overlaps,
                childCount: elements.length,
              };
            });
            return rows;
          } finally {
            surface.style.width = originalWidth;
          }
        });
        console.log(`HEALTH_NARROW_LAYOUT ${JSON.stringify(narrowLayout)}`);
        const layoutFailures = narrowLayout.error
          ? [narrowLayout]
          : narrowLayout.filter(
              (row) =>
                row.scrollWidth > row.width + 1 ||
                row.outsideSurface ||
                row.overlaps ||
                row.childCount !== 4,
            );
        if (layoutFailures.length > 0) {
          throw new Error(`Health narrow layout failed: ${JSON.stringify(layoutFailures)}`);
        }
      }
      const results = [...homeResults, ...healthResults];
      const failures = results.filter((result) => !result.ok);
      const summary = results.map(({ label, selector, ratio, minimum, ok, reason }) => ({
        label,
        selector,
        ratio,
        minimum,
        ok,
        reason,
      }));

      console.log(`THEME_CONTRAST_${theme.toUpperCase()} ${JSON.stringify(summary)}`);
      if (failures.length > 0) {
        console.error(`THEME_CONTRAST_DIAGNOSTICS ${JSON.stringify(failures)}`);
        throw new Error(`${theme} contrast below threshold: ${JSON.stringify(failures)}`);
      }

      await driver.findElement(By.css('.rail-nav[title="Home"]')).click();
      await waitForText(driver, "Start here", 60000);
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
