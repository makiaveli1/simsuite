import { describe, expect, it } from "vitest";
import { screenLabel, screenHelperLine, reviewLabel } from "./uiLanguage";
import type { Screen } from "./types";

const ALL_SCREENS: Screen[] = [
  "home",
  "downloads",
  "library",
  "updates",
  "creatorAudit",
  "categoryAudit",
  "duplicates",
  "health",
  "organize",
  "review",
  "staging",
  "settings",
];

const ALL_VIEWS = ["beginner", "standard", "power"] as const;

describe("user-facing screen language (UX Consolidation Plan U1)", () => {
  it("gives every mode the same plain screen names", () => {
    for (const view of ALL_VIEWS) {
      expect(screenLabel("downloads", view)).toBe("New Stuff");
      expect(screenLabel("library", view)).toBe("My Mods");
      expect(screenLabel("organize", view)).toBe("Tidy Up");
      expect(screenLabel("review", view)).toBe("Needs review");
      expect(screenLabel("staging", view)).toBe("Plan");
      expect(reviewLabel(view)).toBe("Needs review");
    }
  });

  it("keeps engineering nouns and stale synonyms out of screen labels", () => {
    for (const view of ALL_VIEWS) {
      for (const screen of ALL_SCREENS) {
        const label = screenLabel(screen, view);
        expect(label).not.toMatch(
          /staging|ApplyPlan|Plan Preview|dry-run|My CC|Same file\?|Same Mod Twice/i,
        );
        expect(label.length).toBeGreaterThan(0);
      }
    }
  });

  it("keeps the compatibility Plan surface preview-only in helper copy", () => {
    expect(screenHelperLine("staging", "standard")).toMatch(/Plan\b/);
    expect(screenHelperLine("staging", "power")).toMatch(/Plan\b/);
    for (const view of ALL_VIEWS) {
      expect(screenHelperLine("staging", view)).not.toMatch(/Plan Preview/i);
    }
    expect(screenHelperLine("staging", "standard")).toMatch(
      /without changing files/i,
    );
    expect(screenHelperLine("staging", "beginner")).toMatch(
      /before anything changes/i,
    );
  });
});
