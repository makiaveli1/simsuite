import { Builder, By, Capabilities, until } from "selenium-webdriver";
import fs from "node:fs";
import path from "node:path";

// UX Consolidation Plan U5: the first-run scripted pass. Launches against a
// fresh fixture database with no path overrides, so the app starts genuinely
// unconfigured and the welcome flow (find folders -> confirm -> first scan)
// can be driven end to end. The pass never starts a real scan; scan behavior
// itself is covered by the base desktop smoke.

const WEBDRIVER_URL = process.env.SIMSUITE_WEBDRIVER_URL ?? "http://127.0.0.1:4444";
const DEFAULT_SESSION_FILE = path.resolve("output", "desktop", "tauri-driver-session.json");
const DEFAULT_APP_PATHS = [
  path.resolve("src-tauri", "target", "release", "simsuite.exe"),
  path.resolve("src-tauri", "target", "release", "SimSuite.exe"),
  path.resolve("src-tauri", "target", "debug", "simsuite.exe"),
  path.resolve("src-tauri", "target", "debug", "SimSuite.exe"),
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

function buttonLocator(partialText) {
  return By.xpath(`//button[contains(normalize-space(.), ${xpathString(partialText)})]`);
}

async function waitForText(driver, text, timeoutMs = 30000) {
  const locator = By.xpath(`//*[contains(normalize-space(.), ${xpathString(text)})]`);
  await driver.wait(until.elementLocated(locator), timeoutMs, `Timed out waiting for text "${text}".`);
}

async function ensureTextStaysHidden(driver, text, timeoutMs = 3000) {
  const locator = By.xpath(`//*[contains(normalize-space(.), ${xpathString(text)})]`);
  await driver.sleep(Math.min(timeoutMs, 1000));
  const remaining = await driver.findElements(locator);
  if (remaining.length > 0) {
    throw new Error(`Expected "${text}" to disappear, but it is still visible.`);
  }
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
    // A genuinely fresh install lands on Home with the welcome visible.
    await waitForText(driver, "without ever losing a file", 60000);

    await driver.findElement(buttonLocator("Find my Sims folders")).click();
    await waitForText(driver, "These Sims 4 folders were found on this computer.", 30000);

    const useFolders = await driver.findElement(buttonLocator("Use these folders"));
    if (await useFolders.isEnabled()) {
      await useFolders.click();
      await waitForText(driver, "One scan makes the counts real.", 30000);
      await waitForText(driver, "Scan now", 30000);
    }

    // The flow stays skippable: leaving without scanning dismisses it.
    await driver.findElement(buttonLocator("Skip for now")).click();
    await ensureTextStaysHidden(driver, "without ever losing a file", 3000);

    console.log(`First-run smoke passed against ${appPath}`);
  } finally {
    await driver.quit();
  }
}

run().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
