import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { UiPreferencesProvider } from "../components/UiPreferencesContext";
import { api } from "../lib/api";
import { HomeScreen } from "./HomeScreen";
import type { DetectedLibraryPaths, HomeOverview, LibrarySettings, Screen } from "../lib/types";

vi.mock("../lib/api", () => ({
  api: {
    getHomeOverview: vi.fn(),
    detectDefaultLibraryPaths: vi.fn(),
    pickFolder: vi.fn(),
  },
}));

const overview: HomeOverview = {
  totalFiles: 42,
  modsCount: 30,
  trayCount: 4,
  downloadsCount: 3,
  scriptModsCount: 2,
  creatorCount: 8,
  bundlesCount: 5,
  duplicatesCount: 1,
  reviewCount: 2,
  unsafeCount: 1,
  exactUpdateItems: 1,
  possibleUpdateItems: 2,
  checkFailedWatchItems: 1,
  unknownWatchItems: 1,
  watchReviewItems: 1,
  watchSetupItems: 1,
  lastScanAt: "2026-05-28T10:00:00.000Z",
  scanNeedsRefresh: true,
  readOnlyMode: true,
};

const detectedPaths: DetectedLibraryPaths = {
  modsPath: null,
  trayPath: null,
  downloadsPath: null,
};

const settings: LibrarySettings = {
  modsPath: "C:/Sims/Mods",
  trayPath: "C:/Sims/Tray",
  downloadsPath: "C:/Sims/Downloads",
  downloadRejectFolder: null,
};

function renderHome({ userView = "standard" as const, homeSettings = settings } = {}) {
  const onNavigate = vi.fn<(screen: Screen) => void>();
  const onSettingsChange = vi.fn<(next: LibrarySettings) => Promise<void>>().mockResolvedValue(undefined);
  const onScan = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);

  vi.mocked(api.getHomeOverview).mockResolvedValue(overview);
  vi.mocked(api.detectDefaultLibraryPaths).mockResolvedValue(detectedPaths);

  render(
    <UiPreferencesProvider mode="seasoned">
      <HomeScreen
        refreshVersion={0}
        settings={homeSettings}
        onSettingsChange={onSettingsChange}
        onNavigate={onNavigate}
        onNavigateWithParams={() => {}}
        onScan={onScan}
        isScanning={false}
        userView={userView}
      />
    </UiPreferencesProvider>,
  );

  return { onNavigate, onScan, onSettingsChange };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

it("shows a first-run journey from setup through organize preview without implying file changes", async () => {
  renderHome();

  expect(await screen.findByText("Start here")).toBeInTheDocument();
  expect(screen.getAllByText("Scan Library").length).toBeGreaterThan(0);
  expect(screen.getAllByText("Check New Stuff").length).toBeGreaterThan(0);
  expect(screen.getAllByText("Check Duplicates").length).toBeGreaterThan(0);
  expect(screen.getAllByText("Review Updates").length).toBeGreaterThan(0);
  expect(screen.getAllByText("Plan a Tidy-Up").length).toBeGreaterThan(0);

  const copy = document.body.textContent ?? "";
  expect(copy).toMatch(/No files changed/i);
  expect(copy).toMatch(/Preview only/i);
  expect(copy).toMatch(/Apply not ready yet/i);
  expect(copy).toMatch(/Restore not ready yet/i);
  expect(copy).not.toMatch(/ready to apply|safe to delete|cleaned up|automatically fixed/i);
});

it("summarizes what SimSuite knows, suspects, and blocks on Home", async () => {
  renderHome();

  expect(await screen.findByText("What SimSuite knows")).toBeInTheDocument();
  expect(screen.getByText("Exact match")).toBeInTheDocument();
  expect(screen.getByText("Evidence-backed cue")).toBeInTheDocument();
  expect(screen.getByText("Heuristic hint")).toBeInTheDocument();
  expect(screen.getByText("Manual review needed")).toBeInTheDocument();
  expect(screen.getByText("Not supported yet")).toBeInTheDocument();
  expect(screen.getByText(/Library configured/i)).toBeInTheDocument();
  expect(screen.getByText(/Last scan/i)).toBeInTheDocument();
  expect(screen.getAllByText(/Review queues/i).length).toBeGreaterThan(0);
});

it("journey cards route users to the matching review and preview screens", async () => {
  const { onNavigate } = renderHome();
  await screen.findByText("Start here");

  // UX plan U6a: the hero also routes to job surfaces, so scope these
  // clicks to the journey stack itself.
  const journey = document.querySelector<HTMLElement>(".home-journey-card-stack")!;

  fireEvent.click(within(journey).getByRole("button", { name: /Check New Stuff/i }));
  expect(onNavigate).toHaveBeenCalledWith("downloads");

  fireEvent.click(within(journey).getByRole("button", { name: /Check Duplicates/i }));
  expect(onNavigate).toHaveBeenCalledWith("duplicates");

  fireEvent.click(within(journey).getByRole("button", { name: /Plan a Tidy-Up/i }));
  expect(onNavigate).toHaveBeenCalledWith("organize");
});

it("hero states one next action and summary rows link to their screens (UX plan U6a)", async () => {
  const { onNavigate } = renderHome();
  await screen.findByText("Start here");

  // Fixture: configured, scanned, 3 downloads waiting -> hero action targets New Stuff.
  fireEvent.click(screen.getByRole("button", { name: /^Check New Stuff \(3\)/i }));
  expect(onNavigate).toHaveBeenCalledWith("downloads");

  // Snapshot and watch rows are one-click links now.
  fireEvent.click(screen.getAllByRole("button", { name: /Update may be available/i })[0]);
  expect(onNavigate).toHaveBeenCalledWith("updates");

  // Health rows link risky files and duplicates to where they are handled.
  fireEvent.click(screen.getByRole("button", { name: /Risky files/i }));
  expect(onNavigate).toHaveBeenCalledWith("review");
  fireEvent.click(screen.getByRole("button", { name: /^Duplicates/i }));
  expect(onNavigate).toHaveBeenCalledWith("duplicates");

  // Safety ledger: one scope sentence on the surface, details collapsed but present.
  expect(
    screen.getByText(/never changes files without showing you exactly what will happen first/i),
  ).toBeInTheDocument();
  expect(screen.getByText("Exact match")).toBeInTheDocument();
  expect(screen.getByText("Not supported yet")).toBeInTheDocument();

  const bodyText = document.body.textContent ?? "";
  expect(bodyText).not.toMatch(/ready to apply|safe to move|safe to delete|confirmed safe/i);
});

it("keeps setup as the first action when required folders are missing", async () => {
  renderHome({
    homeSettings: {
      modsPath: null,
      trayPath: null,
      downloadsPath: null,
      downloadRejectFolder: null,
    },
  });

  expect(await screen.findByText("Start here")).toBeInTheDocument();
  await waitFor(() => {
    expect(screen.getByText(/Library not configured/i)).toBeInTheDocument();
  });
  const setupJourney = document.querySelector<HTMLElement>(".home-journey-card-stack")!;
  expect(
    within(setupJourney).getByRole("button", { name: /Choose folders/i }),
  ).toBeInTheDocument();
});

it("shows the skippable first-run welcome when no folders are linked yet (UX plan U5)", async () => {
  globalThis.localStorage?.clear();
  renderHome({
    homeSettings: {
      modsPath: null,
      trayPath: null,
      downloadsPath: null,
      downloadRejectFolder: null,
    },
  });

  expect(
    await screen.findByText(/without ever losing a file/i),
  ).toBeInTheDocument();

  // The welcome sits above the normal Home modules, which still render.
  await waitFor(() => {
    expect(screen.getByText(/Library not configured/i)).toBeInTheDocument();
  });

  fireEvent.click(screen.getByRole("button", { name: /Skip for now/i }));

  await waitFor(() => {
    expect(screen.queryByText(/without ever losing a file/i)).not.toBeInTheDocument();
  });
  expect(
    globalThis.localStorage?.getItem("simsuite:first-run:dismissed"),
  ).toBe("true");
  globalThis.localStorage?.clear();
});

it("never shows the first-run welcome for returning users (UX plan U5)", async () => {
  globalThis.localStorage?.setItem("simsuite:first-run:dismissed", "true");
  renderHome({
    homeSettings: {
      modsPath: null,
      trayPath: null,
      downloadsPath: null,
      downloadRejectFolder: null,
    },
  });

  expect(await screen.findByText(/Library not configured/i)).toBeInTheDocument();
  expect(screen.queryByText(/without ever losing a file/i)).not.toBeInTheDocument();
  globalThis.localStorage?.clear();
});
