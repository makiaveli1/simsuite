# Narrow Move-Only Apply V1 — Exposure Design (PROPOSAL, needs explicit review)

Date: 2026-10-08

Status: **Design proposal only.** This document implements nothing: no
migration, no command, no UI, no file movement. It exists so the first
file-changing workflow can be reviewed end to end before any code is written.
Any implementation must arrive as small reviewed slices with tests, following
the same checkpoint discipline as the preview-to-token pipeline on
`feature/apply-safety-pipeline-v1`.

## 1. Purpose

Define the smallest Apply workflow that is genuinely useful while satisfying
every clause of `docs/planning/APPLY_SAFETY_CONTRACT_V1.md`: move a user's
reviewed, validated, token-bound organization plan — nothing else — with a
backup taken before every move, per-file observed result logs, and one-run
scoped Restore offered the moment anything succeeds or fails.

## 2. Non-goals (explicitly out of V1)

- Delete, quarantine, replace, cleanup, or automatic duplicate removal.
- Auto-update, update replacement, or provider downloads during Apply.
- AI file decisions of any kind.
- Cross-root moves (Mods to Tray or back), multi-root plans, or Sims 3/2 targets.
- Whole-library automation: exactly one saved plan per run, user-confirmed.
- Unattended or scheduled execution.

## 3. User journey

1. User opens Organize → Saved Plans → a backend-generated draft with fresh
   validation, dry-run, operation preview, and an unused live token.
2. A new **Review & confirm** step shows the exact operation list
   (source → destination per file), the backup location, the restore promise,
   and the token expiry countdown. The user scrolls the full list, checks an
   explicit "I understand these files will be moved" box, and presses
   **Confirm and move**. No typing ritual: the action is reversible via
   Restore, so deliberation comes from review, not theater.
3. Progress view shows per-file backup → move → verify states as they are
   observed by the backend, never optimistically.
4. Receipt view shows per-file results plus a **Restore this run** button
   while any moved file exists. Restore copies backups back, verifies bytes,
   and records restore entries scoped to the same run.
5. Any failure stops the batch at that file. Completed moves keep backups and
   metadata; the receipt offers Restore immediately. Nothing is retried
   automatically.

## 4. Backend shape (proposed, not implemented)

- `execute_apply_plan` command, gated `FutureExecutorOnly` until this design
  is approved, then re-gated to a dedicated executor capability. It accepts
  only `(plan_id, run_id, confirmation_token)` — never path arrays from the
  client. It re-runs, in order: run ownership and single-use check, token
  liveness and binding check, fresh operation-preview recompute with set-hash
  equality, canonical revalidation of every source and destination, backup
  directory creation outside library roots, then backup-first moves with
  hash verification, stopping at the first failure.
- `restore_run` command with the same gating: accepts only `(run_id)`,
  restores exclusively from that run's recorded backup references, verifies
  bytes, and records restore entries. Refuses when the run has no backups,
  when targets changed underneath, or when anything falls outside the run.
- Run status transitions need a small additive migration (draft_log →
  confirmed → applying → applied / apply_failed → restoring → restored /
  restore_failed). Statuses are backend-observed only; the frontend never
  writes them. This mirrors the already-deferred part of PR29's status
  work and must be reviewed with the migration, not after it.
- Result and restore rows keep their current non-execution vocabulary until
  this design lands; execution statuses arrive only with the executor and
  its proof suite.

## 5. Pre-flight rules at execution time

- Sims 4 only (`game_adapter::production_ready`), one root only, move-only.
- Every source still present with a matching hash; every destination still
  free (no-follow freeness, so dangling links count as occupied).
- Token live, unused, bound to this plan hash and this operation-set hash.
- Backup root created under app data (never inside a scanned library root)
  before the first move; per-file backup verified before its move.
- Bundle-integrity warning when a plan moves only part of a detected bundle
  (Tray sets especially): warn loudly, require a second explicit checkbox,
  never split silently.

## 6. Frontend shape (proposed, not implemented)

- Saved Plans gains the confirm step, progress view, receipt view, and
  Restore button. All existing preview sections stay exactly as they are.
- Copy rules: exact file lists, backup location, restore promise, token
  expiry shown; bearer token values never shown; banned language list from
  the existing copy-audit tests extended with execution claims
  (`moved successfully` only ever appears per backend-observed file, never
  as a batch promise).
- New tests mirror the existing copy-audit style: sections render, API calls
  carry IDs only, no destructive buttons enabled, no overclaims.

## 7. Verification required before any beta

- Unit: token consumption (use twice refuses), stale preview refuses,
  backup failure stops batch, restore round-trips bytes, run scoping on
  every row.
- Fixture: full execute-lose-restore chains (already exist; extend with the
  run-status transitions once the migration lands).
- Hidden real-folder proof extended to the confirm path with the same double
  gate (`SIMSUITE_REAL_FOLDER_PROOF=1` plus `#[ignore]`).
- Desktop proof on scripted fixtures through the real Tauri commands
  (proof scripts exist; add the confirm-and-restore path).
- Copy audit: no success language without backend-observed per-file proof.
- `cargo clippy` and the full lane green; command-gate tests extended for
  the two new commands.

## 8. Open questions for the product owner

1. Bundle splitting: warn-and-continue with a second checkbox, or refuse
   partial-bundle plans outright in V1?
2. Batch size cap for the first beta (proposal: refuse plans over 200
   operations with a "split your plan" message)?
3. Should issuing a token require re-running validation inside the confirm
   step (freshness at click time), or is the displayed preview's timestamp
   plus execution-time revalidation sufficient?
4. PR29's real-move executor spike: adapt it under this design's gates, or
   continue growing the fixture executor toward real folders?
