import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { UiPreferencesProvider } from "../UiPreferencesContext";
import { Sidebar } from "./Sidebar";
import type { ExperienceMode, Screen } from "../../lib/types";

// UX Consolidation Plan U4: the sidebar is Home plus the four jobs (New
// Stuff, My Mods, Tidy Up, Health) plus Settings. Lens screens and Updates
// stay routable but stop being sidebar rooms, and every mode sees the same
// destinations - modes change density, not rooms.

function renderSidebar(experienceMode: ExperienceMode) {
  const onNavigate = vi.fn<(screen: Screen) => void>();
  render(
    <UiPreferencesProvider mode={experienceMode}>
      <Sidebar
        currentScreen="home"
        experienceMode={experienceMode}
        onNavigate={onNavigate}
        onScan={() => {}}
        isScanning={false}
        onOpenGuide={() => {}}
      />
    </UiPreferencesProvider>,
  );
  return { onNavigate };
}

function navButtonNames() {
  return Array.from(document.querySelectorAll(".rail-nav")).map(
    (button) => (button.textContent ?? "").trim(),
  );
}

afterEach(() => {
  cleanup();
});

it("shows Home, the four jobs, and Settings - and nothing else", () => {
  renderSidebar("seasoned");

  expect(navButtonNames()).toEqual([
    "Home",
    "New Stuff",
    "My Mods",
    "Tidy Up",
    "Health",
    "Settings",
  ]);
});

it("keeps the same destinations for every mode", () => {
  const expected = [
    "Home",
    "New Stuff",
    "My Mods",
    "Tidy Up",
    "Health",
    "Settings",
  ];
  const modes: ExperienceMode[] = ["casual", "seasoned", "creator"];
  for (const mode of modes) {
    renderSidebar(mode);
    expect(navButtonNames()).toEqual(expected);
    cleanup();
  }
});

it("keeps lens screens and Updates out of the sidebar", () => {
  renderSidebar("creator");

  const names = navButtonNames().join(" ");
  expect(names).not.toMatch(
    /Updates|Creators|Types|Duplicates|Needs review|Plan\b/,
  );
});

it("navigates to the job surfaces when a destination is picked", () => {
  const { onNavigate } = renderSidebar("seasoned");

  const buttons = Array.from(
    document.querySelectorAll<HTMLButtonElement>(".rail-nav"),
  );
  const byLabel = new Map(
    buttons.map((button) => [button.textContent?.trim(), button]),
  );
  fireEvent.click(byLabel.get("My Mods")!);
  expect(onNavigate).toHaveBeenCalledWith("library");
  fireEvent.click(byLabel.get("Health")!);
  expect(onNavigate).toHaveBeenCalledWith("health");
  fireEvent.click(byLabel.get("Tidy Up")!);
  expect(onNavigate).toHaveBeenCalledWith("organize");
  fireEvent.click(byLabel.get("New Stuff")!);
  expect(onNavigate).toHaveBeenCalledWith("downloads");
});
