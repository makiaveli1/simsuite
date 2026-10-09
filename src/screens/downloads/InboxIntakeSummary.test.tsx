import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { InboxIntakeSummary } from "./InboxIntakeSummary";

// U6c Casual intake layout stays one action forward with optional depth.
afterEach(() => cleanup());

it("explains Inbox intake review without exposing file-changing actions", () => {
  const onNavigate = vi.fn();
  const onReviewItems = vi.fn();
  render(
    <InboxIntakeSummary
      userView="standard"
      totalItems={4}
      readyCount={2}
      reviewCount={1}
      blockedCount={1}
      watchedPath="C:\\Users\\Player\\Downloads"
      lastCheckLabel="Last check 5/14/2026, 10:00 PM"
      onNavigate={onNavigate}
      onReviewItems={onReviewItems}
      onRefresh={vi.fn()}
    />,
  );

  expect(
    screen.getByRole("heading", {
      name: /Review new downloads and imported batches/i,
    }),
  ).toBeVisible();
  expect(screen.getByText(/No files changed/i)).toBeVisible();
  expect(screen.getByText(/before content becomes part of Library or Organize planning/i)).toBeVisible();
  const technicalDetails = screen
    .getByText(/Technical details/i)
    .closest("details") as HTMLDetailsElement;
  const watchedFolderValue = Array.from(
    technicalDetails.querySelectorAll("code"),
  ).find((node) => /Users.*Player.*Downloads/.test(node.textContent ?? ""));

  expect(watchedFolderValue).toBeTruthy();
  expect(technicalDetails.open).toBe(false);
  expect(watchedFolderValue).not.toBeVisible();

  fireEvent.click(screen.getByText(/Technical details/i));
  expect(technicalDetails.open).toBe(true);
  expect(watchedFolderValue).toBeVisible();

  fireEvent.click(screen.getByRole("button", { name: /Review items/i }));
  expect(onReviewItems).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole("button", { name: /Plan a Tidy-Up/i }));
  expect(onNavigate).toHaveBeenCalledWith("organize");
  fireEvent.click(screen.getByRole("button", { name: /Open My Mods/i }));
  expect(onNavigate).toHaveBeenCalledWith("library");

  const enabledLabels = screen
    .getAllByRole("button")
    .filter((button) => !(button as HTMLButtonElement).disabled)
    .map((button) => button.textContent ?? "");
  expect(enabledLabels).not.toEqual(
    expect.arrayContaining([
      expect.stringMatching(
        /apply|move files|delete|clean up|cleanup|quarantine|commit|reject|fix/i,
      ),
    ]),
  );
});

it("gives Casual one primary review action and tucks secondary destinations away", () => {
  const onReviewItems = vi.fn();
  const onNavigate = vi.fn();
  render(
    <InboxIntakeSummary
      userView="beginner"
      totalItems={4}
      readyCount={2}
      reviewCount={1}
      blockedCount={1}
      watchedPath="C:\\Users\\Player\\Downloads"
      lastCheckLabel="Last check 5/14/2026, 10:00 PM"
      onNavigate={onNavigate}
      onReviewItems={onReviewItems}
      onRefresh={vi.fn()}
    />,
  );

  fireEvent.click(screen.getByRole("button", { name: /Review items/i }));
  expect(onReviewItems).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/No files changed/i)).toBeVisible();

  const morePlaces = screen.getByText(/More places/i).closest("details")!;
  expect(morePlaces.open).toBe(false);
  expect(within(morePlaces).queryByRole("button", { name: /Plan a Tidy-Up/i })).not.toBeVisible();
  fireEvent.click(screen.getByText(/More places/i));
  expect(within(morePlaces).getByRole("button", { name: /Plan a Tidy-Up/i })).toBeVisible();
  expect(within(morePlaces).getByRole("button", { name: /Open My Mods/i })).toBeVisible();
});
