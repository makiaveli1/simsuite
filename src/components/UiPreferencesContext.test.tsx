import { afterEach, beforeEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { UiPreferencesProvider, useUiPreferences } from "./UiPreferencesContext";

// Fresh installs open in the owner's preferred Build/Buy warm brass theme;
// a stored choice (including Sunroom) always wins over the default.

function ThemeProbe() {
  const { theme } = useUiPreferences();
  return <span data-testid="theme">{theme}</span>;
}

function renderTheme() {
  render(
    <UiPreferencesProvider mode="seasoned">
      <ThemeProbe />
    </UiPreferencesProvider>,
  );
  return screen.getByTestId("theme").textContent;
}

beforeEach(() => {
  globalThis.localStorage?.clear();
});

afterEach(() => {
  cleanup();
  globalThis.localStorage?.clear();
});

it("defaults fresh installs to the owner-preferred Build/Buy theme", () => {
  expect(renderTheme()).toBe("buildbuy");
});

it("respects a stored theme choice over the default", () => {
  globalThis.localStorage?.setItem("simsuite:theme", "plumbob");
  expect(renderTheme()).toBe("plumbob");
});

it("keeps Sunroom available as an explicit stored choice", () => {
  globalThis.localStorage?.setItem("simsuite:theme", "sunroom");
  expect(renderTheme()).toBe("sunroom");
});
