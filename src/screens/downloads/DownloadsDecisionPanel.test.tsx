import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { DownloadsDecisionPanel } from "./DownloadsDecisionPanel";

afterEach(() => cleanup());

function enabledButtonNames() {
  return screen
    .getAllByRole("button")
    .filter((button) => !(button as HTMLButtonElement).disabled)
    .map((button) => button.textContent ?? "");
}

it("keeps Inbox decisions preview-only when file actions are blocked", () => {
  render(
    <DownloadsDecisionPanel
      userView="standard"
      title="SpringRefreshPack.zip"
      laneLabel="Ready for review"
      badges={[]}
      signals={[]}
      summary="No files changed."
      nextStepTitle="Review this inbox batch"
      nextStepDescription="Use Inbox to understand what arrived before creating a preview plan."
      primaryActionLabel="Apply"
      onPrimaryAction={() => {}}
      secondaryActionLabel="Reject"
      onSecondaryAction={() => {}}
      onOpenProof={() => {}}
      proofSummary="Open the files and proof when you need the full story."
      fileActionsBlocked
    />,
  );

  expect(screen.getByText(/Not ready to apply yet/i)).toBeVisible();
  expect(screen.getByText(/Inbox is review-only/i)).toBeVisible();
  expect(enabledButtonNames()).not.toEqual(
    expect.arrayContaining([
      expect.stringMatching(
        /apply|reject|move files|clean up|quarantine|delete|commit|fix/i,
      ),
    ]),
  );
});

it("puts Casual evidence signals behind a why-details disclosure", () => {
  render(
    <DownloadsDecisionPanel
      userView="beginner"
      title="SpringRefreshPack.zip"
      laneLabel="Waiting on you"
      resolvedLane="waiting_on_you"
      badges={[]}
      signals={[
        {
          id: "version",
          tone: "review",
          label: "Update lead",
          title: "A tracked page changed",
          body: "The saved page has a newer version cue.",
        },
      ]}
      summary="This download needs one more choice."
      nextStepTitle="Review the version clue"
      nextStepDescription="Check the saved page before deciding what to do next."
      onOpenProof={() => {}}
      proofSummary="Open the full evidence when you want it."
      fileActionsBlocked
    />,
  );

  const details = screen.getByText(/Why this needs a look/i).closest("details")!;
  expect(details.open).toBe(false);
  expect(within(details).getByText("A tracked page changed")).not.toBeVisible();
  expect(screen.getByText("Review the version clue")).toBeVisible();

  fireEvent.click(screen.getByText(/Why this needs a look/i));
  expect(within(details).getByText("A tracked page changed")).toBeVisible();
});
