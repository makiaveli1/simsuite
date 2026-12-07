# SimSuite implementation status

Last updated: 2026-10-08 (feature branch `feature/apply-safety-pipeline-v1`, unpushed)

## Current product state

SimSuite is in a **review, preview, validation, and dry-run** phase. The app has substantial scanning, indexing, inspection, duplicate review, Downloads/Inbox, Updates, Creator/Category Audit, and Organize draft-plan infrastructure.

The product is **not** ready to execute real user-file Apply or Restore operations. That boundary is intentional.

The feature branch adds the preview-to-token safety pipeline behind reviewed,
tested code with no file-changing path: canonical validation, operation-set
preview, run-backed confirmation tokens, a fixture-only token-gated executor
with recovery proofs, the two Tauri commands that expose previews and token
issuance, and Saved Plans review UI for both. See `docs/ARCHITECTURE.md`.

## Implemented

- Library path setup, scanning, indexing, folder metadata, and detail views.
- Package/script inspection and evidence extraction.
- Duplicate review using exact hashes and content fingerprints.
- Downloads/Inbox intake and review state, with visible file-changing actions blocked.
- Watch/update review for supported and manually tracked sources.
- Creator and category metadata audits.
- Organize sorting preview generation, including custom folder profile preview inputs.
- Saved draft ApplyPlan records with folder-configuration and cross-system context snapshots.
- Read-only ApplyPlan validation preview.
- Read-only Recovery history metadata display.
- Read-only dry-run preview in saved plan details.
- Read-only Confirmation Design V1 in saved plan details, including persisted custom folder configuration and cross-system context trail snapshots.
- Fixture-only backend proof work for future backup/restore logic.
- Windows desktop proof/smoke scripts.
- Validation wrappers for WSL/Windows test reliability.
- Command-surface Apply safety audit.
- Backend Command Gating V1 for externally callable legacy file-changing commands and client-forged ApplyPlan run/result/restore writes.
- Plan Hash / Provenance V1 for newly saved ApplyPlans: backend-computed SHA-256 preview identity, immutable provenance storage, and validation mismatch blocking.
- Phase 0 Home clarity baseline: first-run journey cards (`Scan Library` -> `Review Inbox` -> `Check Duplicates` -> `Review Updates` -> `Create Organization Preview`), a Home safety/status panel, consistent evidence labels, and explicit locked-action copy (`No files changed`, `Preview only`, `Apply not ready yet`, `Restore not ready yet`).
- Central canonical path service: destination and source proof with traversal, encoded-traversal, shape, cross-root, link, and no-follow freeness checks; plan-hash-bound destination evidence; `UnsafeSource` / `MissingSourceRoot` states across validation, dry-run, types, and UI labels.
- Read-only operation-set preview with immutable set hash, exposed as a Tauri command and a Saved Plans review section.
- Run-backed confirmation token issuance (CSPRNG, 15-minute expiry, single-use run ownership), exposed as a draft-gated Tauri command and a Saved Plans receipt section that never shows bearer token values.
- Fixture-only token-gated executor with backup-first verified moves, execute-lose-restore recovery proof, and a double-gated hidden real-folder proof; single-use enforced by run result ownership.
- Minimal multi-game adapter seam (Sims 4 production-only; Sims 3/2 read-only scaffolding) with platform-isolated default root discovery.

## Still blocked

- Real Organize Apply.
- Real Restore.
- User-file backup/restore execution.
- Delete, quarantine, replace, or cleanup flows on user files.
- Automatic duplicate cleanup.
- AI-only file decisions.
- Automatic update replacement.
- Any frontend-created result-log or restore-entry writes for real execution.

## Current safety contract

The main safety docs are:

- `docs/TRUST_BOUNDARIES_AND_AUTOMATION_READINESS.md`
- `docs/planning/APPLY_SAFETY_CONTRACT_V1.md`
- `docs/planning/VALIDATION_CONFLICT_PREVIEW_V1.md`
- `docs/planning/DRY_RUN_APPLY_DESIGN_V1.md`
- `docs/planning/CONFIRMATION_DESIGN_V1.md`
- `docs/COMMAND_SURFACE_APPLY_SAFETY_AUDIT_V1_REPORT.md`

Required direction before real Apply:

1. Keep legacy file-changing Tauri commands out of current user flows.
2. Require backend-owned ApplyPlan identity and immutable plan hash. ✅ V1 implemented for newly saved plans; future confirmation token work must still consume it.
3. Require backend-issued confirmation token.
4. Re-run validation immediately before execution.
5. Enforce canonical root checks at execution time.
6. Revalidate the saved folder-configuration snapshot and context trail before any confirmation token.
7. Create backup/restore material before any user-file mutation.
8. Write per-file result logs only from backend-observed operations.
9. Keep delete/quarantine/replace out of the first visible Apply release.

## Current validation lane

Run before claiming a branch is ready:

```bash
npx tsc --noEmit
npm run test:unit
npm run build
npm run test:rust
```

For focused desktop proof:

```bash
npm run desktop:proof:fixtures -- --SkipBuild
```

For broader desktop regression proof:

```bash
npm run desktop:smoke:fixtures
```

## Recommended next sprint

Canonical Destination Validation V1 is implemented and wired into validation
preview on the feature branch, including source proof and link/shape policy.

As of 2026-11-06, the **narrow move-only Apply V1 exposure design** is complete
and reviewed in `docs/planning/APPLY_V1_EXPOSURE_DESIGN.md`, and its approved
backend surface exists as a fixture-only prototype: backend move eligibility
bound into the operation-set hash, migrations `0008`/`0009` adding the
run/result/restore lifecycle without disturbing legacy rows, and a private
executor that performs sequential copy-backup-first verified moves, records
observed per-file outcomes, stops at the first failure, refuses replay and stale
operation sets, and restores only same-run entries without overwriting an
existing target. Registered verification passed on that implementation revision
(`cargo check`, `test:unit`, `cargo test`), and nothing is exposed: no Tauri
command, UI, or real Mods/Tray path was enabled.

Known limitations before a UI consumes this data: executor result rows leave
`apply_plan_item_id` and the execution path columns empty, and the backup and
move phases share one `applied` status, so those rows are not yet attributable
to a file or a phase in code.

The next step is a product decision, not more fixture work: production executor
wiring (canonical path checks at execution time, run-scoped locking, and command
surface exposure) or a read-only UI for per-file results. Both cross the boundary
this prototype deliberately held and need review first.

## Recent backend safety gate

Backend Command Gating V1 is now implemented at the Tauri command boundary. Current safe review commands remain callable, but externally callable legacy file-changing commands and client-forged ApplyPlan run/result/restore writes fail closed before doing work. This gate does not enable Apply or Restore; it only makes the previous UI-only boundary harder to bypass.

## Recent backend provenance gate

Plan Hash / Provenance V1 is now implemented for newly saved ApplyPlans. The backend computes a SHA-256 hash over a canonical preview identity that includes source scope, preview-time folder configuration, context trail, saved item/source/destination data, item signals/blockers, source file snapshots, and active rule/seed/settings version evidence. Provenance distinguishes `backend_generated_sorting_preview` from `client_supplied_preview`; future confirmation must accept only backend-generated provenance. Full provenance stays server-side; normal frontend responses expose only hash metadata. The hash/provenance columns are immutable once set. Validation blocks future confirmation if the stored hash/provenance is missing or no longer matches the persisted preview snapshot. This does not enable Apply, Restore, backup execution, confirmation tokens, result logs, restore logs, folder creation, or file mutation.

## Recent desktop automation finding (2026-10-10; app-side CSS fix landed and verified)

The ambient `ThemeBackdrop` runs five infinite JS-driven motion animations that rewrite inline `style` attributes every animation frame - about 600 DOM mutations per second, forever, on every screen. A MutationObserver probe measured 915 records in 1.5 seconds, all on the backdrop layers, while every functional UI element stayed present and healthy. This does two things:

1. msedgedriver XPath lookups and per-element visibility polls stall until their 30-second timeouts against that perpetual DOM churn, which made the base desktop smoke fail at a different random step on nearly every run. CSS-selector and `executeScript` queries stay immune. Reproduction: run `npm run desktop:smoke:fixtures` before the 2026-10-10 harness fix and watch the moving `Wait timed out after 30xxx ms` failures.
2. The app pays a constant main-thread requestAnimationFrame and style-recalc cost on every screen, even when idle.

`scripts/desktop/desktop-smoke.mjs` now resolves its hot-path element lookups (findVisibleButton, findVisibleQueueRow, clickDownloadsLane, clickUpdatesMode, tryClickVisibleButtonIfEnabled, and the special/blocked queue fallbacks) with in-page script queries, and treats `element not interactable` clicks as a signal to use the script-click fallback. The base smoke passed twice consecutively against the release build after this change.

App-side fix landed and verified 2026-10-10: the five backdrop animations moved from JS-driven motion to CSS `@keyframes` on `transform`/`opacity` only (`ThemeBackdrop.tsx` now renders plain `div`s with theme-derived CSS custom properties from `motion.ts`; `globals.css` holds the five `theme-backdrop-*-motion` keyframes plus a `prefers-reduced-motion` block that sets `animation: none` on all five layers). The theme-contrast smoke against the fresh release build measured zero inline-style mutations on both Build/Buy and Sunroom with the per-theme durations preserved (Build/Buy `[16, 20, 18, 9, 12.96]`s; Sunroom `[22, 26, 24, 10, 17.28]`s), all contrast and narrow-layout checks passing; the base smoke also passed on the same binary. Harness workaround status: the in-page-query lookups in `desktop-smoke.mjs` stay in place and are harmless now that the DOM churn is gone; whether to revert them to plain WebDriver locators is optional follow-up, not required.

Follow-up verification environment issue (2026-10-12; updated 2026-10-19): the supported hoisted pnpm layout makes root `selenium-webdriver@4.43.0` resolve, `pnpm run build` passes, and lockfile resolutions remain unchanged. Windows-path diagnosis traced the original WinError 448 to Rustup's `cargo.exe` shim: `C:\Users\likwi\.cargo\bin\cargo.exe` is a symbolic-link reparse point (`0xa000000c`) targeting `rustup.exe`. The actual toolchain `cargo.exe` is a regular file, and `rustup.exe run stable cargo check --locked --offline` passes.

The fixture-backed ThemeContrast smoke passes against the existing release binary using a temporary process-local PATH preferring the real toolchain and `run-tauri-smoke.ps1 -ThemeContrast -SkipBuild`: Build/Buy and Sunroom report `styleMutations: 0`, preserve their expected animation durations, and pass contrast and narrow-layout checks. The default smoke invocation spent its bounded run rebuilding Wix/NSIS bundles and timed out during packaging; the `-SkipBuild` run completed successfully. An earlier forced pnpm relink and safe file read also hit WinError 448 at the generated `.pnpm/node_modules/lz-string` path.

A reversible current-user PATH entry was added so `C:\Users\likwi\.rustup\toolchains\stable-x86_64-pc-windows-msvc\bin` precedes `C:\Users\likwi\.cargo\bin`; Machine PATH and other User PATH entries were preserved. The registered `verify` workflow subsequently passed in job `job_112846b18d0f4591a5f104abdd355db4` with `cargo check`, `test:unit`, and `cargo test` all passing and a stable exact-state fingerprint. No Rustup shim, Machine PATH, ACL, or Windows trust setting was modified.
