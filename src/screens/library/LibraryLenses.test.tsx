import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { LibraryLenses } from "./LibraryLenses";
import type { Screen } from "../../lib/types";

// UX plan U4: the audits, Duplicates, and Needs review are lenses inside
// My Mods. They keep their own screens and layouts; this strip is the entry.

afterEach(() => {
  cleanup();
});

it("offers the four lenses with one-vocabulary labels and navigates to each", () => {
  const onNavigate = vi.fn<(screen: Screen) => void>();
  render(<LibraryLenses onNavigate={onNavigate} />);

  expect(screen.getByRole("button", { name: /^Creators$/i })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /^Types$/i })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /^Duplicates$/i })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Needs review/i })).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: /^Creators$/i }));
  expect(onNavigate).toHaveBeenCalledWith("creatorAudit");
  fireEvent.click(screen.getByRole("button", { name: /^Types$/i }));
  expect(onNavigate).toHaveBeenCalledWith("categoryAudit");
  fireEvent.click(screen.getByRole("button", { name: /^Duplicates$/i }));
  expect(onNavigate).toHaveBeenCalledWith("duplicates");
  fireEvent.click(screen.getByRole("button", { name: /Needs review/i }));
  expect(onNavigate).toHaveBeenCalledWith("review");
  expect(onNavigate).toHaveBeenCalledTimes(4);
});

it("never leaks engineering nouns or preview-safety claims into lens copy", () => {
  render(<LibraryLenses onNavigate={() => {}} />);

  const bodyText = document.body.textContent ?? "";
  expect(bodyText).not.toMatch(
    /Plan Preview|Staging|ApplyPlan|dry-run|ready to apply|safe to move|safe to delete/i,
  );
});
