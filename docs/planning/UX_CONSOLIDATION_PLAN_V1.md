# SimSuite UX Consolidation Plan V1 — Seamless and Simple Without Weakening Safety

Date: 2026-10-08

Status: **Design proposal only.** This document changes no code, no routes, and
no copy by itself. It is the product answer to one question: *how do we make
the whole experience seamless and easy while keeping every safety boundary
intact?* Every change listed here is presentation and routing only. No backend
safety logic, no gating, no trust-boundary copy rules, and no verification
lanes are relaxed by anything in this plan. Where a change touches copy that
the trust-boundary tests guard, the change must extend those tests, never
weaken them.

## 0. Evidence baseline (what makes the app confusing today)

Collected from the live code, not guesses:

- **Eleven sidebar destinations** (`src/components/layout/Sidebar.tsx:37-47`):
  Home, Inbox, Library, Updates, Creators, Types, Duplicates, Organize, Review,
  Settings, Plan Preview. Three of these are already known folds (Creators,
  Types per the existing navigation plan; Plan Preview is a compatibility
  route). All modes still show almost everything: even the "Casual" profile
  lists nine primary screens (`src/lib/experienceMode.ts:44-55`).
- **Users must learn internal concepts to act**: "Plan Preview", "Staging",
  "ApplyPlan", "dry-run", "operation-set hash", "provenance", "confirmation
  token". These are engineering nouns; several appear in user-visible labels
  today.
- **Dead-end states**: Home's journey cards are the right idea
  (`src/screens/HomeScreen.tsx:313-353`), but they lead to screens that each
  need their own re-orientation. The status panels explain what is blocked
  ("Apply is not ready yet") more often than what to do next.
- **Three names for the same workflow**: Organize vs Tidy Up vs Create
  Organization Preview vs Plan Preview vs Pending Batches. The app already
  ships a per-mode label system (`src/lib/uiLanguage.ts:12-23`) proving the
  team knew naming was a problem — but per-mode synonyms multiply testing and
  confusion rather than fixing the underlying structure.
- **Existing planning already agrees**: `NAVIGATION_WORKFLOW_ARCHITECTURE_V1.md`
  recommends folding Creators/Types into Library lenses, moving Duplicates
  toward a Library/Review workbench, and hiding Plan Preview. This plan
  finishes that thought and adds the pieces it never covered: first-run flow,
  one-readiness-check language, and status-with-next-step copy rules.

## 1. The one rule that drives everything

> **The user's job is the navigation. Engineering is a drawer.**

A player wants four things: *look at my stuff*, *new stuff arrived*, *tidy my
mess*, *keep it healthy*. Every screen that is not one of those four jobs —
or Settings — becomes a lens, a filter, or a step inside one of them.

## 2. Target structure: four jobs plus Settings

| New top level | Plain meaning | What it absorbs (nothing deleted) |
| --- | --- | --- |
| **My Mods** | Everything installed, browsable | Library (list/grid/folder), Creators lens, Types lens, Duplicates workbench as a *comparison view*, Review queue as a *needs-attention filter* with its full workflow one click deep |
| **New Stuff** | Things that just arrived | Inbox/Downloads intake, batch review, guided special-mod flow |
| **Tidy Up** | Plan and (later) apply organization | Organize (Create plan, Saved plans, Pending batches), readiness check, future confirm step |
| **Health** | Is anything wrong or outdated? | Updates, needs-review summaries, duplicate pressure, safety status — as a single "what needs my eyes" list with counts |
| **Settings** | Folders, behavior, help | Current Settings + Guide/Field Guide + about |

Plan Preview's compatibility route stays routable exactly as the navigation
plan requires; it simply stops being a destination anyone is sent to.

### Why four and not the old eleven

- Modes (Casual/Seasoned/Creator) stop deciding *which destinations exist* and
  start deciding *density*: default filters, preview sizes, evidence verbosity.
  One navigation to learn; the mode system becomes useful instead of
  structural.
- Cross-screen re-orientation drops from "which of 11 rooms am I in?" to
  "which of 4 jobs am I doing?". Lenses inside My Mods share one list, one
  inspector, one keyboard map — learning transfers.

## 3. One pipeline, one language: the Readiness Check

Today a saved plan shows five separate panels, each with its own vocabulary:
Validation preview, Dry-run preview, Operation preview, Confirmation token,
Confirmation Design V1. Users must infer that these are four stages of one
question. They should see one thing:

**"Is this plan ready?"** — one section inside the saved plan, with four
collapsible rows and one verdict line:

```
Readiness check                        [Run check]  checked 2 min ago
  ✓ Sources      41 of 41 files still present and unchanged
  ✓ Destinations  41 of 41 destinations free and inside your Mods folder
  … Backups       verification in progress (2 of 41)
  ⚠ Review       3 files need your decision → [Show the 3 files]
  ✓ Integrity     plan identity matches what was saved
Verdict line: "Ready to preview — not ready to move files yet."
[Show exact changes] [Show technical proof]
```

Rules that keep this honest:

- The verdict line may never say "safe to move", "ready to apply", or
  "approved". The existing banned-language test list governs it; this plan
  adds "ready to preview" as the strongest allowed positive.
- Hashes, digests, tokens, and algorithm names move under **Show technical
  proof** — present for power users and audit, absent from the default
  sentence. Bearer token values stay invisible exactly as today.
- One "Run check" button fans out to the existing preview commands; the
  five panels become one data structure in the UI. No backend change: the
  same commands return the same payloads, only the presentation merges.
- Every row's status ends with the single next action that clears it
  (the copy rules in §4). The section never ends on a bare word like
  "Blocked".

## 4. Copy rules: no status without a next step

The single highest-leverage change in this plan, and the cheapest:

1. **Status = fact + action.** Not "Blocked" but "Blocked — 2 files no
   longer exist on disk. [Rescan library]".
2. **One vocabulary, everywhere.** Pick: *Ready to preview / Needs your
   decision / Needs a rescan / Not supported yet*. The five-tier evidence
   language already defined in Home stays as the tooltip depth, not the
   headline.
3. **Kill engineering nouns in labels.** "Plan Preview" → "Plan", "Staging"
   → never shown, "ApplyPlan" → "plan", "dry-run" → "rehearsal" (or simply
   part of the readiness check), "operation-set hash" → under technical
   proof. The per-mode synonym system (My CC vs Library, Same file? vs
   Duplicates, Tidy Up vs Organize) collapses to one set of plain names —
   modes change density, not vocabulary, so tests and users see one truth.
4. **Explain scope once, at the moment of relevance.** "SimSuite never
   changes files without showing you exactly what will happen first" — said
   on Home, in Tidy Up, and in the confirm step of the future Apply. Not
   repeated as boilerplate on every panel (the current safety strips repeat
   nearly identical sentences many times per screen).

## 5. First-run flow (the "seamless" promise actually delivered)

Built on the `onboard` principles: value first, teach in context, skippable.

1. **Welcome (one screen, skippable):** what SimSuite does in one sentence —
   "See what's in your Sims 4 folders, check new downloads, and tidy up —
   without ever losing a file." One button: **Find my Sims folders**.
2. **Auto-detect:** `detect_default_library_paths` already exists — the
   backend already finds `Documents/Electronic Arts/The Sims 4`. Show the
   found paths with a one-line confirm and an option to change folders.
   The user's first decision is a checkbox, not a file picker.
3. **First scan, visible:** one button, real progress, plain words
   ("Reading 2,140 files…"). The scanner overlay exists; it needs to feel
   like step 3 of 3, not a modal interruption.
4. **Land on a plain-English summary** — the Home the app already has, minus
   the engineering: "Everything scanned. 6 exact duplicates found. 3 mods
   have update leads. 2,131 files look fine. [Look at the 6 duplicates]". The
   journey cards survive as this landing surface — they were the best UX idea
   in the current app — but they stop being Home's decoration and become the
   primary model for every screen: *here is what's true, here is what to do.*
5. **Never re-run for returning users:** the summary is the Home. Onboarding
   never repeats (dismissals respected, per the existing pattern).

Returning-user re-entry is the same screen with live counts — no separate
"dashboard" concept to learn.

## 6. Progressive disclosure model (three depths, consistent everywhere)

| Depth | Who it's for | What lives there |
| --- | --- | --- |
| **Headline** | Everyone | Verdict lines, counts, one next action |
| **Show the files** | Anyone curious | The exact list: names, source → destination, per-file evidence |
| **Technical proof** | Power users, audits | Hashes, provenance, algorithm versions, raw caveats |

Every list, every status, every plan gets the same three depths. This is the
mechanism that lets the app be simple by default and deep on demand — and
it is the pattern the Saved Plans UI already half-implements with its
capped lists and technical-details drawers; it just needs to be uniform.

## 7. What each current screen becomes

| Today | Becomes | Notes |
| --- | --- | --- |
| Home | The landing summary (first-run step 4 becomes the permanent Home) | Journey cards become the universal status+action pattern |
| Library | **My Mods** main surface | Unchanged internally; gains the lenses below |
| Creators | Lens/filter inside My Mods | Exactly the existing navigation plan's Phase 3 |
| Types | Lens/filter inside My Mods | Same |
| Duplicates | **Comparison view** inside My Mods (and a Health entry point) | Deterministic-duplicate language intact; no cleanup implication |
| Review | **Needs-attention filter** inside My Mods with full workflow one click deep | Review is a workflow, not a room — the queue keeps its own focused layout when opened |
| Inbox/Downloads | **New Stuff** | Renamed only at the navigation level; internals unchanged |
| Updates | Feeds **Health** list + becomes an Updates workbench inside it | Reminder-only vs supported distinction preserved verbatim |
| Organize | **Tidy Up** with the merged Readiness Check | All five preview panels become one; saved plans unchanged otherwise |
| Plan Preview (Staging) | Compatibility route only; no nav entry | Already the plan; finished here |
| Settings | Settings + Help | Field Guide moves here per the existing plan |

## 8. Implementation phases (each independently shippable, each preserving green lanes)

Phase order is chosen so every phase is useful alone and no phase ever
weakens a safety claim.

**Phase U1 — Copy and labels only (no routing).**
Unify vocabulary, apply status+action copy rules, collapse per-mode synonyms.
Extend the copy-audit tests in the same PR. Cheapest, highest leverage,
zero structural risk. Exit: all existing tests pass with the new copy baked
into the assertions.

**Phase U2 — Readiness Check merge (Organize only).**
One section replaces five panels behind the same data. Keep the five commands
untouched; only the presentation merges. Exit: Organize tests pass; a new test
asserts the merged section never shows bare statuses or banned phrases and
that technical proof stays behind its toggle.

**Phase U3 — Health surface.**
New aggregate list over existing data (updates, review queue, duplicate
pressure). Read-only; every row uses status+action copy. Exit: new screen
tests in the existing copy-audit style; no backend changes.

**Phase U4 — Navigation consolidation.**
Sidebar to four jobs + Settings; Creators/Types lenses inside My Mods;
Duplicates comparison view; Review filter. Old routes stay routable
(compatibility requirement). Mode profiles switch from screen-lists to
density defaults. Exit: full vitest suite + tsc + build green; every
navigation test updated in the same PR.

**Phase U5 — First-run flow.**
Welcome → detect → confirm folders → scan → summary. Reuses
`detect_default_library_paths` and the scanner overlay; adds a completion
state. Skippable, never repeats. Exit: desktop proof lane extended with a
first-run scripted pass.

**Phase U6 — Layout and UX polish, one screen per slice (owner-requested; only after U1–U5 prove out).**
Every primary surface gets a significant layout pass. Each slice ships alone,
keeps the single vocabulary (U1), the Readiness Check structure (U2), the
Health row pattern (U3), the lens strip (U4), and the first-run card (U5),
and never touches a safety claim (§9). Priority order:

- **U6a Home.** Hero becomes verdict + one next action; module bands get one
  consistent card rhythm and spacing scale; snapshot/safety/evidence rows
  become scannable chips with links instead of tables; duplicated safety
  strips collapse toward the one scope sentence (§4.4).
- **U6b My Mods.** Toolbar regrouped into clear zones (search / filters /
  view); lens strip styled as a segmented control; inspector and detail-sheet
  alignment; list row density polish.
- **U6c New Stuff.** Intake summary hierarchy, lane rail clarity, decision
  panel rhythm.
- **U6d Tidy Up.** Plan list and readiness spacing rhythm; empty states with
  value + action; technical proof stays behind its toggle.
- **U6e Health.** Row grid alignment, verdict prominence, chip consistency
  with the rest of the system.
- **U6f Updates, Needs review, Duplicates, Settings.** Mode-rail clarity,
  queue density, compare-view alignment, settings grouping.

Exit per slice: full lane green (tsc, unit, build; desktop smoke when
navigation or flows move), visual review against the running app, copy-audit
extended wherever new copy lands, and no safety-language changes. The final
slice adds the classics: empty states with value + action (onboard
principles), motion budget, keyboard shortcuts unified across My Mods views.
Exit: design review + the existing audit skill checklist.

## 9. Verification and safety invariants (non-negotiable, per phase)

1. No banned phrase ever appears in user-facing copy; the copy-audit test
   list only grows, never shrinks.
2. No status is ever displayed without its next action.
3. Hashes, tokens, and provenance are never in headline copy; bearer token
   values never render.
4. Every phase ships with the full lane green: `tsc`, unit tests, build,
   Rust tests.
5. The preview-only boundary language stays verbatim wherever it applies;
   this plan changes where safety copy lives, never what it promises.
6. Desktop proof runs for any phase touching navigation or first-run.
7. Accessibility: labels and ARIA preserved on every rename; navigation
   depth increases only behind real headings/toggles (progressive disclosure
   must remain machine-readable).

## 10. What this plan deliberately does NOT do

- No changes to any backend command, gate, validation, or token logic.
- No removal of any capability — every current function remains reachable
  in ≤ 2 clicks from its job surface.
- No new trust decisions: the app still never claims broken, safe-to-delete,
  official-latest, or AI-verified anything.
- No dark patterns: confirmations stay honest, skipping stays easy, and
  "seamless" never means hiding what will happen to files. Seamlessness
  comes from clarity and defaults, not concealment.

## 11. Open questions for review

1. **Naming set:** "My Mods / New Stuff / Tidy Up / Health" — right tone, or
   prefer keeping any current names users may already know?
2. **Review's depth:** is one-click-into-focused-queue enough, or does Review
   need to remain a visible top-level destination for a while longer?
3. **Health scope for V1:** updates + review + duplicates only, or also
   include scan staleness ("you haven't scanned in 9 days") from day one?
4. **Mode system fate:** after U4, do Casual/Seasoned/Creator survive as
   density presets (recommended), or is even that too much structure?
5. **Sequencing:** start with U1 copy pass (recommended — immediate felt
   improvement, no structure risk) or go straight for U4 navigation?
