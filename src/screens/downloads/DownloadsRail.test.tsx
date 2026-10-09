import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { DownloadsRail } from "./DownloadsRail";

afterEach(() => cleanup());

it("shows compact lane counts and hides advanced filters in casual mode", () => {
  render(
    <DownloadsRail
      userView="beginner"
      watcherLabel="Watching"
      watchedPath="C:\\Users\\Player\\Downloads"
      lastCheckLabel="Last check 3/8/2026, 4:12 AM"
      activeItemsLabel="7 active item(s)"
      activeLane="ready_now"
      laneCounts={{
        ready_now: 1,
        special_setup: 2,
        waiting_on_you: 1,
        blocked: 3,
        done: 0,
        rejected: 0,
      }}
      search=""
      statusFilter=""
      selectedPreset="Category First"
      presetOptions={["Category First"]}
      onLaneChange={() => {}}
      onSearchChange={() => {}}
      onStatusFilterChange={() => {}}
      onPresetChange={() => {}}
      onToggleFilters={() => {}}
    />,
  );

  expect(screen.getByRole("heading", { name: /Inbox/i })).toBeVisible();
  expect(
    screen.getByText(/new downloads and imported batches stay here for review/i),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: /ready for review/i })).toBeVisible();
  expect(screen.queryByRole("button", { name: /more filters/i })).not.toBeInTheDocument();
});

it("keeps Casual focused on active lanes and folds folder/history details on demand", () => {
  const path = "C:\\Users\\Player\\Downloads";
  render(
    <DownloadsRail
      userView="beginner"
      watcherLabel="Watching"
      watchedPath={path}
      lastCheckLabel="Last check 3/8/2026, 4:12 AM"
      activeItemsLabel="7 active item(s)"
      activeLane="waiting_on_you"
      laneCounts={{
        ready_now: 1,
        special_setup: 2,
        waiting_on_you: 1,
        blocked: 3,
        done: 2,
        rejected: 1,
      }}
      search=""
      statusFilter=""
      selectedPreset="Category First"
      presetOptions={["Category First"]}
      onLaneChange={() => {}}
      onSearchChange={() => {}}
      onStatusFilterChange={() => {}}
      onPresetChange={() => {}}
      onToggleFilters={() => {}}
    />,
  );

  const lanes = document.querySelector<HTMLElement>(".downloads-lane-picker")!;
  expect(within(lanes).getByRole("button", { name: /Waiting on you/i })).toBeVisible();
  expect(within(lanes).getByRole("button", { name: /Blocked/i })).toBeVisible();

  const pastLanes = screen.getByText(/Previously reviewed/i).closest("details")!;
  expect(pastLanes.open).toBe(false);
  const historicalButtons = Array.from(
    pastLanes.querySelectorAll<HTMLButtonElement>("button"),
  );
  const reviewed = historicalButtons.find((button) => /Reviewed/i.test(button.textContent ?? ""))!;
  const setAside = historicalButtons.find((button) => /Set aside/i.test(button.textContent ?? ""))!;
  expect(reviewed).not.toBeVisible();
  expect(setAside).not.toBeVisible();

  const folderDetails = screen.getByText(/Folder details/i).closest("details")!;
  expect(folderDetails.open).toBe(false);
  expect(within(folderDetails).getByText(path)).not.toBeVisible();
  fireEvent.click(screen.getByText(/Folder details/i));
  expect(within(folderDetails).getByText(path)).toBeVisible();

  fireEvent.click(screen.getByText(/Previously reviewed/i));
  expect(within(pastLanes).getByRole("button", { name: /Reviewed/i })).toBeVisible();
  expect(within(pastLanes).getByRole("button", { name: /Set aside/i })).toBeVisible();
});
