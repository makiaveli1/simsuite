import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { api } from "../lib/api";
import { HealthScreen } from "./HealthScreen";
import type { HomeOverview, Screen } from "../lib/types";

vi.mock("../lib/api", () => ({
  api: {
    getHomeOverview: vi.fn(),
  },
}));

const overviewWithAttention: HomeOverview = {
  totalFiles: 120,
  modsCount: 100,
  trayCount: 15,
  downloadsCount: 4,
  scriptModsCount: 2,
  creatorCount: 8,
  bundlesCount: 3,
  duplicatesCount: 5,
  reviewCount: 3,
  unsafeCount: 2,
  exactUpdateItems: 4,
  possibleUpdateItems: 2,
  checkFailedWatchItems: 1,
  unknownWatchItems: 1,
  watchReviewItems: 2,
  watchSetupItems: 1,
  lastScanAt: "2026-05-15T10:00:00.000Z",
  scanNeedsRefresh: true,
  readOnlyMode: true,
};

const allClearOverview: HomeOverview = {
  ...overviewWithAttention,
  duplicatesCount: 0,
  reviewCount: 0,
  unsafeCount: 0,
  exactUpdateItems: 0,
  possibleUpdateItems: 0,
  checkFailedWatchItems: 0,
  unknownWatchItems: 0,
  watchReviewItems: 0,
  watchSetupItems: 0,
  scanNeedsRefresh: false,
  readOnlyMode: false,
};

function renderHealth(overview: HomeOverview) {
  const onNavigate = vi.fn<(screen: Screen) => void>();
  vi.mocked(api.getHomeOverview).mockResolvedValue(overview);

  render(
    <HealthScreen
      refreshVersion={0}
      onNavigate={onNavigate}
      userView="standard"
    />,
  );

  return { onNavigate };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("shows one read-only summary with a status and next action for every area", async () => {
  const { onNavigate } = renderHealth(overviewWithAttention);

  expect(await screen.findByText(/What needs your eyes/i)).toBeInTheDocument();
  expect(document.querySelector(".health-header .eyebrow")).not.toBeInTheDocument();
  const verdict = screen.getByText(/5 of these areas need your eyes/i);
  const safety = screen.getByText(/Health is read-only/i);
  expect(
    verdict.compareDocumentPosition(safety) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).not.toBe(0);
  expect(verdict.closest(".health-verdict")).toHaveClass("is-attention");
  expect(
    screen.getByRole("button", { name: /Open Updates/i }),
  ).toHaveClass("health-row-action");
  expect(screen.getAllByText(/No files changed/i).length).toBeGreaterThan(0);

  // UX plan U1b rule: every status row carries its next action copy.
  expect(
    screen.getByText(
      "6 tracked pages have update leads - 4 exact and 2 still need a closer look.",
    ),
  ).toBeInTheDocument();
  expect(screen.getByText("3 files still need a human check.")).toBeInTheDocument();
  expect(
    screen.getByText(
      "5 files sit in duplicate groups - compare the evidence before any tidy-up plan.",
    ),
  ).toBeInTheDocument();
  expect(
    screen.getByText("2 files are flagged risky. Give them a human check first."),
  ).toBeInTheDocument();
  expect(
    screen.getByText(
      "Library facts changed since the last scan. Refresh before trusting old counts.",
    ),
  ).toBeInTheDocument();
  expect(
    screen.getByText("Read-only mode is on. SimSuite will not write to your folders."),
  ).toBeInTheDocument();
  expect(
    screen.getByText(
      "Organize stays preview-only: plans never move files. Apply, backup, and Restore stay blocked.",
    ),
  ).toBeInTheDocument();

  // Status chips answer "does this need my eyes?" in one word.
  expect(screen.getAllByText("Needs your eyes")).toHaveLength(5);
  expect(screen.getAllByText("Info")).toHaveLength(2);

  // Every row's next action navigates to the matching job surface.
  fireEvent.click(screen.getByRole("button", { name: /Open Updates/i }));
  expect(onNavigate).toHaveBeenCalledWith("updates");
  fireEvent.click(screen.getByRole("button", { name: /Open Duplicates/i }));
  expect(onNavigate).toHaveBeenCalledWith("duplicates");
  fireEvent.click(screen.getByRole("button", { name: /Scan from Home/i }));
  expect(onNavigate).toHaveBeenCalledWith("home");
  fireEvent.click(screen.getByRole("button", { name: /Open Settings/i }));
  expect(onNavigate).toHaveBeenCalledWith("settings");
  fireEvent.click(screen.getByRole("button", { name: /Open Tidy Up/i }));
  expect(onNavigate).toHaveBeenCalledWith("organize");
  fireEvent.click(screen.getAllByRole("button", { name: /Open Needs review/i })[0]);
  expect(onNavigate).toHaveBeenCalledWith("review");

  await waitFor(() => {
    expect(api.getHomeOverview).toHaveBeenCalledTimes(1);
  });

  const bodyText = document.body.textContent ?? "";
  expect(bodyText).not.toMatch(
    /ready to apply|safe to move|safe to delete|confirmed safe|ai verified|auto-fix|auto-quarantine|possible duplicate|confirmed duplicate|duplicate candidate|approved/i,
  );
  expect(
    screen.getAllByRole("button").map((button) => button.textContent ?? ""),
  ).not.toEqual(
    expect.arrayContaining([
      expect.stringMatching(
        /apply|commit|move files|clean up|quarantine|delete|fix|auto-sort now|sort automatically|restore now|run backup/i,
      ),
    ]),
  );
});

it("shows the all-clear state when nothing needs attention", async () => {
  renderHealth(allClearOverview);

  const clearVerdict = await screen.findByText(/Nothing needs your eyes right now/i);
  expect(clearVerdict).toBeInTheDocument();
  expect(clearVerdict.closest(".health-verdict")).toHaveClass("is-clear");
  expect(screen.getAllByText("OK")).toHaveLength(5);
  expect(
    screen.getByText("No tracked pages have update leads right now."),
  ).toBeInTheDocument();
  expect(screen.getByText("No files are waiting on a human check.")).toBeInTheDocument();
  expect(
    screen.getByText("No duplicate groups were found in the last scan."),
  ).toBeInTheDocument();
  expect(screen.getByText("No files are flagged risky right now.")).toBeInTheDocument();
  expect(
    screen.getByText(/Library facts are current. Last scan/i),
  ).toBeInTheDocument();
  expect(screen.getByText("Read-only mode is off.")).toBeInTheDocument();
  expect(screen.getAllByText(/No files changed/i).length).toBeGreaterThan(0);
});

it("prompts for a first scan when no scan has run yet", async () => {
  renderHealth({ ...allClearOverview, lastScanAt: null });

  expect(
    await screen.findByText(
      "No scan has run yet - scan once so these counts mean something.",
    ),
  ).toBeInTheDocument();
  expect(screen.getByText(/1 of these areas need your eyes/i)).toBeInTheDocument();
});

it("shows the error state without changing files and can retry", async () => {
  const onNavigate = vi.fn<(screen: Screen) => void>();
  vi.mocked(api.getHomeOverview)
    .mockRejectedValueOnce(new Error("health summary unavailable"))
    .mockResolvedValue(allClearOverview);

  render(
    <HealthScreen
      refreshVersion={0}
      onNavigate={onNavigate}
      userView="standard"
    />,
  );

  expect(await screen.findByText(/Could not load health summary/i)).toBeInTheDocument();
  expect(screen.getByText(/health summary unavailable/i)).toBeInTheDocument();
  expect(screen.getAllByText(/No files changed/i).length).toBeGreaterThan(0);

  fireEvent.click(screen.getByRole("button", { name: /Try again/i }));

  expect(
    await screen.findByText(/Nothing needs your eyes right now/i),
  ).toBeInTheDocument();
  await waitFor(() => {
    expect(api.getHomeOverview).toHaveBeenCalledTimes(2);
  });
  expect(onNavigate).not.toHaveBeenCalled();
});
