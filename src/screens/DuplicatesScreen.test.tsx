import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { UiPreferencesProvider } from "../components/UiPreferencesContext";
import { api } from "../lib/api";
import { DuplicatesScreen } from "./DuplicatesScreen";
import type { DuplicateOverview, DuplicatePair } from "../lib/types";

vi.mock("../lib/api", () => ({
  api: {
    getDuplicateOverview: vi.fn(),
    listDuplicatePairs: vi.fn(),
  },
}));

const overview: DuplicateOverview = {
  totalPairs: 2,
  exactPairs: 1,
  filenamePairs: 1,
  versionPairs: 0,
};

const duplicatePairs: DuplicatePair[] = [
  {
    id: 1,
    duplicateType: "filename",
    detectionMethod: "Filename match",
    isDuplicate: false,
    comparisonKind: "name_match_review",
    classification: "name_match_review",
    classificationLabel: "Name match",
    confidenceLabel: "Name match",
    evidence: ["Same filename", "Creator unknown"],
    cautions: ["Compare before changing anything"],
    primaryFileId: 11,
    primaryFilename: "Other.package",
    primaryPath: "C:\\Fixtures\\Mods\\Other.package",
    primaryCreator: null,
    primaryHash: null,
    primaryModifiedAt: null,
    primarySize: 120,
    secondaryFileId: 12,
    secondaryFilename: "Other Copy.package",
    secondaryPath: "C:\\Fixtures\\Mods\\Other Copy.package",
    secondaryCreator: null,
    secondaryHash: null,
    secondaryModifiedAt: null,
    secondarySize: 120,
  },
  {
    id: 2,
    duplicateType: "exact",
    detectionMethod: "Exact hash match",
    isDuplicate: true,
    comparisonKind: "exact_file",
    classification: "duplicate",
    classificationLabel: "Duplicate",
    confidenceLabel: "Same file contents",
    evidence: ["Same file contents", "Size matches", "Creator matches"],
    cautions: ["Compare before changing anything"],
    primaryFileId: 42,
    primaryFilename: "mc_cmd_center.package",
    primaryPath: "C:\\Fixtures\\Mods\\MCCC\\mc_cmd_center.package",
    primaryCreator: "Deaderpool",
    primaryHash: "abc",
    primaryModifiedAt: "2026-05-12T09:30:00Z",
    primarySize: 2048,
    secondaryFileId: 43,
    secondaryFilename: "mc_cmd_center copy.package",
    secondaryPath: "C:\\Fixtures\\Mods\\MCCC Copy\\mc_cmd_center.package",
    secondaryCreator: "Deaderpool",
    secondaryHash: "abc",
    secondaryModifiedAt: null,
    secondarySize: 2048,
  },
];

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("focuses a duplicate pair when Library opens Duplicates with file context", async () => {
  vi.mocked(api.getDuplicateOverview).mockResolvedValue(overview);
  vi.mocked(api.listDuplicatePairs).mockResolvedValue(duplicatePairs);

  render(
    <UiPreferencesProvider mode="seasoned">
      <DuplicatesScreen
        refreshVersion={0}
        onNavigate={() => {}}
        userView="standard"
        initialFileIds={[42]}
      />
    </UiPreferencesProvider>,
  );

  expect(await screen.findByText("Opened from Library.")).toBeVisible();
  expect(
    screen.getByText(/Focused a Library comparison for mc_cmd_center\.package/i),
  ).toBeVisible();
  expect(screen.getAllByText("mc_cmd_center.package").length).toBeGreaterThan(0);
  expect(
    await screen.findByRole("heading", { name: "Compare this pair" }),
  ).toBeInTheDocument();
  expect(screen.getByText(/^Seen on/)).toBeInTheDocument();

  const comparison = document.querySelector<HTMLDivElement>(".duplicates-compare-grid");
  if (!comparison) throw new Error("Expected a labeled comparison region.");
  expect(comparison).toHaveAttribute("role", "group");
  expect(comparison).toHaveAttribute("aria-label", "Files being compared");
  const fileCards = [...comparison.querySelectorAll(".duplicates-file-card")];
  expect(fileCards).toHaveLength(2);
  expect(fileCards[0]).toHaveAttribute("role", "group");
  expect(fileCards[0]).toHaveAttribute("aria-label", "Primary file");

  const pairQueue = document.querySelector<HTMLDivElement>(".duplicates-queue-list");
  if (!pairQueue) throw new Error("Expected a labeled comparison queue.");
  expect(pairQueue).toHaveAttribute("role", "group");
  expect(pairQueue).toHaveAttribute("aria-label", "Comparison pairs");
  const focusedPair = screen.getByRole("button", {
    name: /mc_cmd_center\.package.*mc_cmd_center copy\.package/,
  });
  expect(focusedPair).toHaveAttribute("aria-pressed", "true");

  const comparisonLayout = document.querySelector<HTMLDivElement>(
    ".duplicates-layout-presets",
  );
  if (!comparisonLayout) throw new Error("Expected the comparison layout controls.");
  expect(comparisonLayout).toHaveAttribute("role", "group");
  expect(comparisonLayout).toHaveAttribute("aria-label", "Comparison layout");
  expect(screen.getByRole("button", { name: "Balanced" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  expect(
    screen.queryByText(
      /possible duplicate|duplicate candidate|safe to delete|confirmed duplicate/i,
    ),
  ).toBeNull();
});

it("offers a Home recovery action when the current scan has no comparison pairs", async () => {
  const onNavigate = vi.fn();
  vi.mocked(api.getDuplicateOverview).mockResolvedValue({
    totalPairs: 0,
    exactPairs: 0,
    filenamePairs: 0,
    versionPairs: 0,
  });
  vi.mocked(api.listDuplicatePairs).mockResolvedValue([]);

  render(
    <UiPreferencesProvider mode="seasoned">
      <DuplicatesScreen refreshVersion={0} onNavigate={onNavigate} userView="standard" />
    </UiPreferencesProvider>,
  );

  expect(
    await screen.findByRole("heading", { name: "No duplicate pairs found" }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Go to Home" }));
  expect(onNavigate).toHaveBeenCalledWith("home");
});

it("offers to clear comparison filters when they hide all available pairs", async () => {
  vi.mocked(api.getDuplicateOverview).mockResolvedValue(overview);
  vi.mocked(api.listDuplicatePairs).mockResolvedValue(duplicatePairs);

  render(
    <UiPreferencesProvider mode="seasoned">
      <DuplicatesScreen refreshVersion={0} onNavigate={() => {}} userView="standard" />
    </UiPreferencesProvider>,
  );
  expect(await screen.findByRole("heading", { name: "Duplicate intelligence" })).toBeInTheDocument();

  fireEvent.change(await screen.findByRole("textbox", { name: "Search" }), {
    target: { value: "no matching file" },
  });
  expect(
    await screen.findByRole("heading", { name: "No pairs match the current filter" }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Clear search and match type" }));
  const visiblePairs = await screen.findAllByText("Other.package");
  expect(visiblePairs.length).toBeGreaterThan(0);
});

it("shows a retry state instead of an empty scan when comparison loading fails", async () => {
  vi.mocked(api.getDuplicateOverview)
    .mockRejectedValueOnce(new Error("Database unavailable"))
    .mockResolvedValue(overview);
  vi.mocked(api.listDuplicatePairs).mockResolvedValue(duplicatePairs);

  render(
    <UiPreferencesProvider mode="seasoned">
      <DuplicatesScreen refreshVersion={0} onNavigate={() => {}} userView="standard" />
    </UiPreferencesProvider>,
  );

  expect(
    await screen.findByRole("heading", { name: "Could not load comparisons" }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("heading", { name: "No duplicate pairs found" }),
  ).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(
    await screen.findByRole("heading", { name: "Duplicate intelligence" }),
  ).toBeInTheDocument();
});

it("keeps the last successful comparison set visible when refresh fails", async () => {
  vi.mocked(api.getDuplicateOverview)
    .mockResolvedValueOnce(overview)
    .mockRejectedValueOnce(new Error("Database unavailable"));
  vi.mocked(api.listDuplicatePairs).mockResolvedValue(duplicatePairs);

  render(
    <UiPreferencesProvider mode="seasoned">
      <DuplicatesScreen refreshVersion={0} onNavigate={() => {}} userView="standard" />
    </UiPreferencesProvider>,
  );

  expect(
    await screen.findByRole("heading", { name: "Duplicate intelligence" }),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));

  expect(await screen.findByRole("status")).toHaveTextContent(
    "Showing the last successfully loaded comparison set.",
  );
  expect(screen.getAllByText("Other.package").length).toBeGreaterThan(0);
});
