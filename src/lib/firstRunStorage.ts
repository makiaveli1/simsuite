/**
 * firstRunStorage.ts
 *
 * First-run welcome dismissal (UX Consolidation Plan U5).
 * The welcome flow is skippable and never repeats for returning users:
 * once dismissed or completed it stays dismissed permanently.
 */

const FIRST_RUN_KEY = "simsuite:first-run:dismissed";

/** True once the user skipped the welcome or finished the guided first scan. */
export function isFirstRunDismissed(): boolean {
  try {
    return localStorage.getItem(FIRST_RUN_KEY) === "true";
  } catch {
    return false;
  }
}

/** Permanently dismiss the first-run welcome. */
export function setFirstRunDismissed(): void {
  try {
    localStorage.setItem(FIRST_RUN_KEY, "true");
  } catch {
    // Storage can be unavailable (for example in locked-down embeds); the
    // flow then simply resolves again next launch, which is safe.
  }
}
