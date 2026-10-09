import { afterEach, beforeEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { UiPreferencesProvider, useUiPreferences } from "./UiPreferencesContext";

// Warm-light redesign: fresh installs open in Sunroom; a stored theme
// choice always wins over the default.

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

it("defaults fresh installs to the warm-light Sunroom theme", () => {
  expect(renderTheme()).toBe("sunroom");
});

it("respects a stored theme choice over the default", () => {
  globalThis.localStorage?.setItem("simsuite:theme", "plumbob");
  expect(renderTheme()).toBe("plumbob");
});
