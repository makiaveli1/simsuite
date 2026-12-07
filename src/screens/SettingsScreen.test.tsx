import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { UiPreferencesProvider } from "../components/UiPreferencesContext";
import { api } from "../lib/api";
import type { AppBehaviorSettings, ExperienceMode, LibrarySettings } from "../lib/types";
import { SettingsScreen } from "./SettingsScreen";

vi.mock("../lib/api", () => ({
  api: {
    getAppBehaviorSettings: vi.fn(),
    getLibrarySettings: vi.fn(),
  },
}));

const behaviorSettings: AppBehaviorSettings = {
  keepRunningInBackground: false,
  automaticWatchChecks: false,
  watchCheckIntervalHours: 12,
  lastWatchCheckAt: null,
  lastWatchCheckError: null,
  downloadIgnorePatterns: [],
  silentSpecialModUpdates: null,
};

const librarySettings: LibrarySettings = {
  modsPath: null,
  trayPath: null,
  downloadsPath: null,
  downloadRejectFolder: null,
};

function renderSettings(experienceMode: ExperienceMode = "casual") {
  vi.mocked(api.getAppBehaviorSettings).mockResolvedValue(behaviorSettings);
  vi.mocked(api.getLibrarySettings).mockResolvedValue(librarySettings);
  const onExperienceModeChange = vi.fn();
  const mode =
    experienceMode === "casual"
      ? "casual"
      : experienceMode === "creator"
        ? "creator"
        : "seasoned";

  render(
    <UiPreferencesProvider mode={mode}>
      <SettingsScreen
        experienceMode={experienceMode}
        onExperienceModeChange={onExperienceModeChange}
      />
    </UiPreferencesProvider>,
  );

  return { onExperienceModeChange };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("organizes settings by section without repeating the current-state chips", async () => {
  renderSettings();

  expect(await screen.findByRole("heading", { level: 1, name: "Settings" })).toBeVisible();
  expect(screen.queryByText("Personal setup")).toBeNull();
  expect(document.querySelector(".settings-header-chips")).toBeNull();

  const sections = document.querySelector<HTMLDivElement>(".settings-section-list");
  if (!sections) throw new Error("Expected the settings section list.");
  expect(sections).toHaveAttribute("role", "group");
  expect(sections).toHaveAttribute("aria-label", "Settings sections");
  const sectionButtons = within(sections).getAllByRole("button");
  expect(sectionButtons).toHaveLength(5);
  expect(
    sectionButtons.filter((button) => button.getAttribute("aria-pressed") === "true"),
  ).toHaveLength(1);

  const experienceModes = document.querySelector<HTMLDivElement>(".settings-view-grid");
  if (!experienceModes) throw new Error("Expected the experience mode choices.");
  expect(experienceModes).toHaveAttribute("role", "group");
  expect(experienceModes).toHaveAttribute("aria-label", "Experience modes");
  const modes = within(experienceModes).getAllByRole("button");
  expect(modes.filter((button) => button.getAttribute("aria-pressed") === "true")).toHaveLength(1);

  fireEvent.click(screen.getByRole("button", { name: /Color and mood/ }));
  expect(await screen.findByRole("heading", { name: "Pick a skin" })).toBeInTheDocument();

  const themes = document.querySelector<HTMLDivElement>(".settings-theme-strip");
  if (!themes) throw new Error("Expected the color theme choices.");
  expect(themes).toHaveAttribute("role", "group");
  expect(themes).toHaveAttribute("aria-label", "Color themes");
  const themeButtons = within(themes).getAllByRole("button");
  expect(themeButtons.filter((button) => button.getAttribute("aria-pressed") === "true")).toHaveLength(1);

  fireEvent.click(screen.getByRole("button", { name: /How tight the layout feels/ }));
  expect(await screen.findByRole("heading", { name: "Choose panel density" })).toBeInTheDocument();

  const density = document.querySelector<HTMLDivElement>(".settings-density-options");
  if (!density) throw new Error("Expected the workspace density choices.");
  expect(density).toHaveAttribute("role", "group");
  expect(density).toHaveAttribute("aria-label", "Workspace size");
  const densityButtons = within(density).getAllByRole("button");
  expect(densityButtons.filter((button) => button.getAttribute("aria-pressed") === "true")).toHaveLength(1);
});

it("keeps section grouping in the three-column advanced settings layout", async () => {
  renderSettings("seasoned");

  expect(await screen.findByRole("heading", { level: 1, name: "Settings" })).toBeInTheDocument();
  const sections = document.querySelector<HTMLDivElement>(".settings-section-list");
  if (!sections) throw new Error("Expected the advanced settings section list.");
  expect(sections).toHaveAttribute("role", "group");
  expect(within(sections).getAllByRole("button")).toHaveLength(5);
  expect(document.querySelector(".settings-layout-three-col")).not.toBeNull();
  expect(document.querySelector(".settings-side-panel")).not.toBeNull();
});
