import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FirstRunFlow } from "./FirstRunFlow";
import { isFirstRunDismissed, setFirstRunDismissed } from "../lib/firstRunStorage";
import type { DetectedLibraryPaths } from "../lib/types";

// UX plan U5: welcome -> find folders -> confirm -> first scan. Skippable at
// every step, never a blocking modal, and never repeats once dismissed.

const detectedPaths: DetectedLibraryPaths = {
  modsPath: "C:/Users/you/Documents/Electronic Arts/The Sims 4/Mods",
  trayPath: "C:/Users/you/Documents/Electronic Arts/The Sims 4/Tray",
  downloadsPath: null,
};

type FlowProps = Parameters<typeof FirstRunFlow>[0];

function flowProps(overrides: Partial<FlowProps> = {}): FlowProps {
  return {
    detectedPaths,
    isScanning: false,
    scanReady: false,
    onDetect: vi.fn(),
    onApplyDetected: vi.fn(),
    onScan: vi.fn(),
    onSkip: vi.fn(),
    onFinish: vi.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  globalThis.localStorage?.clear();
});

afterEach(() => {
  cleanup();
  globalThis.localStorage?.clear();
});

it("welcomes first, then shows the detected folders for a one-click confirm", () => {
  const props = flowProps();
  render(<FirstRunFlow {...props} />);

  expect(
    screen.getByText(
      /See what's in your Sims 4 folders, check new downloads, and tidy up - without ever losing a file/i,
    ),
  ).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: /Find my Sims folders/i }));
  expect(props.onDetect).toHaveBeenCalledTimes(1);

  expect(
    screen.getByText(/These Sims 4 folders were found on this computer/i),
  ).toBeInTheDocument();
  expect(screen.getByText(/The Sims 4\/Mods/i)).toBeInTheDocument();
  expect(
    screen.getByText(/^Not found - pick it yourself below\.$/i),
  ).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: /Use these folders/i }));
  expect(props.onApplyDetected).toHaveBeenCalledTimes(1);

  expect(screen.getByText(/One scan makes the counts real/i)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Scan now/i })).toBeInTheDocument();
});

it("runs the first scan from the flow and reports completion once the scan lands", async () => {
  const props = flowProps();
  const { rerender } = render(<FirstRunFlow {...props} />);

  fireEvent.click(screen.getByRole("button", { name: /Find my Sims folders/i }));
  fireEvent.click(screen.getByRole("button", { name: /Use these folders/i }));
  fireEvent.click(screen.getByRole("button", { name: /Scan now/i }));
  expect(props.onScan).toHaveBeenCalledTimes(1);

  rerender(<FirstRunFlow {...props} isScanning scanReady={false} />);
  expect(screen.getByRole("button", { name: /Scanning\.\.\./i })).toBeDisabled();

  rerender(<FirstRunFlow {...props} isScanning={false} scanReady />);
  await waitFor(() => {
    expect(props.onFinish).toHaveBeenCalledTimes(1);
  });
});

it("stays skippable at every step", () => {
  const props = flowProps();
  const { rerender } = render(<FirstRunFlow {...props} />);

  fireEvent.click(screen.getByRole("button", { name: /Skip for now/i }));
  expect(props.onSkip).toHaveBeenCalledTimes(1);

  rerender(<FirstRunFlow {...props} />);
  fireEvent.click(screen.getByRole("button", { name: /Find my Sims folders/i }));
  fireEvent.click(screen.getByRole("button", { name: /Skip for now/i }));
  expect(props.onSkip).toHaveBeenCalledTimes(2);
});

it("keeps first-run copy free of safety claims and engineering nouns", () => {
  render(<FirstRunFlow {...flowProps()} />);

  const bodyText = document.body.textContent ?? "";
  expect(bodyText).not.toMatch(
    /ready to apply|safe to move|safe to delete|confirmed safe|ai verified|auto-fix|auto-quarantine|staging|applyplan|dry-run/i,
  );
});

it("dismissal storage is permanent once set", () => {
  expect(isFirstRunDismissed()).toBe(false);
  setFirstRunDismissed();
  expect(isFirstRunDismissed()).toBe(true);
});
