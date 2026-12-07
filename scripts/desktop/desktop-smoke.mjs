import { Builder, By, Capabilities, until } from "selenium-webdriver";
import fs from "node:fs";
import path from "node:path";

const WEBDRIVER_URL = process.env.SIMSUITE_WEBDRIVER_URL ?? "http://127.0.0.1:4444";
const DEFAULT_SPECIAL_ITEM = "MCCC_Update_Test";
const DEFAULT_BLOCKED_ITEM = "MCCC_Partial_Blocked_Test";
const DEFAULT_XML_SAME_ITEM = "XML_Injector_Same_Test";
const DEFAULT_XML_OLDER_ITEM = "XML_Injector_Older_Test";
const DEFAULT_S4CL_SAME_ITEM = "S4CL_Same_Test";
const DEFAULT_S4CL_OLDER_ITEM = "S4CL_Older_Test";
const DEFAULT_LOT51_SAME_ITEM = "Lot51_Core_Same_Test";
const DEFAULT_LOT51_OLDER_ITEM = "Lot51_Core_Older_Test";
const DEFAULT_TOOLBOX_SAME_ITEM = "Toolbox_Same_Test";
const DEFAULT_TOOLBOX_OLDER_ITEM = "Toolbox_Older_Test";
const DEFAULT_SMART_CORE_SAME_ITEM = "Smart_Core_Same_Test";
const DEFAULT_SMART_CORE_OLDER_ITEM = "Smart_Core_Older_Test";
const DEFAULT_GENERIC_WATCH_FILE = "Generic_Watch_Mod_v1.0.package";
const DEFAULT_APP_PATHS = [
  path.resolve("src-tauri", "target", "release", "simsuite.exe"),
  path.resolve("src-tauri", "target", "release", "SimSuite.exe"),
  path.resolve("src-tauri", "target", "debug", "simsuite.exe"),
  path.resolve("src-tauri", "target", "debug", "SimSuite.exe"),
];
const INCLUDE_APPLY = process.argv.includes("--include-apply");
const DEFAULT_SESSION_FILE = path.resolve("output", "desktop", "tauri-driver-session.json");
const DEFAULT_APPLY_LABELS = ["Apply guided update", "Apply guided install", "Update safely", "Install safely"];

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
    "SimSuite could not find the Tauri app binary. Set SIMSUITE_TAURI_APP_PATH or build the debug app first.",
  );
}

function loadDriverSession() {
  const sessionFile = process.env.SIMSUITE_TAURI_DRIVER_SESSION_FILE ?? DEFAULT_SESSION_FILE;
  if (!fs.existsSync(sessionFile)) {
    return null;
  }

  try {
    return JSON.parse(fs.readFileSync(sessionFile, "utf8"));
  } catch {
    return null;
  }
}

function xpathString(value) {
  if (!value.includes("'")) {
    return `'${value}'`;
  }
  if (!value.includes('"')) {
    return `"${value}"`;
  }
  return `concat(${value
    .split("'")
    .map((part) => `'${part}'`)
    .join(`, "'", `)})`;
}

async function findVisibleButton(driver, partialText, timeoutMs = 30000) {
  // The ambient theme backdrop mutates inline styles every animation frame,
  // and msedgedriver XPath lookups stall against that perpetual DOM churn.
  // Resolve buttons with an in-page script query instead of a WebDriver
  // locator; CSS/executeScript queries stay responsive under the same churn.
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const button = await driver.executeScript((needle) => {
      const target = needle.toLowerCase();
      for (const element of document.querySelectorAll("button")) {
        const text = (element.textContent ?? "").replace(/\s+/g, " ").trim();
        if (
          text &&
          text.toLowerCase().includes(target) &&
          element.getClientRects().length > 0
        ) {
          return element;
        }
      }
      return null;
    }, partialText);
    if (button) {
      return button;
    }
    await driver.sleep(250);
  }
  throw new Error(`Could not find a visible button containing "${partialText}".`);
}

async function clickButton(driver, partialText, timeoutMs = 30000) {
  // findVisibleButton already proved the button is rendered and laid out;
  // per-element WebDriver visibility polls stall against the backdrop churn.
  const button = await findVisibleButton(driver, partialText, timeoutMs);
  try {
    await button.click();
  } catch (error) {
    const message = String(error).toLowerCase();
    if (message.includes("click intercepted") || message.includes("not interactable")) {
      await driver.executeScript("arguments[0].click()", button);
      return;
    }
    throw error;
  }
}

async function dispatchMouseClick(driver, element) {
  await driver.executeScript(
    `
      const target = arguments[0];
      target.scrollIntoView({ block: 'center', inline: 'nearest' });
      const rect = target.getBoundingClientRect();
      const base = {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        button: 0,
        buttons: 1,
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2,
      };
      target.dispatchEvent(new PointerEvent('pointerdown', { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
      target.dispatchEvent(new MouseEvent('mousedown', base));
      target.dispatchEvent(new PointerEvent('pointerup', { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
      target.dispatchEvent(new MouseEvent('mouseup', base));
      target.dispatchEvent(new MouseEvent('click', base));
    `,
    element,
  );
}

async function clickFirstVisibleButton(driver, labels, timeoutMs = 30000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    for (const label of labels) {
      const clicked = await tryClickVisibleButtonIfEnabled(driver, label);
      if (clicked) {
        return label;
      }
    }
    await driver.sleep(250);
  }
  throw new Error(`Could not find an enabled button for any of: ${labels.join(", ")}`);
}

async function tryClickVisibleButtonIfEnabled(driver, partialText) {
  // In-page query and click for the same reason as findVisibleButton:
  // XPath lookups and per-element polls stall against the backdrop churn.
  const clicked = await driver.executeScript((needle) => {
    const target = needle.toLowerCase();
    for (const element of document.querySelectorAll("button")) {
      const text = (element.textContent ?? "").replace(/\s+/g, " ").trim();
      if (
        text &&
        text.toLowerCase().includes(target) &&
        !element.disabled &&
        element.getClientRects().length > 0
      ) {
        element.click();
        return true;
      }
    }
    return false;
  }, partialText);
  return clicked === true;
}

async function findVisibleTextElement(driver, partialText, timeoutMs = 30000) {
  const locator = By.xpath(`//*[contains(normalize-space(.), ${xpathString(partialText)})]`);
  await driver.wait(until.elementLocated(locator), timeoutMs);
  await driver.wait(async () => {
    const elements = await driver.findElements(locator);
    for (const element of elements) {
      if (await element.isDisplayed()) {
        return true;
      }
    }
    return false;
  }, timeoutMs);
  const elements = await driver.findElements(locator);
  for (const element of elements) {
    if (await element.isDisplayed()) {
      return element;
    }
  }
  throw new Error(`Could not find visible text containing "${partialText}".`);
}

async function clickLibraryRow(driver, filename, timeoutMs = 30000) {
  const exactLocator = By.xpath(
    `//tr[@role='button'][.//div[contains(@class, 'file-title') and normalize-space(.) = ${xpathString(
      filename,
    )}]]`,
  );
  const partialLocator = By.xpath(
    `//tr[@role='button'][.//div[contains(@class, 'file-title') and contains(normalize-space(.), ${xpathString(
      filename,
    )})]]`,
  );

  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    for (const locator of [exactLocator, partialLocator]) {
      const rows = await driver.findElements(locator);
      for (const row of rows) {
        if (await row.isDisplayed()) {
          await dispatchMouseClick(driver, row);
          try {
            await row.click();
          } catch (error) {
            if (String(error).toLowerCase().includes("click intercepted")) {
              await dispatchMouseClick(driver, row);
            } else {
              throw error;
            }
          }
          return;
        }
      }
    }
    await driver.sleep(250);
  }

  throw new Error(`Could not find a visible Library row for "${filename}".`);
}

async function clickLibraryWatchEntryAction(driver, filename, labels, timeoutMs = 30000) {
  const expectedLabels = Array.isArray(labels) ? labels : [labels];
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    for (const label of expectedLabels) {
      const locator = By.xpath(
        `//div[contains(@class, 'library-watch-list-entry')][contains(normalize-space(.), ${xpathString(
          filename,
        )})]//button[contains(normalize-space(.), ${xpathString(label)})]`,
      );
      const buttons = await driver.findElements(locator);
      for (const button of buttons) {
        if ((await button.isDisplayed()) && (await button.isEnabled())) {
          await dispatchMouseClick(driver, button);
          try {
            await button.click();
          } catch (error) {
            if (String(error).toLowerCase().includes("click intercepted")) {
              await dispatchMouseClick(driver, button);
            } else {
              throw error;
            }
          }
          return label;
        }
      }
    }

    await driver.sleep(250);
  }

  throw new Error(
    `Could not find a visible Library watch action for "${filename}" using any of: ${expectedLabels.join(", ")}`,
  );
}

async function hasVisibleButton(driver, partialText) {
  const locator = By.xpath(`//button[contains(normalize-space(.), ${xpathString(partialText)})]`);
  const buttons = await driver.findElements(locator);
  for (const button of buttons) {
    if ((await button.isDisplayed()) && (await button.isEnabled())) {
      return true;
    }
  }
  return false;
}

async function openTrackedWatchItemWithCheckNow(driver, timeoutMs = 30000) {
  const locator = By.xpath(
    "//div[contains(@class, 'library-watch-filter-row')]/following-sibling::div[contains(@class, 'library-watch-list')][1]//button[contains(@class, 'library-watch-list-main')]",
  );

  await driver.wait(until.elementLocated(locator), timeoutMs);
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const buttons = await driver.findElements(locator);
    for (const button of buttons) {
      if (!(await button.isDisplayed())) {
        continue;
      }

      await driver.executeScript("arguments[0].click()", button);
      await driver.sleep(400);

      if (await hasVisibleButton(driver, "Check now")) {
        return;
      }
    }

    await driver.sleep(250);
  }

  throw new Error("Could not open a tracked watch item with a visible Check now button.");
}

async function getBodyText(driver) {
  try {
    return await driver.findElement(By.css("body")).getText();
  } catch {
    return null;
  }
}

async function clickVisibleText(driver, partialText, timeoutMs = 30000) {
  try {
    await clickButton(driver, partialText, timeoutMs);
    return;
  } catch {
  }

  const element = await findVisibleTextElement(driver, partialText, timeoutMs);
  await driver.wait(until.elementIsVisible(element), timeoutMs);
  try {
    await element.click();
  } catch (error) {
    if (String(error).toLowerCase().includes("click intercepted")) {
      await driver.executeScript("arguments[0].click()", element);
      return;
    }
    throw error;
  }
}

async function findVisibleQueueRow(driver, partialText, timeoutMs = 30000) {
  // In-page query for the same reason as findVisibleButton: XPath lookups
  // stall against the always-animating theme backdrop.
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const row = await driver.executeScript((needle) => {
      const target = needle.toLowerCase();
      for (const element of document.querySelectorAll(".downloads-item-row")) {
        const isActivatable =
          element.tagName === "BUTTON" || element.getAttribute("role") === "button";
        if (!isActivatable) {
          continue;
        }
        const matched = [...element.querySelectorAll("strong")].some((strong) =>
          (strong.textContent ?? "").replace(/\s+/g, " ").trim().toLowerCase().includes(target),
        );
        if (matched && element.getClientRects().length > 0) {
          return element;
        }
      }
      return null;
    }, partialText);
    if (row) {
      return row;
    }
    await driver.sleep(250);
  }
  throw new Error(`Could not find a visible inbox row named "${partialText}".`);
}

async function clickQueueRow(driver, partialText, timeoutMs = 30000) {
  // findVisibleQueueRow already proved the row is rendered and laid out.
  const row = await findVisibleQueueRow(driver, partialText, timeoutMs);
  await driver.executeScript(
    "arguments[0].scrollIntoView({ block: 'center', inline: 'nearest' })",
    row,
  );
  try {
    await row.click();
  } catch (error) {
    const message = String(error).toLowerCase();
    if (
      message.includes("click intercepted") ||
      message.includes("not clickable") ||
      message.includes("not interactable")
    ) {
      await driver.executeScript("arguments[0].click()", row);
      return;
    }
    throw error;
  }
}

async function waitForText(driver, text, timeoutMs = 30000) {
  const startedAt = Date.now();
  const target = text.toLowerCase();
  while (Date.now() - startedAt < timeoutMs) {
    const bodyText = await getBodyText(driver);
    if (bodyText && bodyText.toLowerCase().includes(target)) {
      return;
    }
    await driver.sleep(250);
  }
  throw new Error(`Timed out waiting for text "${text}".`);
}

async function waitForAnyText(driver, texts, timeoutMs = 30000) {
  const startedAt = Date.now();
  const targets = texts.map((text) => ({ raw: text, normalized: text.toLowerCase() }));
  while (Date.now() - startedAt < timeoutMs) {
    const bodyText = await getBodyText(driver);
    if (bodyText) {
      const normalizedBody = bodyText.toLowerCase();
      for (const target of targets) {
        if (normalizedBody.includes(target.normalized)) {
          return target.raw;
        }
      }
    }
    await driver.sleep(300);
  }
  throw new Error(`Timed out waiting for one of: ${texts.join(", ")}`);
}

async function hasVisibleText(driver, text) {
  const bodyText = await getBodyText(driver);
  return bodyText ? bodyText.toLowerCase().includes(text.toLowerCase()) : false;
}

async function acceptAlertIfPresent(driver, timeoutMs = 5000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const alert = await driver.switchTo().alert();
      await alert.accept();
      return true;
    } catch {
      await driver.sleep(200);
    }
  }
  return false;
}

async function ensureTextStaysHidden(driver, text, timeoutMs = 5000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await hasVisibleText(driver, text)) {
      throw new Error(`Unexpected text became visible: ${text}`);
    }
    await driver.sleep(250);
  }
}

async function dumpBodyText(driver, label) {
  const body = (await getBodyText(driver)) ?? "[body not available]";
  console.log(`\n===== ${label} =====\n${body}\n`);
}

async function invokeTauriCommand(driver, command, payload = {}) {
  return driver.executeAsyncScript(
    async (tauriCommand, tauriPayload, done) => {
      try {
        const response = await window.__TAURI_INTERNALS__.invoke(tauriCommand, tauriPayload);
        done({ ok: true, response });
      } catch (error) {
        done({
          ok: false,
          error:
            typeof error === "string"
              ? error
              : error && typeof error === "object" && "message" in error
                ? String(error.message)
                : String(error),
        });
      }
    },
    command,
    payload,
  );
}

async function ensureLibraryIndexed(driver, expectedRows = [], timeoutMs = 90000) {
  await clickButton(driver, "My Mods");
  await waitForText(driver, "My Mods");

  for (const rowText of expectedRows) {
    if (await hasVisibleText(driver, rowText)) {
      return;
    }
  }

  const started = await invokeTauriCommand(driver, "start_scan");
  if (!started.ok) {
    await dumpBodyText(driver, "scan-start-failed");
    throw new Error(`Could not start the installed Library scan: ${started.error}`);
  }

  const startedAt = Date.now();
  let lastStatus = started.response;

  while (Date.now() - startedAt < timeoutMs) {
    const status = await invokeTauriCommand(driver, "get_scan_status");
    if (!status.ok) {
      await dumpBodyText(driver, "scan-status-failed");
      throw new Error(`Could not read the installed Library scan state: ${status.error}`);
    }

    lastStatus = status.response;
    if (lastStatus?.state && lastStatus.state !== "running") {
      break;
    }

    await driver.sleep(500);
  }

  if (lastStatus?.state === "running") {
    await dumpBodyText(driver, "scan-timeout");
    throw new Error("Timed out waiting for the installed Library scan to finish.");
  }

  if (lastStatus?.state !== "succeeded") {
    await dumpBodyText(driver, "scan-failed");
    throw new Error(
      `The installed Library scan did not finish cleanly: ${lastStatus?.error ?? lastStatus?.state ?? "unknown state"}`,
    );
  }

  await driver.sleep(1200);
  await clickButton(driver, "My Mods");
  await waitForText(driver, "My Mods");

  if (expectedRows.length) {
    await waitForAnyText(driver, expectedRows, 30000);
  }
}

async function fillInputByPlaceholder(driver, placeholder, value, timeoutMs = 30000) {
  const locator = By.css(`input[placeholder="${placeholder}"]`);
  await driver.wait(until.elementLocated(locator), timeoutMs);
  const input = await driver.findElement(locator);
  await driver.wait(until.elementIsVisible(input), timeoutMs);
  await input.clear();
  await input.sendKeys(value);
}

async function selectFieldOptionByLabel(driver, labelText, optionText, timeoutMs = 30000) {
  const locator = By.xpath(
    `//label[.//span[normalize-space(.) = ${xpathString(labelText)}]]//select`,
  );
  await driver.wait(until.elementLocated(locator), timeoutMs);
  const select = await driver.findElement(locator);
  await driver.wait(until.elementIsVisible(select), timeoutMs);
  await driver.executeScript(
    "arguments[0].scrollIntoView({ block: 'center', inline: 'nearest' })",
    select,
  );
  try {
    await select.sendKeys(optionText);
  } catch {
    await select.click();
    const optionLocator = By.xpath(
      `//label[.//span[normalize-space(.) = ${xpathString(labelText)}]]//option[contains(normalize-space(.), ${xpathString(
        optionText,
      )})]`,
    );
    const option = await driver.findElement(optionLocator);
    await option.click();
  }
}

async function waitForQueueItem(driver, partialText, timeoutMs = 90000) {
  const startedAt = Date.now();
  let lastRetryAt = 0;

  while (Date.now() - startedAt < timeoutMs) {
    if (await hasVisibleText(driver, partialText)) {
      return;
    }

    if (
      Date.now() - startedAt > 15000 &&
      Date.now() - lastRetryAt > 12000 &&
      (await hasVisibleText(driver, "Check again"))
    ) {
      if (await tryClickVisibleButtonIfEnabled(driver, "Check again")) {
        lastRetryAt = Date.now();
      }
    }

    await driver.sleep(500);
  }

  await dumpBodyText(driver, `queue-timeout-${partialText}`);
  throw new Error(`Timed out waiting for inbox item "${partialText}".`);
}

async function clickDownloadsLane(driver, laneLabel, timeoutMs = 30000) {
  // In-page query for the same reason as findVisibleButton: XPath lookups
  // stall against the always-animating theme backdrop.
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const button = await driver.executeScript((needle) => {
      const target = needle.toLowerCase();
      const groups = document.querySelectorAll(
        "[aria-label='Inbox review lanes'], [aria-label='Downloads lanes']",
      );
      for (const group of groups) {
        for (const candidate of group.querySelectorAll("button")) {
          const spanMatch = [...candidate.querySelectorAll("span")].some((span) =>
            (span.textContent ?? "").replace(/\s+/g, " ").trim().toLowerCase().includes(target),
          );
          if (spanMatch && candidate.getClientRects().length > 0) {
            return candidate;
          }
        }
      }
      return null;
    }, laneLabel);
    if (button) {
      await driver.executeScript(
        "arguments[0].scrollIntoView({ block: 'center', inline: 'nearest' })",
        button,
      );
      try {
        await button.click();
      } catch (error) {
        const message = String(error).toLowerCase();
        if (message.includes("click intercepted") || message.includes("not interactable")) {
          await driver.executeScript("arguments[0].click()", button);
        } else {
          throw error;
        }
      }
      await waitForText(driver, laneLabel, timeoutMs);
      return;
    }
    await driver.sleep(250);
  }
  throw new Error(`Could not find a visible downloads lane named "${laneLabel}".`);
}

async function clickUpdatesMode(driver, modeLabel, timeoutMs = 30000) {
  // In-page query for the same reason as findVisibleButton: XPath lookups
  // stall against the always-animating theme backdrop.
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const button = await driver.executeScript((needle) => {
      const target = needle.toLowerCase();
      for (const list of document.querySelectorAll(".updates-mode-list")) {
        for (const candidate of list.querySelectorAll("button")) {
          const spanMatch = [...candidate.querySelectorAll("span")].some((span) =>
            (span.textContent ?? "").replace(/\s+/g, " ").trim().toLowerCase().includes(target),
          );
          if (spanMatch && candidate.getClientRects().length > 0) {
            return candidate;
          }
        }
      }
      return null;
    }, modeLabel);
    if (button) {
      await driver.executeScript(
        "arguments[0].scrollIntoView({ block: 'center', inline: 'nearest' })",
        button,
      );
      try {
        await button.click();
      } catch (error) {
        const message = String(error).toLowerCase();
        if (message.includes("click intercepted") || message.includes("not interactable")) {
          await driver.executeScript("arguments[0].click()", button);
        } else {
          throw error;
        }
      }
      return;
    }
    await driver.sleep(250);
  }
  throw new Error(`Could not find a visible updates queue named "${modeLabel}".`);
}

async function clickSpecialQueueItem(driver) {
  const session = loadDriverSession();
  const namedItem =
    process.env.SIMSUITE_SMOKE_SPECIAL_ITEM_TEXT ??
    session?.fixture?.specialItem ??
    DEFAULT_SPECIAL_ITEM;
  if (namedItem) {
    try {
      await clickQueueRow(driver, namedItem);
      return;
    } catch {
    }
  }

  // In-page fallback query; the named-item path above already waited.
  const fallback = await driver.executeScript(() => {
    for (const element of document.querySelectorAll("button")) {
      const text = (element.textContent ?? "").replace(/\s+/g, " ").trim().toLowerCase();
      if (
        text.includes("special setup") &&
        text.includes("ready") &&
        element.getClientRects().length > 0
      ) {
        return element;
      }
    }
    return null;
  });
  if (fallback) {
    await fallback.click();
    return;
  }
  throw new Error("Could not find a visible special-mod queue item.");
}

async function clickBlockedQueueItem(driver) {
  const session = loadDriverSession();
  const namedItem =
    process.env.SIMSUITE_SMOKE_BLOCKED_ITEM_TEXT ??
    session?.fixture?.blockedItem ??
    DEFAULT_BLOCKED_ITEM;
  if (namedItem) {
    try {
      await clickQueueRow(driver, namedItem);
      return;
    } catch {
    }
  }

  // In-page fallback query; the named-item path above already waited.
  const fallback = await driver.executeScript(() => {
    for (const element of document.querySelectorAll("button")) {
      const text = (element.textContent ?? "").replace(/\s+/g, " ").trim().toLowerCase();
      if (
        text.includes("blocked") &&
        text.includes("needs review") &&
        element.getClientRects().length > 0
      ) {
        return element;
      }
    }
    return null;
  });
  if (fallback) {
    await fallback.click();
    return;
  }
  throw new Error("Could not find a visible blocked special-mod queue item.");
}

async function clickNamedQueueItem(driver, partialText, timeoutMs = 30000) {
  await clickQueueRow(driver, partialText, timeoutMs);
}

async function verifySameVersionItem(driver, partialText) {
  try {
    await clickNamedQueueItem(driver, partialText);
    await waitForAnyText(
      driver,
      [
        "Installed and incoming match",
        "found the same version",
        "matches the version that is already installed",
      ],
      30000,
    );
    await waitForAnyText(driver, ["Not ready to apply yet", "SPECIAL SETUP", "No files changed"], 30000);
    await waitForAnyText(driver, ["Preview only", "Review step", "No files changed"], 30000);
    await waitForAnyText(driver, ["No files changed", "Not ready to apply yet"], 30000);
  } catch (error) {
    await dumpBodyText(driver, `same-version-failure-${partialText}`);
    throw error;
  }
}

async function verifyOlderVersionItem(driver, partialText) {
  try {
    await clickNamedQueueItem(driver, partialText);
    await waitForAnyText(
      driver,
      [
        "Incoming pack looks older",
        "Open the fuller",
        "A fuller",
        "Version could not be compared",
      ],
      30000,
    );
    await waitForAnyText(driver, ["DECISION NEEDED", "SPECIAL SETUP", "BLOCKED", "PREVIEW"], 30000);
  } catch (error) {
    await dumpBodyText(driver, `older-version-failure-${partialText}`);
    throw error;
  }
}

async function openUpdatesWorkbench(driver, timeoutMs = 30000) {
  // UX plan U4: Updates is reached from the Health surface, not the sidebar.
  // A sidebar click issued while the Inbox is finishing a background refresh
  // can land on a replaced rail node and never navigate, so verify the Health
  // surface actually appeared and retry the click when it did not.
  const startedAt = Date.now();
  let onHealth = false;
  while (!onHealth && Date.now() - startedAt < timeoutMs) {
    await clickButton(driver, "Health", timeoutMs);
    try {
      await waitForText(driver, "What needs your eyes", 5000);
      onHealth = true;
    } catch {
      await driver.sleep(500);
    }
  }
  if (!onHealth) {
    throw new Error("Could not open the Health surface from the sidebar.");
  }
  await clickButton(driver, "Open Updates", timeoutMs);
}

async function verifyHomeWatchSummary(driver) {
  await openUpdatesWorkbench(driver);
  await waitForAnyText(driver, ["Watched", "Watching"], 30000);
  await clickUpdatesMode(driver, "Watched");
  await waitForText(driver, "Watched", 30000);
  await waitForAnyText(driver, ["Update found", "No watched files match this filter.", "No watched files yet."], 30000);
  await clickUpdatesMode(driver, "Attention needed");
  await waitForText(driver, "Attention needed", 30000);
  await waitForAnyText(driver, ["Possible update", "Could not check", "Nothing needs attention right now."], 30000);
}

async function verifyHomeWatchFocus(driver) {
  await openUpdatesWorkbench(driver);
  await waitForAnyText(driver, ["Watched", "Watching"], 30000);
  await clickUpdatesMode(driver, "Watched");
  await waitForText(driver, "Watched", 30000);
  await waitForAnyText(
    driver,
    [
      "These files already have a checkable source. Keep the calm stuff here, and push real follow-up into Attention needed.",
      "No watched files yet.",
    ],
    30000,
  );

  await clickUpdatesMode(driver, "Needs source");
  await waitForText(driver, "Needs source", 30000);
  await waitForAnyText(
    driver,
    [
      "These files are not being watched yet. Save one source, or leave a reminder if SimSuite cannot check the page safely.",
      "No files currently need a source.",
      "No files currently need source setup.",
    ],
    30000,
  );

  await clickUpdatesMode(driver, "Attention needed");
  await waitForText(driver, "Attention needed", 30000);
  await waitForAnyText(
    driver,
    [
      "This lane holds update leads, unclear checks, and provider-blocked pages so they do not get buried inside normal watched items.",
      "Nothing needs attention right now.",
      "No attention items match this filter.",
    ],
    30000,
  );

  await clickUpdatesMode(driver, "Reminder only");
  await waitForText(driver, "Reminder only", 30000);
  await waitForAnyText(
    driver,
    [
      "These pages are saved for manual follow-up. SimSuite keeps them separate so bookmarks do not pretend to be live update checks.",
      "No reminder-only items match this filter.",
    ],
    30000,
  );
}

async function verifyLibraryVersionWatch(driver, genericWatchFile) {
  const genericDisplayLabel = genericWatchFile.replace(/\.package$/i, "").replaceAll("_", " ");
  try {
    await ensureLibraryIndexed(driver, []);
    await waitForAnyText(driver, ["Update found", "Possible update", "No update source", "Couldn't confirm"], 30000);
    await waitForText(driver, genericDisplayLabel, 30000);
  } catch (error) {
    await dumpBodyText(driver, "library-version-watch-failure");
    throw error;
  }
}

async function verifyLibraryWatchSaveClear(driver, genericWatchFile) {
  try {
    await ensureLibraryIndexed(driver, []);
    await openUpdatesWorkbench(driver);
    await waitForAnyText(driver, ["Watched", "Needs source", "Attention needed", "Reminder only"], 30000);

    const libraryRows = await invokeTauriCommand(driver, "list_library_files", {
      query: { limit: 100, offset: 0 },
    });
    const genericRow = libraryRows.ok
      ? libraryRows.response?.items?.find((item) => item.filename === genericWatchFile) ?? null
      : null;
    if (!genericRow?.id) {
      throw new Error(`Could not resolve a Library row id for ${genericWatchFile}.`);
    }

    const saveResult = await invokeTauriCommand(driver, "save_watch_source_for_file", {
      fileId: genericRow.id,
      sourceKind: "creator_page",
      sourceLabel: "Generic",
      sourceUrl: "https://example.com/creator-page",
    });
    if (!saveResult.ok || !saveResult.response?.watchResult) {
      throw new Error(
        `Could not save the generic watch source in desktop smoke: ${saveResult.error ?? "missing watch result"}`,
      );
    }

    const savedWatch = saveResult.response.watchResult;
    if (
      savedWatch.sourceOrigin !== "saved_by_user" ||
      savedWatch.sourceKind !== "creator_page" ||
      savedWatch.sourceUrl !== "https://example.com/creator-page"
    ) {
      throw new Error(`Generic watch source was saved, but the result shape was wrong: ${JSON.stringify(savedWatch)}`);
    }
    if (savedWatch.capability !== "saved_reference_only" || !savedWatch.note?.toLowerCase().includes("reminder")) {
      throw new Error(`Generic creator-page save did not produce the expected reminder-only watch state: ${JSON.stringify(savedWatch)}`);
    }

    const clearResult = await invokeTauriCommand(driver, "clear_watch_source_for_file", {
      fileId: genericRow.id,
    });
    if (!clearResult.ok || !clearResult.response?.watchResult) {
      throw new Error(
        `Could not clear the generic watch source in desktop smoke: ${clearResult.error ?? "missing watch result"}`,
      );
    }

    const clearedWatch = clearResult.response.watchResult;
    if (
      clearedWatch.sourceOrigin !== "none" ||
      clearedWatch.sourceKind !== null ||
      clearedWatch.sourceUrl !== null ||
      clearedWatch.status !== "not_watched"
    ) {
      throw new Error(`Clearing the generic watch source did not restore the expected not-watched state: ${JSON.stringify(clearedWatch)}`);
    }
  } catch (error) {
    await dumpBodyText(driver, "library-watch-save-clear-failure");
    throw error;
  }
}

async function verifyHomeLayoutFlow(driver) {
  const layout = await driver.executeScript(() => {
    const phase = document.querySelector(".home-phase0-guide");
    const cta = document.querySelector(".casual-home-cta-card");
    const modules = document.querySelector(".home-module-stack");
    const rect = (element) => {
      if (!element) return null;
      const box = element.getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, clientHeight: element.clientHeight, scrollHeight: element.scrollHeight };
    };
    return { phase: rect(phase), cta: rect(cta), modules: rect(modules) };
  });
  console.log(`HOME_LAYOUT_GEOMETRY ${JSON.stringify(layout)}`);

  if (!layout.phase) {
    throw new Error("Home layout check could not find the Start Here panel.");
  }
  if (layout.phase.scrollHeight > layout.phase.clientHeight + 3) {
    throw new Error(
      `Start Here content overflows its own panel: ${layout.phase.scrollHeight}px content in ${layout.phase.clientHeight}px.`,
    );
  }
  if (layout.cta && layout.phase.bottom > layout.cta.top + 2) {
    throw new Error("The Downloads attention card overlaps the Start Here panel.");
  }
  const previousBottom = layout.cta?.bottom ?? layout.phase.bottom;
  if (layout.modules && previousBottom > layout.modules.top + 2) {
    throw new Error("The Home modules overlap the preceding Home section.");
  }
}

async function verifyNewStuffCasualLayout(driver) {
  await driver.executeScript(
    "localStorage.setItem('simsuite:casual:downloads-tour-dismissed', 'true')",
  );
  await clickButton(driver, "New Stuff");
  await waitForText(driver, "Review new downloads and imported batches", 30000);

  const layout = await driver.executeScript(() => {
    const summary = document.querySelector(".inbox-intake-summary");
    const primary = summary?.querySelector(".inbox-intake-primary");
    const overview = summary?.querySelector(".inbox-intake-overview");
    const primaryAction = summary?.querySelectorAll(".inbox-intake-actions > .primary-action");
    const folderDetails = document.querySelector(".downloads-watch-details");
    const pastLanes = document.querySelector(".downloads-lane-history");
    const bounds = (element) => {
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
    };
    return {
      summary: bounds(summary),
      primary: bounds(primary),
      overview: bounds(overview),
      primaryActionCount: primaryAction?.length ?? 0,
      folderDetailsOpen: folderDetails?.open ?? false,
      pastLanesOpen: pastLanes?.open ?? false,
    };
  });
  console.log(`NEW_STUFF_CASUAL_GEOMETRY ${JSON.stringify(layout)}`);

  if (!layout.summary || !layout.primary || !layout.overview) {
    throw new Error("New Stuff Casual summary zones did not render.");
  }
  const zonesOverlap = !(
    layout.primary.right <= layout.overview.left + 2 ||
    layout.primary.left >= layout.overview.right - 2 ||
    layout.primary.bottom <= layout.overview.top + 2 ||
    layout.primary.top >= layout.overview.bottom - 2
  );
  if (zonesOverlap) {
    throw new Error("New Stuff's primary and overview zones overlap.");
  }
  if (layout.primaryActionCount !== 1) {
    throw new Error(`Expected one Casual primary action, found ${layout.primaryActionCount}.`);
  }
  if (layout.folderDetailsOpen || layout.pastLanesOpen) {
    throw new Error("Casual folder/history details must start collapsed.");
  }

  await clickButton(driver, "Review items");
  const activeLane = await driver.findElement(By.css(".downloads-lane-button.is-active"));
  const activeLaneLabel = await activeLane.getText();
  console.log(`NEW_STUFF_CASUAL_PRIMARY_ACTION active=${activeLaneLabel.replace(/\s+/g, " ").trim()}`);
}

async function verifyOrganizeCasualLayout(driver) {
  await clickButton(driver, "Tidy Up");
  await waitForText(driver, "Review suggested organization plans", 30000);

  const layout = await driver.executeScript(() => {
    const advanced = document.querySelector(".organize-casual-advanced");
    const controls = document.querySelector(".organize-plan-controls");
    const results = document.querySelector(".organize-plan-panel");
    const bounds = (element) => {
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
    };
    return {
      advancedOpen: advanced?.open ?? null,
      advancedSummary: advanced?.querySelector("summary")?.textContent?.trim() ?? null,
      controls: bounds(controls),
      results: bounds(results),
      emptyAction: Boolean(document.querySelector(".organize-plan-empty button")),
    };
  });
  console.log(`TIDY_UP_CASUAL_GEOMETRY ${JSON.stringify(layout)}`);

  if (layout.advancedOpen !== false) {
    throw new Error("Casual Tidy Up advanced folder/evidence options must start folded.");
  }
  if (!layout.emptyAction || !layout.controls || !layout.results) {
    throw new Error("Casual Tidy Up must show scope controls and an empty-state next action.");
  }
  if (layout.controls.right > layout.results.left + 2) {
    throw new Error("Tidy Up scope controls and plan result panel overlap.");
  }

  await clickButton(driver, "Review folder scope");
  const focusedId = await driver.executeScript("return document.activeElement?.id ?? ''");
  if (focusedId !== "organize-folder-path") {
    throw new Error(`Empty-state scope action did not focus the folder field (focused=${focusedId}).`);
  }
}

async function run() {
  const appPath = resolveAppPath();
  const session = loadDriverSession();
  const fixtureSpecialItem = session?.fixture?.specialItem ?? DEFAULT_SPECIAL_ITEM;
  const fixtureBlockedItem = session?.fixture?.blockedItem ?? DEFAULT_BLOCKED_ITEM;
  const fixtureXmlSameItem = session?.fixture?.xmlSameItem ?? DEFAULT_XML_SAME_ITEM;
  const fixtureXmlOlderItem = session?.fixture?.xmlOlderItem ?? DEFAULT_XML_OLDER_ITEM;
  const fixtureS4clSameItem = session?.fixture?.s4clSameItem ?? DEFAULT_S4CL_SAME_ITEM;
  const fixtureS4clOlderItem = session?.fixture?.s4clOlderItem ?? DEFAULT_S4CL_OLDER_ITEM;
  const fixtureLot51SameItem = session?.fixture?.lot51SameItem ?? DEFAULT_LOT51_SAME_ITEM;
  const fixtureLot51OlderItem = session?.fixture?.lot51OlderItem ?? DEFAULT_LOT51_OLDER_ITEM;
  const fixtureToolboxSameItem = session?.fixture?.toolboxSameItem ?? DEFAULT_TOOLBOX_SAME_ITEM;
  const fixtureToolboxOlderItem = session?.fixture?.toolboxOlderItem ?? DEFAULT_TOOLBOX_OLDER_ITEM;
  const fixtureSmartCoreSameItem =
    session?.fixture?.smartCoreSameItem ?? DEFAULT_SMART_CORE_SAME_ITEM;
  const fixtureSmartCoreOlderItem =
    session?.fixture?.smartCoreOlderItem ?? DEFAULT_SMART_CORE_OLDER_ITEM;
  const fixtureGenericWatchFile =
    session?.fixture?.genericWatchFile ?? DEFAULT_GENERIC_WATCH_FILE;
  const capabilities = new Capabilities();
  capabilities.setBrowserName("wry");
  capabilities.set("tauri:options", {
    application: appPath,
  });

  const driver = await new Builder()
    .usingServer(WEBDRIVER_URL)
    .withCapabilities(capabilities)
    .build();

  try {
    await waitForAnyText(driver, ["HOME", "MY MODS", "NEW STUFF", "SETTINGS"], 60000);

    // Reproduce the user's Casual-mode Home layout before exercising flows.
    await driver.executeScript("localStorage.setItem('simsuite:user-view', 'casual')");
    await driver.navigate().refresh();
    await waitForText(driver, "Start here", 60000);
    await driver.sleep(900);
    await verifyHomeLayoutFlow(driver);
    await verifyNewStuffCasualLayout(driver);
    await verifyOrganizeCasualLayout(driver);

    // The geometry checks use Casual mode (the screenshot's affected mode).
    // Restore the normal smoke mode so the Downloads tour does not interrupt
    // the established intake-flow assertions below.
    await driver.executeScript("localStorage.setItem('simsuite:user-view', 'seasoned')");
    await driver.navigate().refresh();
    await waitForAnyText(driver, ["HOME", "MY MODS", "NEW STUFF", "SETTINGS"], 30000);
    // Let React finish remounting after the refresh before the next click;
    // clicking a pre-mount node races the re-render and never navigates.
    await driver.sleep(900);

    await clickButton(driver, "New Stuff");
    await waitForText(driver, "New Stuff");
    await waitForAnyText(
      driver,
      [
        "Review new downloads and imported batches",
        "Checking your Inbox...",
        "Inbox is the intake area before content becomes part of Library or Organize planning.",
      ],
      60000,
    );
    await clickDownloadsLane(driver, "Special setup");
    await waitForQueueItem(driver, fixtureSpecialItem, 90000);

    await clickSpecialQueueItem(driver);
    await waitForAnyText(driver, ["Not ready to apply yet", "SPECIAL SETUP", "No files changed"], 30000);
    await waitForAnyText(driver, ["Preview only", "Review step", "No files changed"], 30000);
    await waitForAnyText(driver, ["No files changed", "Review this batch", "Not ready to apply yet"], 30000);
    await waitForAnyText(driver, ["No files changed", "Not ready to apply yet"], 30000);

    await clickDownloadsLane(driver, "Reviewed");
    for (const item of [
      fixtureXmlSameItem,
      fixtureS4clSameItem,
      fixtureLot51SameItem,
      fixtureToolboxSameItem,
      fixtureSmartCoreSameItem,
    ]) {
      await waitForQueueItem(driver, item, 90000);
      await verifySameVersionItem(driver, item);
    }

    await clickDownloadsLane(driver, "Waiting on you");
    await waitForQueueItem(driver, fixtureBlockedItem, 90000);
    for (const item of [
      fixtureXmlOlderItem,
      fixtureS4clOlderItem,
      fixtureLot51OlderItem,
      fixtureToolboxOlderItem,
      fixtureSmartCoreOlderItem,
    ]) {
      await waitForQueueItem(driver, item, 90000);
      await verifyOlderVersionItem(driver, item);
    }

    if (INCLUDE_APPLY) {
      if (process.env.SIMSUITE_ALLOW_APPLY_SMOKE !== "1") {
        throw new Error(
          "Apply smoke is blocked by default. Run it only against isolated test data with SIMSUITE_ALLOW_APPLY_SMOKE=1.",
        );
      }
      await clickDownloadsLane(driver, "Special setup");
      await clickSpecialQueueItem(driver);
      try {
        await waitForAnyText(driver, DEFAULT_APPLY_LABELS, 30000);
      } catch (error) {
        await dumpBodyText(driver, "apply-step-timeout");
        throw error;
      }
      const applyLabels = process.env.SIMSUITE_SMOKE_APPLY_LABEL
        ? [process.env.SIMSUITE_SMOKE_APPLY_LABEL]
        : DEFAULT_APPLY_LABELS;
      await clickFirstVisibleButton(driver, applyLabels);
      await acceptAlertIfPresent(driver);
      await waitForAnyText(
        driver,
        [
          "matches the version that is already installed",
          "a fuller mc command center pack from this family is already installed",
        ],
        60000,
      );
      await waitForQueueItem(driver, fixtureBlockedItem, 30000);
      await clickBlockedQueueItem(driver);
      await waitForAnyText(
        driver,
        [
          "A fuller MC Command Center pack from this family is already installed.",
          "Ignore this leftover MC Command Center download",
          "A fuller family pack is already installed",
        ],
        30000,
      );
      await ensureTextStaysHidden(
        driver,
        "A fuller MC Command Center pack is already in Inbox as",
        2000,
      );
    } else {
      await clickDownloadsLane(driver, "Waiting on you");
      await clickBlockedQueueItem(driver);
      await waitForAnyText(
        driver,
        ["Why this was blocked", "Blocked details are not ready yet", "Blocked"],
        30000,
      );

      await clickButton(driver, "Refresh");
      await waitForText(driver, "Inbox");
    }

    await verifyHomeWatchSummary(driver);
    await verifyHomeWatchFocus(driver);
    await verifyLibraryVersionWatch(driver, fixtureGenericWatchFile);
    await verifyLibraryWatchSaveClear(driver, fixtureGenericWatchFile);

    console.log(`Desktop smoke passed against ${appPath}`);
  } finally {
    await driver.quit();
  }
}

run().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
