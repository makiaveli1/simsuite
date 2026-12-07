import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { UiPreferencesProvider } from "../components/UiPreferencesContext";
import { api } from "../lib/api";
import type { ReviewQueueItem, Screen, UserView } from "../lib/types";
import { ReviewScreen } from "./ReviewScreen";

vi.mock("../lib/api", () => ({
  api: {
    getReviewQueue: vi.fn(),
  },
}));

const reviewItems: ReviewQueueItem[] = [
  {
    id: 1,
    fileId: 101,
    filename: "deep-script.package",
    path: "C:/Mods/Deep/Creator/deep-script.package",
    reason: "unsafe_script_depth",
    confidence: 0.91,
    kind: "ScriptMods",
    subtype: null,
    creator: "Creator One",
    suggestedPath: "C:/Mods/Creator One/deep-script.package",
    safetyNotes: ["Script is deeper than the safe install depth."],
    sourceLocation: "Mods",
  },
  {
    id: 2,
    fileId: 102,
    filename: "unclear-type.package",
    path: "C:/Mods/unclear-type.package",
    reason: "low_confidence_type",
    confidence: 0.42,
    kind: "Unknown",
    subtype: null,
    creator: null,
    suggestedPath: null,
    safetyNotes: [],
    sourceLocation: "Mods",
  },
];

function renderReview(userView: UserView) {
  vi.mocked(api.getReviewQueue).mockResolvedValue(reviewItems);
  const onNavigate = vi.fn<(screen: Screen) => void>();
  const mode = userView === "beginner" ? "casual" : "seasoned";

  render(
    <UiPreferencesProvider mode={mode}>
      <ReviewScreen
        refreshVersion={0}
        onNavigate={onNavigate}
        userView={userView}
      />
    </UiPreferencesProvider>,
  );

  return { onNavigate };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("keeps Casual Needs review focused on the queue and folds the breakdown on demand", async () => {
  const { onNavigate } = renderReview("beginner");

  expect(
    await screen.findByRole("heading", { level: 1, name: "Needs review" }),
  ).toBeInTheDocument();
  expect(await screen.findByText("deep-script.package")).toBeInTheDocument();
  expect(screen.getByText("Nothing moves from this screen.")).toBeInTheDocument();

  const insights = document.querySelector<HTMLDetailsElement>(
    ".review-insights-disclosure",
  );
  if (!insights) throw new Error("Expected review insights disclosure.");
  expect(insights.open).toBe(false);
  expect(screen.queryByRole("button", { name: "Queue" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Balanced" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Focus" })).not.toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: "Creators" })).toHaveLength(1);

  fireEvent.click(screen.getByText("Confidence and reasons"));
  expect(insights.open).toBe(true);
  expect(within(insights).getByText("Strong clues")).toBeInTheDocument();
  expect(within(insights).getByText("unsafe script depth")).toBeInTheDocument();

  const tidyUpAction = await screen.findByRole("button", { name: "Open Tidy Up" });
  fireEvent.click(tidyUpAction);
  expect(onNavigate).toHaveBeenCalledWith("organize");
});

it("keeps the breakdown and queue layout presets available in the advanced view", async () => {
  renderReview("standard");

  expect(
    await screen.findByRole("heading", { level: 1, name: "Needs review" }),
  ).toBeInTheDocument();
  expect(await screen.findByText("deep-script.package")).toBeInTheDocument();

  const insights = document.querySelector<HTMLDetailsElement>(
    ".review-insights-disclosure",
  );
  expect(insights?.open).toBe(true);
  expect(screen.getByText("High confidence")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Queue" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Balanced" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Focus" })).toBeInTheDocument();
  expect(screen.getAllByRole("button", { name: "Creators" })).toHaveLength(1);
});
