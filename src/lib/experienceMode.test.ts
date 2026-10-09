import { describe, expect, it } from "vitest";
import { EXPERIENCE_MODE_PROFILES } from "./experienceMode";

const U4_SIDEBAR_SCREENS = [
  "home",
  "downloads",
  "library",
  "organize",
  "health",
  "settings",
] as const;

describe("experience mode navigation", () => {
  it("keeps Plan Preview out of the normal sidebar modes", () => {
    for (const profile of Object.values(EXPERIENCE_MODE_PROFILES)) {
      expect(profile.primaryScreens).not.toContain("staging");
      expect(profile.toolScreens).not.toContain("staging");
    }
  });

  it("gives every mode the same destinations (UX plan U4: modes change density, not rooms)", () => {
    for (const profile of Object.values(EXPERIENCE_MODE_PROFILES)) {
      expect(profile.primaryScreens).toEqual([...U4_SIDEBAR_SCREENS]);
      expect(profile.toolScreens).toEqual([]);
    }
  });

  it("keeps Updates, the audits, Duplicates, and Needs review out of the sidebar but routable", () => {
    const lensScreens = [
      "updates",
      "creatorAudit",
      "categoryAudit",
      "duplicates",
      "review",
      "staging",
    ];
    for (const profile of Object.values(EXPERIENCE_MODE_PROFILES)) {
      for (const screen of lensScreens) {
        expect(profile.primaryScreens).not.toContain(screen);
      }
    }
  });
});
