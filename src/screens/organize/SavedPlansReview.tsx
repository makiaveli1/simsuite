import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArchiveX,
  CheckCircle2,
  FileCheck2,
  FolderOpen,
  Info,
  ListChecks,
  LoaderCircle,
  ShieldCheck,
} from "lucide-react";
import { api } from "../../lib/api";
import type {
  ApplyPlanListItem,
  ApplyPlanConfirmationTokenReceipt,
  ApplyPlanConflictStatus,
  ApplyPlanDryRunActionPreview,
  ApplyPlanDryRunItem,
  ApplyPlanDryRunItemStatus,
  ApplyPlanDryRunPreview,
  ApplyPlanDryRunPreviewStatus,
  ApplyPlanOperationPreview,
  ApplyPlanOperationPreviewStatus,
  ApplyPlanRestoreEntryStatus,
  ApplyPlanResultLogStatus,
  ApplyPlanRunLogStatus,
  ApplyPlanValidationItem,
  ApplyPlanValidationPreview,
  ApplyPlanValidationPreviewStatus,
  ApplyPlanValidationStatus,
  PersistedApplyPlan,
  PersistedApplyPlanBlocker,
  PersistedApplyPlanItem,
  PersistedApplyPlanRestoreEntry,
  PersistedApplyPlanResult,
  PersistedApplyPlanRun,
  PersistedApplyPlanSignal,
  PersistedApplyPlanStatus,
} from "../../lib/types";

interface SavedPlansReviewProps {
  refreshVersion: number;
  selectedPlanId: number | null;
  statusMessage: string | null;
  onCreatePlan: () => void;
}

const ITEM_STATUS_LABELS: Record<string, string> = {
  preview_only: "Preview only",
  blocked: "Blocked",
  review_only: "Review-only",
  draft_candidate: "Draft candidate",
};

const PLAN_STATUS_LABELS: Record<PersistedApplyPlanStatus, string> = {
  draft: "Draft preview plan",
  preview_only_source: "Preview-only source",
  blocked: "Blocked",
  cancelled: "Cancelled",
};

const VALIDATION_STATUS_LABELS: Record<ApplyPlanValidationStatus, string> = {
  not_validated: "Needs validation",
  valid_preview_only: "No current blocker found",
  blocked: "Blocked",
  stale_source: "Stale source",
  missing_source: "Missing source",
  missing_source_root: "Missing source root",
  unsafe_source: "Unsafe source",
  missing_destination_root: "Missing destination root",
  unsafe_destination: "Unsafe destination",
  destination_exists: "Destination exists",
  unsupported_cross_root: "Unsupported root move",
  review_only_blocked: "Review-only",
  duplicate_review_blocked: "Duplicate review",
  backup_required: "Backup required",
  error: "Could not validate",
};

const CONFLICT_STATUS_LABELS: Record<ApplyPlanConflictStatus, string> = {
  not_checked: "Not checked",
  none: "No conflict found",
  destination_exists: "Destination exists",
  same_name_conflict: "Same name conflict",
  case_conflict: "Case conflict",
  folder_missing: "Folder missing",
  permission_unknown: "Permission unknown",
  source_missing: "Source missing",
  path_too_long: "Path too long",
  cross_root_blocked: "Cross-root blocked",
  unsupported: "Unsupported",
};

const PLAN_VALIDATION_LABELS: Record<ApplyPlanValidationPreviewStatus, string> = {
  not_validated: "Needs validation",
  valid_preview_only: "No current blocker found, but still preview-only",
  blocked: "Blocked",
};

const DRY_RUN_PREVIEW_STATUS_LABELS: Record<ApplyPlanDryRunPreviewStatus, string> = {
  not_run: "Not run",
  blocked: "Blocked",
  preview_only: "Preview only",
  error: "Could not preview",
};

const OPERATION_PREVIEW_STATUS_LABELS: Record<ApplyPlanOperationPreviewStatus, string> = {
  blocked: "Blocked",
  preview_only: "Preview only",
  error: "Could not preview",
};

const DRY_RUN_ITEM_STATUS_LABELS: Record<ApplyPlanDryRunItemStatus, string> = {
  blocked: "Blocked",
  would_skip: "Would be skipped",
  would_require_review: "Manual review needed",
  would_require_backup: "Backup required",
  would_require_confirmation: "Future confirmation blocked",
  would_require_destination_review: "Needs destination review",
  candidate_after_future_safety_gates: "Candidate after future safety gates",
  error: "Could not preview",
};

const DRY_RUN_ACTION_LABELS: Record<ApplyPlanDryRunActionPreview, string> = {
  would_move_later: "Would be considered only after future safety gates",
  would_skip: "Would be skipped",
  no_action: "No action",
};

const DRY_RUN_ITEM_GROUPS: Array<{
  status: ApplyPlanDryRunItemStatus;
  label: string;
}> = [
  { status: "would_skip", label: "Would be skipped" },
  { status: "blocked", label: "Blocked" },
  { status: "would_require_review", label: "Needs review" },
  { status: "would_require_destination_review", label: "Needs destination review" },
  { status: "would_require_backup", label: "Backup required" },
  { status: "would_require_confirmation", label: "Future confirmation blocked" },
  {
    status: "candidate_after_future_safety_gates",
    label: "Candidate after future safety gates",
  },
  { status: "error", label: "Errors / could not preview" },
];

const RUN_LOG_STATUS_LABELS: Record<ApplyPlanRunLogStatus, string> = {
  draft_log: "Draft log",
  blocked: "Blocked",
  cancelled: "Cancelled",
};

const RESULT_LOG_STATUS_LABELS: Record<ApplyPlanResultLogStatus, string> = {
  pending_log: "Pending log",
  skipped: "Skipped",
  blocked: "Blocked",
  failed_before_change: "Failed before change",
};

const RESTORE_ENTRY_STATUS_LABELS: Record<ApplyPlanRestoreEntryStatus, string> = {
  not_available: "Not available",
  design_only: "Design-only",
  not_restored: "Not restored",
};

function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function formatCount(value: number, singular: string, plural = `${singular}s`) {
  return `${new Intl.NumberFormat("en-US").format(value)} ${
    value === 1 ? singular : plural
  }`;
}

function formatPlanStatus(status: PersistedApplyPlanStatus): string {
  return PLAN_STATUS_LABELS[status] ?? "Draft preview plan";
}

function formatItemStatus(status: string): string {
  return ITEM_STATUS_LABELS[status] ?? status.replace(/_/g, " ");
}

function formatScope(scope: Record<string, unknown> | null): string {
  if (!scope) return "Source scope unavailable";

  if (scope.kind === "selected_files") {
    const fileIds = Array.isArray(scope.fileIds) ? scope.fileIds : [];
    return `${formatCount(fileIds.length, "selected Library file")}`;
  }

  if (scope.kind === "library_folder") {
    const sourceLocation =
      typeof scope.sourceLocation === "string" ? scope.sourceLocation : "Library";
    const folderPath =
      typeof scope.folderPath === "string" && scope.folderPath.trim()
        ? scope.folderPath
        : "root";
    const recursive = scope.recursive === false ? "top level only" : "including nested folders";
    const limit =
      typeof scope.limit === "number" ? `, preview limit ${scope.limit}` : "";
    return `${sourceLocation} ${folderPath} (${recursive}${limit})`;
  }

  return "Saved preview source";
}

function formatFolderConfigSummary(plan: PersistedApplyPlan): string {
  const config = plan.folderConfig;
  if (!config || config.mode === "default") {
    return "SimSuite default preview buckets";
  }

  const customBucketCount = Object.values(config.bucketFolders ?? {}).filter(Boolean).length;
  const creatorMode =
    config.creatorFolderMode === "when_available" ? "creator folders on" : "creator folders off";
  const categoryMode =
    config.categoryFolderMode === "bucket_and_category"
      ? "category folders on"
      : "bucket folders only";
  return `${config.label || "Custom folder profile"}: ${formatCount(
    customBucketCount,
    "custom bucket",
  )}, ${creatorMode}, ${categoryMode}`;
}

function contextTrailForPlan(plan: PersistedApplyPlan) {
  if (plan.contextTrail.length > 0) {
    return plan.contextTrail.map((signal) => signal.label);
  }

  return [
    "Library provides indexed paths, roots, hashes, and folder facts.",
    "Inbox provides origin and intake context, not execution permission.",
    "Updates provide source caveats, never automatic replacement proof.",
    "Duplicates can route review, but cannot authorize cleanup here.",
    "Creator and Category Audit confidence can shape preview buckets.",
    "Organize owns the saved draft; validation and dry-run classify it.",
    "Recovery remains read-only until a backend executor creates logs.",
  ];
}

function shortenPath(path: string | null): string {
  if (!path) return "Path unavailable";
  if (path.length <= 76) return path;

  const parts = path.split(/[\\/]+/).filter(Boolean);
  if (parts.length <= 3) return path;
  return `...\\${parts.slice(-3).join("\\")}`;
}

function shortenHash(hash: string | null): string {
  if (!hash) return "Plan hash unavailable";
  if (hash.length <= 20) return hash;
  return `${hash.slice(0, 12)}…${hash.slice(-8)}`;
}

function groupSavedItems(items: PersistedApplyPlanItem[]) {
  const grouped = new Map<string, PersistedApplyPlanItem[]>();
  for (const item of items) {
    const key = item.bucket || item.itemStatus;
    grouped.set(key, [...(grouped.get(key) ?? []), item]);
  }
  return [...grouped.entries()].map(([key, groupItems]) => ({
    key,
    label: key.replace(/_/g, " "),
    items: groupItems,
  }));
}

function signalLabel(signal: PersistedApplyPlanSignal): string {
  return signal.signalLabel || signal.signalValue || signal.signalKind;
}

function blockerLabel(blocker: PersistedApplyPlanBlocker): string {
  return blocker.message || blocker.reasonCode || blocker.blockerKind;
}

function formatValidationStatus(status: ApplyPlanValidationStatus): string {
  return VALIDATION_STATUS_LABELS[status] ?? status.replace(/_/g, " ");
}

function formatConflictStatus(status: ApplyPlanConflictStatus): string {
  return CONFLICT_STATUS_LABELS[status] ?? status.replace(/_/g, " ");
}

function formatPlanValidationStatus(status: ApplyPlanValidationPreviewStatus): string {
  return PLAN_VALIDATION_LABELS[status] ?? status.replace(/_/g, " ");
}

function formatDryRunPreviewStatus(status: ApplyPlanDryRunPreviewStatus): string {
  return DRY_RUN_PREVIEW_STATUS_LABELS[status] ?? status.replace(/_/g, " ");
}

function formatOperationPreviewStatus(status: ApplyPlanOperationPreviewStatus): string {
  return OPERATION_PREVIEW_STATUS_LABELS[status] ?? status.replace(/_/g, " ");
}

function formatDryRunItemStatus(status: ApplyPlanDryRunItemStatus): string {
  return DRY_RUN_ITEM_STATUS_LABELS[status] ?? status.replace(/_/g, " ");
}

function formatDryRunActionPreview(action: ApplyPlanDryRunActionPreview): string {
  return DRY_RUN_ACTION_LABELS[action] ?? action.replace(/_/g, " ");
}

function formatRunLogStatus(status: ApplyPlanRunLogStatus): string {
  return RUN_LOG_STATUS_LABELS[status] ?? status.replace(/_/g, " ");
}

function formatResultLogStatus(status: ApplyPlanResultLogStatus): string {
  return RESULT_LOG_STATUS_LABELS[status] ?? status.replace(/_/g, " ");
}

function formatRestoreEntryStatus(status: ApplyPlanRestoreEntryStatus): string {
  return RESTORE_ENTRY_STATUS_LABELS[status] ?? status.replace(/_/g, " ");
}

function formatOperationKind(operationKind: string): string {
  return operationKind.replace(/_/g, " ");
}

function SavedPlanSummaryRow({
  plan,
  selected,
  onReview,
}: {
  plan: ApplyPlanListItem;
  selected: boolean;
  onReview: () => void;
}) {
  return (
    <article className="pending-batch-row saved-plan-summary-row">
      <div className="pending-batch-main">
        <div className="pending-batch-heading">
          <FileCheck2 size={16} />
          <div>
            <h3>{plan.title || `Draft preview plan ${plan.id}`}</h3>
            <p>{plan.summary}</p>
          </div>
        </div>
        <span className="staging-card-badge staging-card-badge--pending">
          Preview only
        </span>
      </div>

      <div className="pending-batch-metrics" aria-label={`${plan.title} summary`}>
        <span>
          <strong>{formatPlanStatus(plan.status)}</strong>
          <small>Status</small>
        </span>
        <span>
          <strong>{plan.totalItems}</strong>
          <small>Items</small>
        </span>
        <span>
          <strong>{plan.blockedItems}</strong>
          <small>Blocked</small>
        </span>
      </div>

      <div className="pending-batch-next">
        <strong>No files changed</strong>
        <span>
          Updated {formatDateTime(plan.updatedAt)}. This is a saved draft
          preview record, not a file-changing plan.
        </span>
      </div>

      <div className="pending-plans-actions">
        <button
          type="button"
          className={selected ? "primary-action" : "secondary-action"}
          onClick={onReview}
        >
          <ListChecks size={16} />
          {selected ? "Reviewing details" : "Review details"}
        </button>
      </div>
    </article>
  );
}

function SavedPlanItemCard({
  item,
  index,
}: {
  item: PersistedApplyPlanItem;
  index: number;
}) {
  const hasSignals = item.signals.length > 0;
  const hasBlockers = item.blockers.length > 0;

  return (
    <article className="organize-plan-item" aria-label={`Saved plan item ${index + 1}`}>
      <div className="organize-plan-item-header">
        <div className="organize-plan-item-title">
          <span>{item.fileName}</span>
          <small>{item.currentRoot || "Unknown"} source</small>
        </div>
        <div className="organize-plan-status-row" aria-label="Saved plan item labels">
          <span className="organize-plan-status-chip">
            {formatItemStatus(item.itemStatus)}
          </span>
          <span className="organize-plan-status-chip">{item.evidenceLevel}</span>
          {item.confidenceLabel ? (
            <span className="organize-plan-status-chip">{item.confidenceLabel}</span>
          ) : null}
        </div>
      </div>

      <div className="organize-plan-path-grid">
        <div className="organize-plan-path-card">
          <span>Current path</span>
          <code title={item.currentPath ?? undefined}>{shortenPath(item.currentPath)}</code>
        </div>
        <div className="organize-plan-path-card">
          <span>Suggested destination</span>
          <code title={item.destinationPath ?? undefined}>
            {shortenPath(item.destinationPath)}
          </code>
        </div>
      </div>

      {hasSignals ? (
        <div className="organize-plan-detail-block">
          <h4>Source signals</h4>
          <div className="organize-plan-tags">
            {item.signals.map((signal) => (
              <span key={signal.id} className="organize-plan-tag">
                {signalLabel(signal)}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      {hasBlockers ? (
        <div className="organize-plan-detail-block">
          <h4>Blockers</h4>
          <div className="organize-plan-tags">
            {item.blockers.map((blocker) => (
              <span
                key={blocker.id}
                className="organize-plan-tag organize-plan-tag--blocked"
              >
                {blockerLabel(blocker)}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      <details>
        <summary>Technical details</summary>
        <div className="pending-batch-technical">
          <div>
            <strong>Current path</strong>
            <code>{item.currentPath ?? "Path unavailable"}</code>
          </div>
          <div>
            <strong>Destination preview</strong>
            <code>{item.destinationPath ?? "No destination preview"}</code>
          </div>
          <div>
            <strong>Source item</strong>
            <code>{item.sourceItemId ?? "No source item id"}</code>
          </div>
        </div>
      </details>
    </article>
  );
}

function ValidationSummaryGrid({
  preview,
}: {
  preview: ApplyPlanValidationPreview;
}) {
  const summary = preview.summary;
  const counts = [
    ["Total items", summary.totalItems],
    ["Blocked", summary.blockedItems],
    ["Needs review", summary.reviewOnlyItems],
    ["Conflicts", summary.conflictItems],
    ["Stale paths", summary.staleItems],
    ["Missing files", summary.missingSourceItems],
    ["Destination conflicts", summary.destinationConflictItems],
    ["Backup required", summary.backupBlockedItems],
  ] as const;

  return (
    <div className="validation-preview-grid" aria-label="Validation summary counts">
      {counts.map(([label, value]) => (
        <span key={label}>
          <strong>{value}</strong>
          <small>{label}</small>
        </span>
      ))}
    </div>
  );
}

function ValidationItemCard({
  item,
}: {
  item: ApplyPlanValidationItem;
}) {
  return (
    <article className="validation-preview-item" aria-label={`${item.fileName} validation result`}>
      <div className="validation-preview-item-header">
        <div className="organize-plan-item-title">
          <span>{item.fileName}</span>
          <small>Future confirmation blocked</small>
        </div>
        <div className="organize-plan-status-row" aria-label="Validation result labels">
          <span className="organize-plan-status-chip">
            {formatValidationStatus(item.validationStatus)}
          </span>
          <span className="organize-plan-status-chip">
            {formatConflictStatus(item.conflictStatus)}
          </span>
          {item.reviewOnly ? (
            <span className="organize-plan-tag organize-plan-tag--blocked">
              Manual review needed
            </span>
          ) : null}
          {item.blocked ? (
            <span className="organize-plan-tag organize-plan-tag--blocked">
              Blocked
            </span>
          ) : null}
        </div>
      </div>

      {item.requiredNextSteps.length > 0 ? (
        <p className="validation-preview-note validation-item-next-step">
          <strong>Next step</strong>
          <span>{item.requiredNextSteps[0]}</span>
        </p>
      ) : null}

      <div className="validation-preview-reasons">
        <div>
          <h5>Reasons</h5>
          {item.reasons.length > 0 ? (
            <ul>
              {item.reasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          ) : (
            <p>No item-level validation reason was returned.</p>
          )}
        </div>
        <div>
          <h5>Required next steps</h5>
          {item.requiredNextSteps.length > 0 ? (
            <ul>
              {item.requiredNextSteps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ul>
          ) : (
            <p>Future confirmation remains blocked.</p>
          )}
        </div>
      </div>
    </article>
  );
}

// UX plan U2: statuses that mark a source problem in the readiness summary.
const SOURCE_PROBLEM_STATUSES: ReadonlySet<ApplyPlanValidationStatus> = new Set([
  "stale_source",
  "missing_source",
  "missing_source_root",
  "unsafe_source",
]);

// UX plan U2: statuses that mark a destination problem in the readiness summary.
const DESTINATION_PROBLEM_STATUSES: ReadonlySet<ApplyPlanValidationStatus> =
  new Set([
    "missing_destination_root",
    "unsafe_destination",
    "destination_exists",
    "unsupported_cross_root",
  ]);

function ReadinessCheckSection({
  plan,
  validationPreview,
  validationLoading,
  validationError,
  dryRunPreview,
  dryRunLoading,
  dryRunError,
  operationPreview,
  operationLoading,
  operationError,
  tokenReceipt,
  onRunFullCheck,
}: {
  plan: PersistedApplyPlan;
  validationPreview: ApplyPlanValidationPreview | null;
  validationLoading: boolean;
  validationError: string | null;
  dryRunPreview: ApplyPlanDryRunPreview | null;
  dryRunLoading: boolean;
  dryRunError: string | null;
  operationPreview: ApplyPlanOperationPreview | null;
  operationLoading: boolean;
  operationError: string | null;
  tokenReceipt: ApplyPlanConfirmationTokenReceipt | null;
  onRunFullCheck: (planId: number) => void;
}) {
  const [showTechnicalProof, setShowTechnicalProof] = useState(false);
  const anyLoading = validationLoading || dryRunLoading || operationLoading;
  const anyError = Boolean(validationError || dryRunError || operationError);

  const totalItems = validationPreview?.items.length ?? 0;
  const sourceProblems =
    validationPreview?.items.filter((item) =>
      SOURCE_PROBLEM_STATUSES.has(item.validationStatus),
    ).length ?? 0;
  const destinationProblems =
    validationPreview?.items.filter((item) =>
      DESTINATION_PROBLEM_STATUSES.has(item.validationStatus),
    ).length ?? 0;
  const reviewCount = validationPreview
    ? validationPreview.summary.blockedItems +
      validationPreview.summary.reviewOnlyItems
    : 0;
  const backupCount =
    dryRunPreview?.summary.backupRequiredItems ??
    operationPreview?.summary.backupRequiredItems ??
    0;
  const backupsChecked = Boolean(dryRunPreview || operationPreview);

  const checkedAt =
    validationPreview?.checkedAt ??
    dryRunPreview?.checkedAt ??
    operationPreview?.checkedAt ??
    null;

  let verdict: string;
  if (!validationPreview) {
    verdict = "Run the full check to see where this plan stands.";
  } else if (validationPreview.status === "valid_preview_only") {
    verdict = "Ready to preview - not ready to move files yet.";
  } else {
    const attention =
      validationPreview.summary.blockedItems +
      validationPreview.summary.reviewOnlyItems +
      validationPreview.summary.conflictItems;
    verdict =
      attention > 0
        ? `Needs your decision - ${attention} item${
            attention === 1 ? "" : "s"
          } need${attention === 1 ? "s" : ""} attention.`
        : "Needs your decision - see the areas above.";
  }

  return (
    <section className="validation-preview-panel" aria-label="Readiness check">
      <div className="validation-preview-header">
        <div>
          <div className="eyebrow">Readiness check</div>
          <h4>Is this plan ready?</h4>
          <p>
            One check summarizes sources, destinations, backups, review work,
            and plan identity. The detail panels below keep every proof.
          </p>
        </div>
        <button
          type="button"
          className="secondary-action"
          disabled={anyLoading}
          onClick={() => onRunFullCheck(plan.id)}
        >
          {anyLoading ? (
            <>
              <LoaderCircle size={16} className="spin" />
              Checking
            </>
          ) : (
            <>
              <ListChecks size={16} />
              Run full check
            </>
          )}
        </button>
      </div>

      <div className="validation-preview-safety-strip">
        <ShieldCheck size={16} />
        <strong>No files changed</strong>
        <span>
          The readiness check is read-only. It never authorizes file
          changes, and future confirmation stays blocked.
        </span>
      </div>

      <div className="readiness-check-rows" aria-label="Readiness areas">
        <div className="readiness-check-row">
          <span className="readiness-check-row-label">Sources</span>
          <span className="readiness-check-row-fact">
            {!validationPreview
              ? "Not checked yet - run the full check."
              : sourceProblems > 0
                ? `${sourceProblems} of ${totalItems} sources need attention - see validation results below.`
                : totalItems > 0
                  ? `${totalItems} of ${totalItems} sources still present and unchanged.`
                  : "This plan has no items."}
          </span>
        </div>
        <div className="readiness-check-row">
          <span className="readiness-check-row-label">Destinations</span>
          <span className="readiness-check-row-fact">
            {!validationPreview
              ? "Not checked yet - run the full check."
              : destinationProblems > 0
                ? `${destinationProblems} of ${totalItems} destinations need attention - see validation results below.`
                : totalItems > 0
                  ? `${totalItems} of ${totalItems} destinations free and inside your folders.`
                  : "This plan has no items."}
          </span>
        </div>
        <div className="readiness-check-row">
          <span className="readiness-check-row-label">Backups</span>
          <span className="readiness-check-row-fact">
            {!backupsChecked
              ? "Not checked yet - run the full check."
              : backupCount > 0
                ? `${backupCount} file${
                    backupCount === 1 ? "" : "s"
                  } need${backupCount === 1 ? "s" : ""} backup proof first - backups are not supported yet.`
                : "No backup blockers in the latest rehearsal."}
          </span>
        </div>
        <div className="readiness-check-row">
          <span className="readiness-check-row-label">Review</span>
          <span className="readiness-check-row-fact">
            {!validationPreview
              ? "Not checked yet - run the full check."
              : reviewCount > 0
                ? `${reviewCount} file${
                    reviewCount === 1 ? "" : "s"
                  } need${reviewCount === 1 ? "s" : ""} your decision - see the details below.`
                : "No review blockers found in validation."}
          </span>
        </div>
        <div className="readiness-check-row">
          <span className="readiness-check-row-label">Integrity</span>
          <span className="readiness-check-row-fact">
            {plan.planHash
              ? `Plan hash recorded${
                  plan.planHashAlgorithm && plan.planHashVersion
                    ? ` (${plan.planHashAlgorithm}, ${plan.planHashVersion})`
                    : ""
                }${operationPreview ? ". Operation-set hash recorded." : ""}`
              : "Legacy draft - no plan hash. Save from a backend preview to get one."}
          </span>
        </div>
      </div>

      <div className="validation-preview-status-row">
        <p className="readiness-verdict" aria-live="polite">
          {verdict}
        </p>
        {checkedAt ? (
          <span className="organize-plan-status-chip">
            Checked {formatDateTime(checkedAt)}
          </span>
        ) : null}
      </div>

      {anyError ? (
        <div className="staging-result staging-result--warn" role="status">
          <AlertCircle size={16} />
          <span>
            Some checks could not run - see the detail panels below. No files
            changed.
          </span>
        </div>
      ) : null}

      <button
        type="button"
        className="secondary-action"
        onClick={() => setShowTechnicalProof((open) => !open)}
      >
        <ShieldCheck size={16} />
        {showTechnicalProof ? "Hide technical proof" : "Show technical proof"}
      </button>

      {showTechnicalProof ? (
        <div className="readiness-technical-proof" aria-label="Technical proof">
          <span>
            Plan hash: {shortenHash(plan.planHash)}
            {plan.planHashAlgorithm ? ` (${plan.planHashAlgorithm}` : ""}
            {plan.planHashVersion ? `, ${plan.planHashVersion})` : ""}
          </span>
          {operationPreview ? (
            <span>
              Operation-set hash: {shortenHash(operationPreview.operationSetHash)}{" "}
              ({operationPreview.operationSetHashAlgorithm},{" "}
              {operationPreview.operationSetHashVersion})
            </span>
          ) : null}
          {tokenReceipt ? (
            <span>
              Token run record #{tokenReceipt.tokenId}, state{" "}
              {tokenReceipt.singleUseState}
              {tokenReceipt.expiresAt
                ? `, expires ${formatDateTime(tokenReceipt.expiresAt)}`
                : ""}
              .
            </span>
          ) : null}
          <span>Bearer token values are never shown.</span>
        </div>
      ) : null}
    </section>
  );
}

function ValidationPreviewSection({
  planId,
  preview,
  loading,
  error,
  onCheck,
}: {
  planId: number;
  preview: ApplyPlanValidationPreview | null;
  loading: boolean;
  error: string | null;
  onCheck: (planId: number) => void;
}) {
  return (
    <section className="validation-preview-panel" aria-label="Validation preview">
      <div className="validation-preview-header">
        <div>
          <div className="eyebrow">Validation preview</div>
          <h4>Check saved plan</h4>
          <p>
            Check whether this saved draft has missing files, stale paths,
            conflicts, or review-only blockers. No files changed.
          </p>
        </div>
        <button
          type="button"
          className="secondary-action"
          disabled={loading}
          onClick={() => onCheck(planId)}
        >
          {loading ? (
            <>
              <LoaderCircle size={16} className="spin" />
              Checking saved plan
            </>
          ) : (
            <>
              <ListChecks size={16} />
              Check saved plan
            </>
          )}
        </button>
      </div>

      <div className="validation-preview-safety-strip">
        <ShieldCheck size={16} />
        <strong>No files changed</strong>
        <span>
          This is a read-only validation preview. Future confirmation is blocked
          until backup/restore, confirmation, result logs, and proof exist.
        </span>
      </div>

      {!preview && !loading && !error ? (
        <div className="validation-preview-empty">
          <Info size={20} />
          <div>
            <strong>Needs validation</strong>
            <span>
              Run a preview check to see blockers, stale sources, missing files,
              destination conflicts, and backup requirements.
            </span>
          </div>
        </div>
      ) : null}

      {error ? (
        <div className="staging-result staging-result--warn" role="status">
          <AlertCircle size={16} />
          <span>
            Could not load validation preview: {error}. No files changed.
          </span>
        </div>
      ) : null}

      {preview ? (
        <div className="validation-preview-results">
          <div className="validation-preview-status-row">
            <span className="organize-plan-status-chip">
              {formatPlanValidationStatus(preview.status)}
            </span>
            <span className="organize-plan-tag organize-plan-tag--blocked">
              Future confirmation blocked
            </span>
            <span className="organize-plan-status-chip">
              Checked {formatDateTime(preview.checkedAt)}
            </span>
          </div>

          {preview.status === "valid_preview_only" ? (
            <p className="validation-preview-note">
              No current validation blocker was found, but Apply is still not
              available.
            </p>
          ) : null}

          <ValidationSummaryGrid preview={preview} />

          {preview.caveats.length > 0 ? (
            <div className="organize-plan-detail-block">
              <h4>Validation caveats</h4>
              <ul className="organize-plan-caveats">
                {preview.caveats.map((caveat) => (
                  <li key={caveat}>{caveat}</li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="validation-preview-item-list">
            {preview.items.map((item) => (
              <ValidationItemCard key={item.itemId} item={item} />
            ))}
          </div>

          <details>
            <summary>Technical details</summary>
            <div className="pending-batch-technical">
              <div>
                <strong>Plan id</strong>
                <code>{preview.planId}</code>
              </div>
              <div>
                <strong>Confirmation status</strong>
                <code>No. Future confirmation blocked.</code>
              </div>
            </div>
          </details>
        </div>
      ) : null}
    </section>
  );
}

function DryRunSummaryGrid({ preview }: { preview: ApplyPlanDryRunPreview }) {
  return (
    <div className="validation-preview-grid" aria-label="Dry-run summary counts">
      <span>
        <strong>{preview.summary.totalItems}</strong>
        <small>Total items</small>
      </span>
      <span>
        <strong>{preview.summary.candidateItems}</strong>
        <small>Candidates after future safety gates</small>
      </span>
      <span>
        <strong>{preview.summary.skippedItems}</strong>
        <small>Skipped items</small>
      </span>
      <span>
        <strong>{preview.summary.blockedItems}</strong>
        <small>Blocked items</small>
      </span>
      <span>
        <strong>{preview.summary.reviewOnlyItems}</strong>
        <small>Review needed</small>
      </span>
      <span>
        <strong>{preview.summary.conflictItems}</strong>
        <small>Destination review</small>
      </span>
      <span>
        <strong>{preview.summary.backupRequiredItems}</strong>
        <small>Backup required</small>
      </span>
    </div>
  );
}

function DryRunItemCard({ item }: { item: ApplyPlanDryRunItem }) {
  return (
    <article className="validation-preview-item" aria-label={`${item.fileName} dry-run result`}>
      <div className="validation-preview-item-header">
        <div className="organize-plan-item-title">
          <span>{item.fileName}</span>
          <small>{formatDryRunActionPreview(item.actionPreview)}</small>
        </div>
        <div className="organize-plan-status-row" aria-label="Dry-run item labels">
          <span className="organize-plan-status-chip">
            {formatDryRunItemStatus(item.dryRunStatus)}
          </span>
          <span className="organize-plan-tag organize-plan-tag--blocked">
            canApply=false
          </span>
        </div>
      </div>

      <div className="organize-plan-path-grid">
        <div className="organize-plan-path-card">
          <span>Source path</span>
          <code title={item.sourcePath ?? undefined}>
            {shortenPath(item.sourcePath)}
          </code>
        </div>
        <div className="organize-plan-path-card">
          <span>Destination preview</span>
          <code title={item.destinationPath ?? undefined}>
            {shortenPath(item.destinationPath)}
          </code>
        </div>
      </div>

      {item.requiredBeforeApply.length > 0 ? (
        <p className="validation-preview-note validation-item-next-step">
          <strong>Next step</strong>
          <span>{item.requiredBeforeApply[0]}</span>
        </p>
      ) : null}

      <div className="validation-preview-reasons">
        <div>
          <h5>Reasons</h5>
          {item.reasons.length > 0 ? (
            <ul>
              {item.reasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          ) : (
            <p>SimSuite has limited information here.</p>
          )}
        </div>
        <div>
          <h5>Blockers</h5>
          {item.blockers.length > 0 ? (
            <ul>
              {item.blockers.map((blocker) => (
                <li key={blocker}>{blocker}</li>
              ))}
            </ul>
          ) : (
            <p>No dry-run blocker was returned for this item.</p>
          )}
        </div>
        <div>
          <h5>Still required before any future Apply</h5>
          {item.requiredBeforeApply.length > 0 ? (
            <ul>
              {item.requiredBeforeApply.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ul>
          ) : (
            <p>Future confirmation remains blocked.</p>
          )}
        </div>
      </div>

      <details>
        <summary>Technical details</summary>
        <div className="pending-batch-technical">
          <div>
            <strong>Item id</strong>
            <code>{item.itemId}</code>
          </div>
          <div>
            <strong>File id</strong>
            <code>{item.fileId ?? "No file id"}</code>
          </div>
          <div>
            <strong>Dry-run status</strong>
            <code>{item.dryRunStatus}</code>
          </div>
          <div>
            <strong>Action preview</strong>
            <code>{item.actionPreview}</code>
          </div>
          <div>
            <strong>canApply</strong>
            <code>{String(item.canApply)}</code>
          </div>
          <div>
            <strong>Source path</strong>
            <code>{item.sourcePath ?? "Path unavailable"}</code>
          </div>
          <div>
            <strong>Destination path</strong>
            <code>{item.destinationPath ?? "Path unavailable"}</code>
          </div>
        </div>
      </details>
    </article>
  );
}

function DryRunPreviewSection({
  planId,
  preview,
  loading,
  error,
  onPreview,
}: {
  planId: number;
  preview: ApplyPlanDryRunPreview | null;
  loading: boolean;
  error: string | null;
  onPreview: (planId: number) => void;
}) {
  const groupedItems = DRY_RUN_ITEM_GROUPS.map((group) => ({
    ...group,
    items: preview?.items.filter((item) => item.dryRunStatus === group.status) ?? [],
  })).filter((group) => group.items.length > 0);
  const buttonLabel = preview ? "Refresh dry-run preview" : "Preview dry-run";

  return (
    <section className="validation-preview-panel" aria-label="Dry-run preview">
      <div className="validation-preview-header">
        <div>
          <div className="eyebrow">Dry-run preview</div>
          <h4>Future Apply classification</h4>
          <p>
            This preview explains how SimSuite would classify saved-plan items
            for a future Apply flow. It cannot change files.
          </p>
        </div>
        <button
          type="button"
          className="secondary-action"
          disabled={loading}
          onClick={() => onPreview(planId)}
        >
          {loading ? (
            <>
              <LoaderCircle size={16} className="spin" />
              Checking dry-run preview
            </>
          ) : (
            <>
              <ListChecks size={16} />
              {buttonLabel}
            </>
          )}
        </button>
      </div>

      <div className="validation-preview-safety-strip">
        <ShieldCheck size={16} />
        <strong>No files changed</strong>
        <span>
          Apply is not ready yet. Future confirmation blocked. Dry-run preview
          writes no result logs and creates no restore-map records.
        </span>
      </div>

      <p className="validation-preview-note">
        Validation checks paths, roots, conflicts, and blockers. Dry-run
        explains how this saved draft would be classified after those read-only
        checks. Dry-run does not create recovery history records.
      </p>

      {!preview && !loading && !error ? (
        <div className="validation-preview-empty">
          <Info size={20} />
          <div>
            <strong>Preview only</strong>
            <span>
              Run a dry-run preview to see how this saved draft would be
              classified. No files changed.
            </span>
          </div>
        </div>
      ) : null}

      {loading ? (
        <div className="validation-preview-empty" aria-live="polite">
          <LoaderCircle size={20} className="spin" />
          <div>
            <strong>Checking dry-run preview...</strong>
            <span>SimSuite is reading saved metadata only. No files changed.</span>
          </div>
        </div>
      ) : null}

      {error ? (
        <div className="staging-result staging-result--warn" role="status">
          <AlertCircle size={16} />
          <span>
            Dry-run preview could not be loaded: {error}. No files changed.
          </span>
        </div>
      ) : null}

      {preview ? (
        <div className="validation-preview-results">
          <div className="validation-preview-status-row">
            <span className="organize-plan-status-chip">
              {formatDryRunPreviewStatus(preview.status)}
            </span>
            <span className="organize-plan-tag organize-plan-tag--blocked">
              Apply is not ready yet
            </span>
            <span className="organize-plan-tag organize-plan-tag--blocked">
              Future confirmation blocked
            </span>
            <span className="organize-plan-status-chip">
              Checked {formatDateTime(preview.checkedAt)}
            </span>
          </div>

          <div className="validation-preview-empty">
            <ShieldCheck size={20} />
            <div>
              <strong>Apply remains unavailable.</strong>
              <span>
                Future confirmation remains blocked. canProceedToApply=false;
                canProceedToConfirmation=false.
              </span>
            </div>
          </div>

          <DryRunSummaryGrid preview={preview} />

          {preview.caveats.length > 0 ? (
            <div className="organize-plan-detail-block">
              <h4>Dry-run caveats</h4>
              <ul className="organize-plan-caveats">
                {preview.caveats.map((caveat) => (
                  <li key={caveat}>{caveat}</li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="organize-plan-detail-block">
            <h4>Still required before any future Apply</h4>
            <ul className="organize-plan-caveats">
              <li>Validation proof required.</li>
              <li>Backup required.</li>
              <li>Restore map required.</li>
              <li>Result log required.</li>
              <li>Explicit confirmation required.</li>
              <li>Apply executor proof required.</li>
            </ul>
          </div>

          {groupedItems.length > 0 ? (
            <div className="validation-preview-item-list">
              {groupedItems.map((group) => (
                <section
                  key={group.status}
                  className="organize-plan-detail-block"
                  aria-label={`${group.label} dry-run items`}
                >
                  <div className="organize-plan-bucket-heading">
                    <h4>{group.label}</h4>
                    <span>{formatCount(group.items.length, "item")}</span>
                  </div>
                  <div className="validation-preview-item-list">
                    {group.items.map((item) => (
                      <DryRunItemCard key={item.itemId} item={item} />
                    ))}
                  </div>
                </section>
              ))}
            </div>
          ) : (
            <div className="validation-preview-empty">
              <Info size={20} />
              <div>
                <strong>No dry-run item rows returned.</strong>
                <span>No files changed.</span>
              </div>
            </div>
          )}

          <details>
            <summary>Technical details</summary>
            <div className="pending-batch-technical">
              <div>
                <strong>Plan id</strong>
                <code>{preview.planId}</code>
              </div>
              <div>
                <strong>canProceedToApply</strong>
                <code>{String(preview.canProceedToApply)}</code>
              </div>
              <div>
                <strong>canProceedToConfirmation</strong>
                <code>{String(preview.canProceedToConfirmation)}</code>
              </div>
            </div>
          </details>
        </div>
      ) : null}
    </section>
  );
}

function OperationPreviewSection({
  planId,
  preview,
  loading,
  error,
  onPreview,
}: {
  planId: number;
  preview: ApplyPlanOperationPreview | null;
  loading: boolean;
  error: string | null;
  onPreview: (planId: number) => void;
}) {
  const buttonLabel = preview ? "Refresh operation preview" : "Preview operations";
  const visibleOperations = preview?.operations.slice(0, 8) ?? [];
  const hiddenOperationCount = Math.max(
    0,
    (preview?.operations.length ?? 0) - visibleOperations.length,
  );

  return (
    <section className="validation-preview-panel" aria-label="Operation preview">
      <div className="validation-preview-header">
        <div>
          <div className="eyebrow">Operation preview</div>
          <h4>Exact candidate operations</h4>
          <p>
            This preview reduces validation and dry-run evidence to the exact
            operations a future Apply could attempt, with an immutable set
            hash. It cannot change files.
          </p>
        </div>
        <button
          type="button"
          className="secondary-action"
          disabled={loading}
          onClick={() => onPreview(planId)}
        >
          {loading ? (
            <>
              <LoaderCircle size={16} className="spin" />
              Checking operation preview
            </>
          ) : (
            <>
              <ListChecks size={16} />
              {buttonLabel}
            </>
          )}
        </button>
      </div>

      <div className="validation-preview-safety-strip">
        <ShieldCheck size={16} />
        <strong>No files changed</strong>
        <span>
          Apply is not ready yet. Future confirmation blocked. Operation-set
          hashes bind preview rows only; they never authorize file mutation.
        </span>
      </div>

      {!preview && !loading && !error ? (
        <div className="validation-preview-empty">
          <Info size={20} />
          <div>
            <strong>Preview only</strong>
            <span>
              Run an operation preview to see the exact candidate set for this
              saved draft. No files changed.
            </span>
          </div>
        </div>
      ) : null}

      {loading ? (
        <div className="validation-preview-empty" aria-live="polite">
          <LoaderCircle size={20} className="spin" />
          <div>
            <strong>Checking operation preview...</strong>
            <span>SimSuite is reading saved metadata only. No files changed.</span>
          </div>
        </div>
      ) : null}

      {error ? (
        <div className="staging-result staging-result--warn" role="status">
          <AlertCircle size={16} />
          <span>
            Operation preview could not be loaded: {error}. No files changed.
          </span>
        </div>
      ) : null}

      {preview ? (
        <div className="validation-preview-results">
          <div className="validation-preview-status-row">
            <span className="organize-plan-status-chip">
              {formatOperationPreviewStatus(preview.status)}
            </span>
            <span className="organize-plan-tag organize-plan-tag--blocked">
              Apply is not ready yet
            </span>
            <span className="organize-plan-tag organize-plan-tag--blocked">
              Future confirmation blocked
            </span>
            <span className="organize-plan-status-chip">
              Checked {formatDateTime(preview.checkedAt)}
            </span>
          </div>

          <div className="validation-preview-grid" aria-label="Operation counts">
            <span>
              <strong>{preview.summary.candidateOperations}</strong>
              <small>Candidate operations</small>
            </span>
            <span>
              <strong>{preview.summary.blockedItems}</strong>
              <small>Blocked items</small>
            </span>
            <span>
              <strong>{preview.summary.backupRequiredItems}</strong>
              <small>Need backup first</small>
            </span>
          </div>

          <p className="validation-preview-note">
            Operation-set hash{" "}
            <code>{shortenHash(preview.operationSetHash)}</code> (
            {preview.operationSetHashAlgorithm},{" "}
            {preview.operationSetHashVersion}) binds these exact rows. Any
            change to the plan produces a different hash.
          </p>

          {visibleOperations.length > 0 ? (
            <ul className="organize-plan-item-list" aria-label="Candidate operations">
              {visibleOperations.map((operation) => (
                <li key={operation.itemId} className="organize-plan-item-card">
                  <div>
                    <strong>{operation.fileName}</strong>
                    <span>
                      {operation.sourcePath ?? "Unknown source"} →{" "}
                      {operation.destinationPath ?? "No destination yet"}
                    </span>
                    {operation.requiredBeforeApply.length > 0 ? (
                      <small className="validation-item-next-step">
                        Next step: {operation.requiredBeforeApply[0]}
                      </small>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          ) : null}
          {hiddenOperationCount > 0 ? (
            <p className="validation-preview-note">
              …and {formatCount(hiddenOperationCount, "more operation")}.
            </p>
          ) : null}

          {preview.caveats.length > 0 ? (
            <ul className="validation-preview-note" aria-label="Operation caveats">
              {preview.caveats.map((caveat) => (
                <li key={caveat}>{caveat}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function TokenReceiptSection({
  planId,
  receipt,
  loading,
  error,
  onIssue,
}: {
  planId: number;
  receipt: ApplyPlanConfirmationTokenReceipt | null;
  loading: boolean;
  error: string | null;
  onIssue: (planId: number) => void;
}) {
  const buttonLabel = receipt ? "Re-issue confirmation token" : "Issue confirmation token";

  return (
    <section className="validation-preview-panel" aria-label="Confirmation token">
      <div className="validation-preview-header">
        <div>
          <div className="eyebrow">Confirmation token</div>
          <h4>Single-use binding receipt</h4>
          <p>
            Issuing a token binds the current operation-set preview to a stored
            run record. The token alone unlocks nothing: no executor exists
            yet.
          </p>
        </div>
        <button
          type="button"
          className="secondary-action"
          disabled={loading}
          onClick={() => onIssue(planId)}
        >
          {loading ? (
            <>
              <LoaderCircle size={16} className="spin" />
              Issuing token
            </>
          ) : (
            <>
              <ShieldCheck size={16} />
              {buttonLabel}
            </>
          )}
        </button>
      </div>

      <div className="validation-preview-safety-strip">
        <ShieldCheck size={16} />
        <strong>No files changed</strong>
        <span>
          Token issuance writes one draft run record only. No result logs, no
          restore entries, no backup, no file mutation.
        </span>
      </div>

      {!receipt && !loading && !error ? (
        <div className="validation-preview-empty">
          <Info size={20} />
          <div>
            <strong>Preview only</strong>
            <span>
              Issue a token to bind this plan's current operation set. The
              token expires quickly and works exactly once.
            </span>
          </div>
        </div>
      ) : null}

      {loading ? (
        <div className="validation-preview-empty" aria-live="polite">
          <LoaderCircle size={20} className="spin" />
          <div>
            <strong>Issuing token...</strong>
            <span>SimSuite is writing a draft run record only. No files changed.</span>
          </div>
        </div>
      ) : null}

      {error ? (
        <div className="staging-result staging-result--warn" role="status">
          <AlertCircle size={16} />
          <span>
            Token could not be issued: {error}. No files changed.
          </span>
        </div>
      ) : null}

      {receipt ? (
        <div className="validation-preview-results">
          <div className="validation-preview-status-row">
            <span className="organize-plan-status-chip">
              {receipt.singleUseState === "unused" ? "Unused" : receipt.singleUseState}
            </span>
            <span className="organize-plan-tag organize-plan-tag--blocked">
              Apply is not ready yet
            </span>
            <span className="organize-plan-status-chip">
              Issued {formatDateTime(receipt.issuedAt)}
            </span>
          </div>

          <div className="validation-preview-grid" aria-label="Token binding">
            <span>
              <strong>{receipt.allowedOperationCount}</strong>
              <small>Bound operations</small>
            </span>
            <span>
              <strong>{shortenHash(receipt.planHash)}</strong>
              <small>Plan hash</small>
            </span>
            <span>
              <strong>{shortenHash(receipt.operationSetHash)}</strong>
              <small>Operation-set hash</small>
            </span>
          </div>

          <p className="validation-preview-note">
            Run record #{receipt.tokenId} owns this token
            {receipt.expiresAt ? ` until ${formatDateTime(receipt.expiresAt)}` : ""}.
            The full token value is never shown: it is a bearer secret, not a
            display string.
          </p>

          {receipt.caveats.length > 0 ? (
            <ul className="validation-preview-note" aria-label="Token caveats">
              {receipt.caveats.map((caveat) => (
                <li key={caveat}>{caveat}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function ConfirmationDesignSection({
  plan,
  validationPreview,
  dryRunPreview,
}: {
  plan: PersistedApplyPlan;
  validationPreview: ApplyPlanValidationPreview | null;
  dryRunPreview: ApplyPlanDryRunPreview | null;
}) {
  const candidateCount = dryRunPreview?.summary.candidateItems ?? plan.applyableItems;
  const blockedCount = dryRunPreview?.summary.blockedItems ?? plan.blockedItems;
  const skippedOrReviewCount =
    dryRunPreview?.summary.skippedItems ?? plan.reviewOnlyItems;
  const visibleItems = plan.items.slice(0, 6);
  const hiddenItemCount = Math.max(0, plan.items.length - visibleItems.length);
  const validationStatus = validationPreview
    ? formatPlanValidationStatus(validationPreview.status)
    : "Validation not run in this view";
  const dryRunStatus = dryRunPreview
    ? formatDryRunPreviewStatus(dryRunPreview.status)
    : "Dry-run not run in this view";
  const sourceKindLabel =
    plan.sourcePlanKind === "backend_generated_sorting_preview"
      ? "Backend-generated sorting preview; eligible as a future confirmation input only after fresh validation, backup, restore-map, result-log, and token gates exist."
      : "Client-supplied or legacy preview; review/audit-only and not eligible for future confirmation.";
  const planHashLabel = plan.planHash
    ? `Backend-owned plan hash recorded (${plan.planHashAlgorithm}, ${plan.planHashVersion}): ${shortenHash(plan.planHash)}.`
    : "Backend-owned plan hash unavailable for this legacy draft.";
  const provenanceCreatedLabel = plan.planHashCreatedAt
    ? `Provenance recorded at ${plan.planHashCreatedAt}.`
    : "Provenance timestamp unavailable.";

  return (
    <section className="validation-preview-panel" aria-label="Confirmation design">
      <div className="validation-preview-header">
        <div>
          <div className="eyebrow">Confirmation design</div>
          <h4>Confirmation Design V1</h4>
          <p>
            This read-only contract shows what future confirmation must prove
            before SimSuite can change files. It is not an Apply flow.
          </p>
        </div>
        <button type="button" className="secondary-action" disabled>
          <ShieldCheck size={16} />
          Confirmation unavailable
        </button>
      </div>

      <div className="validation-preview-safety-strip">
        <ShieldCheck size={16} />
        <strong>No files changed</strong>
        <span>
          Execution controls disabled. Confirmation token not issued. No backup,
          restore map, result log, folder creation, or file mutation is performed.
        </span>
      </div>

      <div className="validation-preview-grid" aria-label="Confirmation readiness summary">
        <span>
          <strong>{candidateCount}</strong>
          <small>Future candidates after gates</small>
        </span>
        <span>
          <strong>{blockedCount}</strong>
          <small>Blocked from confirmation</small>
        </span>
        <span>
          <strong>{skippedOrReviewCount}</strong>
          <small>Skipped or review-only</small>
        </span>
        <span>
          <strong>Disabled</strong>
          <small>Confirmation state</small>
        </span>
      </div>

      <div className="organize-plan-detail-block">
        <h4>Plan provenance</h4>
        <ul className="organize-plan-caveats">
          <li>{sourceKindLabel}</li>
          <li>Source kind: {plan.sourcePlanKind}.</li>
          <li title={plan.planHash ?? undefined}>{planHashLabel}</li>
          <li>{provenanceCreatedLabel}</li>
          <li>Plan hash is identity/provenance only; it does not authorize Apply.</li>
          <li>Confirmation token not issued.</li>
          <li>Validation status: {validationStatus}.</li>
          <li>Dry-run status: {dryRunStatus}.</li>
        </ul>
      </div>

      <div className="organize-plan-detail-block">
        <h4>Custom folder configurations</h4>
        <p>
          Folder configuration snapshot: {formatFolderConfigSummary(plan)}. It
          influences preview destinations only; it must still be validated,
          snapshotted, and rechecked before any future confirmation.
        </p>
        {plan.folderConfig?.exclusionPatterns.length ? (
          <div className="organize-plan-tags">
            {plan.folderConfig.exclusionPatterns.map((pattern) => (
              <span className="organize-plan-tag" key={pattern}>
                {pattern}
              </span>
            ))}
          </div>
        ) : null}
      </div>

      <div className="organize-plan-detail-block">
        <h4>Future operation list</h4>
        <p>
          Exact future operations remain preview-only here. Candidate rows are
          still excluded from execution until validation, custom folder config,
          backup, restore-map, result-log, and confirmation gates exist.
        </p>
        <div className="validation-preview-item-list">
          {visibleItems.map((item) => (
            <article className="validation-preview-item" key={item.id}>
              <div className="validation-preview-item-header">
                <div className="organize-plan-item-title">
                  <span>{item.fileName}</span>
                  <small>{formatOperationKind(item.actionKind)}</small>
                </div>
                <span className="organize-plan-status-chip">
                  {formatItemStatus(item.itemStatus)}
                </span>
              </div>
              <div className="organize-plan-path-grid">
                <div className="organize-plan-path-card">
                  <span>Current source</span>
                  <code title={item.currentPath ?? undefined}>
                    {shortenPath(item.currentPath)}
                  </code>
                </div>
                <div className="organize-plan-path-card">
                  <span>Preview destination</span>
                  <code title={item.destinationPath ?? undefined}>
                    {shortenPath(item.destinationPath)}
                  </code>
                </div>
              </div>
            </article>
          ))}
        </div>
        {hiddenItemCount > 0 ? (
          <p className="validation-preview-note">
            {formatCount(hiddenItemCount, "additional item")} hidden in this
            preview. No files changed.
          </p>
        ) : null}
      </div>

      <div className="organize-plan-detail-block">
        <h4>Cross-system context trail</h4>
        <ul className="organize-plan-caveats">
          {contextTrailForPlan(plan).map((entry) => (
            <li key={entry}>{entry}</li>
          ))}
        </ul>
      </div>

      <div className="organize-plan-detail-block">
        <h4>Still required before confirmation can exist</h4>
        <ul className="organize-plan-caveats">
          <li>Validation must be re-run immediately before confirmation.</li>
          <li>Backup must be created before any mutation.</li>
          <li>Restore map must be written by the backend executor.</li>
          <li>Result log must be written from observed backend operations.</li>
          <li>Custom folder configuration snapshot must be attached to the plan.</li>
          <li>Confirmation token must be backend-issued and single-use.</li>
        </ul>
      </div>
    </section>
  );
}

function RecoveryRunCard({
  run,
  selected,
  onSelect,
}: {
  run: PersistedApplyPlanRun;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <article className="validation-preview-item" aria-label={`Result log run ${run.id}`}>
      <div className="validation-preview-item-header">
        <div className="organize-plan-item-title">
          <span>Result log {run.id}</span>
          <small>Read-only metadata</small>
        </div>
        <div className="organize-plan-status-row" aria-label="Recovery run labels">
          <span className="organize-plan-status-chip">
            {formatRunLogStatus(run.status)}
          </span>
          <span className="organize-plan-status-chip">{run.backupStrategy}</span>
          <button
            type="button"
            className={selected ? "primary-action" : "secondary-action"}
            aria-pressed={selected}
            onClick={onSelect}
          >
            <ListChecks size={16} />
            View run log
          </button>
        </div>
      </div>

      <div className="validation-preview-grid" aria-label={`Run ${run.id} recorded counts`}>
        <span>
          <strong>{run.totalItems}</strong>
          <small>Total recorded count</small>
        </span>
        <span>
          <strong>{run.skippedItems}</strong>
          <small>Skipped recorded count</small>
        </span>
        <span>
          <strong>{run.appliedItems}</strong>
          <small>Applied recorded count</small>
        </span>
        <span>
          <strong>{run.failedItems}</strong>
          <small>Failed recorded count</small>
        </span>
        <span>
          <strong>{run.restoredItems}</strong>
          <small>Restored recorded count</small>
        </span>
        <span>
          <strong>{formatDateTime(run.createdAt)}</strong>
          <small>Created</small>
        </span>
      </div>

      {run.summary ? <p className="validation-preview-note">{run.summary}</p> : null}
    </article>
  );
}

function ResultLogCard({ result }: { result: PersistedApplyPlanResult }) {
  return (
    <article className="validation-preview-item" aria-label={`Result log ${result.id}`}>
      <div className="validation-preview-item-header">
        <div className="organize-plan-item-title">
          <span>{formatOperationKind(result.operationKind)}</span>
          <small>Result log</small>
        </div>
        <div className="organize-plan-status-row" aria-label="Result log labels">
          <span className="organize-plan-status-chip">
            {formatResultLogStatus(result.resultStatus)}
          </span>
          <span className="organize-plan-status-chip">
            {formatDateTime(result.createdAt)}
          </span>
        </div>
      </div>

      <p className="validation-preview-note">{result.userSummary}</p>

      {result.errorCode || result.errorMessage ? (
        <div className="staging-result staging-result--warn" role="status">
          <AlertCircle size={16} />
          <span>
            {result.errorCode ? `${result.errorCode}: ` : ""}
            {result.errorMessage ?? "No additional error message."}
          </span>
        </div>
      ) : null}

      <div className="organize-plan-path-grid">
        <div className="organize-plan-path-card">
          <span>Source at record time</span>
          <code title={result.sourcePathAtExecution ?? undefined}>
            {shortenPath(result.sourcePathAtExecution)}
          </code>
        </div>
        <div className="organize-plan-path-card">
          <span>Destination at record time</span>
          <code title={result.destinationPathAtExecution ?? undefined}>
            {shortenPath(result.destinationPathAtExecution)}
          </code>
        </div>
      </div>

      <details>
        <summary>Technical details</summary>
        <div className="pending-batch-technical">
          <div>
            <strong>Result id</strong>
            <code>{result.id}</code>
          </div>
          <div>
            <strong>Run id</strong>
            <code>{result.applyPlanRunId}</code>
          </div>
          <div>
            <strong>Plan item id</strong>
            <code>{result.applyPlanItemId ?? "No item id"}</code>
          </div>
          <div>
            <strong>Source path at record time</strong>
            <code>{result.sourcePathAtExecution ?? "Path unavailable"}</code>
          </div>
          <div>
            <strong>Destination path at record time</strong>
            <code>{result.destinationPathAtExecution ?? "Path unavailable"}</code>
          </div>
          <div>
            <strong>Backup path</strong>
            <code>{result.backupPath ?? "No backup path recorded"}</code>
          </div>
        </div>
      </details>
    </article>
  );
}

function RestoreEntryCard({ entry }: { entry: PersistedApplyPlanRestoreEntry }) {
  return (
    <article className="validation-preview-item" aria-label={`Restore map ${entry.id}`}>
      <div className="validation-preview-item-header">
        <div className="organize-plan-item-title">
          <span>Restore map record</span>
          <small>{formatOperationKind(entry.operationKind)}</small>
        </div>
        <div className="organize-plan-status-row" aria-label="Restore map labels">
          <span className="organize-plan-status-chip">
            {formatRestoreEntryStatus(entry.restoreStatus)}
          </span>
          <span className="organize-plan-status-chip">
            {formatResultLogStatus(entry.operationResultStatus)}
          </span>
        </div>
      </div>

      {entry.restoreErrorCode || entry.restoreErrorMessage ? (
        <div className="staging-result staging-result--warn" role="status">
          <AlertCircle size={16} />
          <span>
            {entry.restoreErrorCode ? `${entry.restoreErrorCode}: ` : ""}
            {entry.restoreErrorMessage ?? "No additional restore-map message."}
          </span>
        </div>
      ) : (
        <p className="validation-preview-note">
          This restore-map record is metadata only. Restore is not ready yet.
        </p>
      )}

      <div className="organize-plan-path-grid">
        <div className="organize-plan-path-card">
          <span>Original source</span>
          <code title={entry.originalSourcePath}>
            {shortenPath(entry.originalSourcePath)}
          </code>
        </div>
        <div className="organize-plan-path-card">
          <span>Destination at record time</span>
          <code title={entry.destinationPathAtExecution ?? undefined}>
            {shortenPath(entry.destinationPathAtExecution)}
          </code>
        </div>
      </div>

      <details>
        <summary>Technical details</summary>
        <div className="pending-batch-technical">
          <div>
            <strong>Restore entry id</strong>
            <code>{entry.id}</code>
          </div>
          <div>
            <strong>Run id</strong>
            <code>{entry.applyPlanRunId}</code>
          </div>
          <div>
            <strong>Result id</strong>
            <code>{entry.applyPlanResultId ?? "No result id"}</code>
          </div>
          <div>
            <strong>Plan item id</strong>
            <code>{entry.applyPlanItemId ?? "No item id"}</code>
          </div>
          <div>
            <strong>Original source path</strong>
            <code>{entry.originalSourcePath}</code>
          </div>
          <div>
            <strong>Destination path at record time</strong>
            <code>{entry.destinationPathAtExecution ?? "Path unavailable"}</code>
          </div>
          <div>
            <strong>Backup path</strong>
            <code>{entry.backupPath ?? "No backup path recorded"}</code>
          </div>
        </div>
      </details>
    </article>
  );
}

function RecoveryHistorySection({
  runs,
  selectedRunId,
  results,
  restoreEntries,
  loading,
  error,
  onSelectRun,
}: {
  runs: PersistedApplyPlanRun[];
  selectedRunId: number | null;
  results: PersistedApplyPlanResult[];
  restoreEntries: PersistedApplyPlanRestoreEntry[];
  loading: boolean;
  error: string | null;
  onSelectRun: (runId: number) => void;
}) {
  const selectedRun = runs.find((run) => run.id === selectedRunId) ?? null;

  return (
    <section className="validation-preview-panel" aria-label="Recovery history">
      <div className="validation-preview-header">
        <div>
          <div className="eyebrow">Recovery history</div>
          <h4>Result log and restore map</h4>
          <p>
            Review result logs and restore-map records for this saved draft.
            No files changed.
          </p>
        </div>
      </div>

      <div className="validation-preview-safety-strip">
        <ShieldCheck size={16} />
        <strong>No files changed</strong>
        <span>
          Recovery history is read-only. Apply is not ready yet. Restore is not
          ready yet.
        </span>
      </div>

      {loading ? (
        <div className="validation-preview-empty" aria-live="polite">
          <LoaderCircle size={20} className="spin" />
          <div>
            <strong>Loading recovery history</strong>
            <span>SimSuite is reading saved metadata only. No files changed.</span>
          </div>
        </div>
      ) : null}

      {error ? (
        <div className="staging-result staging-result--warn" role="status">
          <AlertCircle size={16} />
          <span>
            Could not load recovery history: {error}. No files changed.
          </span>
        </div>
      ) : null}

      {!loading && !error && runs.length === 0 ? (
        <div className="validation-preview-results">
          <div className="validation-preview-empty">
            <Info size={20} />
            <div>
              <strong>No result logs yet.</strong>
              <span>No Apply run has happened for this saved draft.</span>
            </div>
          </div>
          <div className="validation-preview-empty">
            <Info size={20} />
            <div>
              <strong>No restore entries yet.</strong>
              <span>
                Restore is not available because no user-file Apply run exists.
              </span>
            </div>
          </div>
        </div>
      ) : null}

      {!loading && !error && runs.length > 0 ? (
        <div className="validation-preview-results">
          <div className="organize-plan-detail-block">
            <h4>Run logs</h4>
            <div className="validation-preview-item-list">
              {runs.map((run) => (
                <RecoveryRunCard
                  key={run.id}
                  run={run}
                  selected={run.id === selectedRunId}
                  onSelect={() => onSelectRun(run.id)}
                />
              ))}
            </div>
          </div>

          {selectedRun ? (
            <div className="validation-preview-status-row">
              <span className="organize-plan-status-chip">
                Viewing result log {selectedRun.id}
              </span>
              <span className="organize-plan-status-chip">Read-only</span>
              <span className="organize-plan-tag organize-plan-tag--blocked">
                Apply is not ready yet
              </span>
              <span className="organize-plan-tag organize-plan-tag--blocked">
                Restore is not ready yet
              </span>
            </div>
          ) : null}

          <div className="organize-plan-detail-block">
            <h4>Result log</h4>
            {results.length === 0 ? (
              <p>No result logs yet for this run. No files changed.</p>
            ) : (
              <div className="validation-preview-item-list">
                {results.map((result) => (
                  <ResultLogCard key={result.id} result={result} />
                ))}
              </div>
            )}
          </div>

          <div className="organize-plan-detail-block">
            <h4>Restore map</h4>
            {restoreEntries.length === 0 ? (
              <p>
                No restore entries yet for this run. Restore is not available
                because no user-file Apply run exists.
              </p>
            ) : (
              <div className="validation-preview-item-list">
                {restoreEntries.map((entry) => (
                  <RestoreEntryCard key={entry.id} entry={entry} />
                ))}
              </div>
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
}

function SavedPlanDetails({
  plan,
  loading,
  error,
  validationPreview,
  validationLoading,
  validationError,
  dryRunPreview,
  dryRunLoading,
  dryRunError,
  operationPreview,
  operationLoading,
  operationError,
  tokenReceipt,
  tokenLoading,
  tokenError,
  recoveryRuns,
  selectedRecoveryRunId,
  recoveryResults,
  recoveryRestoreEntries,
  recoveryLoading,
  recoveryError,
  confirmingCancel,
  cancelling,
  onCheckValidation,
  onPreviewDryRun,
  onPreviewOperations,
  onRunFullCheck,
  onIssueToken,
  onSelectRecoveryRun,
  onCancelDraft,
  onConfirmCancel,
  onKeepDraft,
}: {
  plan: PersistedApplyPlan | null;
  loading: boolean;
  error: string | null;
  validationPreview: ApplyPlanValidationPreview | null;
  validationLoading: boolean;
  validationError: string | null;
  dryRunPreview: ApplyPlanDryRunPreview | null;
  dryRunLoading: boolean;
  dryRunError: string | null;
  operationPreview: ApplyPlanOperationPreview | null;
  operationLoading: boolean;
  operationError: string | null;
  tokenReceipt: ApplyPlanConfirmationTokenReceipt | null;
  tokenLoading: boolean;
  tokenError: string | null;
  recoveryRuns: PersistedApplyPlanRun[];
  selectedRecoveryRunId: number | null;
  recoveryResults: PersistedApplyPlanResult[];
  recoveryRestoreEntries: PersistedApplyPlanRestoreEntry[];
  recoveryLoading: boolean;
  recoveryError: string | null;
  confirmingCancel: boolean;
  cancelling: boolean;
  onCheckValidation: (planId: number) => void;
  onPreviewDryRun: (planId: number) => void;
  onPreviewOperations: (planId: number) => void;
  onRunFullCheck: (planId: number) => void;
  onIssueToken: (planId: number) => void;
  onSelectRecoveryRun: (runId: number) => void;
  onCancelDraft: () => void;
  onConfirmCancel: () => void;
  onKeepDraft: () => void;
}) {
  const groupedItems = useMemo(() => groupSavedItems(plan?.items ?? []), [plan]);

  if (loading) {
    return (
      <section className="organize-plan-empty" aria-live="polite">
        <LoaderCircle size={24} className="spin" />
        <h3>Loading saved plan</h3>
        <p>SimSuite is loading the draft preview record. No files changed.</p>
      </section>
    );
  }

  if (error) {
    return (
      <section className="organize-plan-empty organize-plan-empty--error">
        <AlertCircle size={24} />
        <h3>Could not load saved plan</h3>
        <p>{error} No files changed.</p>
      </section>
    );
  }

  if (!plan) {
    return (
      <section className="organize-plan-empty">
        <Info size={24} />
        <h3>Select a saved preview plan</h3>
        <p>
          Choose a draft from the list to review its evidence, blockers, and
          caveats. No files changed.
        </p>
      </section>
    );
  }

  return (
    <section className="organize-plan-results" aria-label="Saved plan details">
      <div className="organize-plan-summary">
        <div>
          <div className="eyebrow">Plan details</div>
          <h3>{plan.title}</h3>
          <p>{plan.summary}</p>
        </div>
        <div className="organize-plan-summary-grid">
          <span>
            <strong>{formatPlanStatus(plan.status)}</strong>
            <small>Status</small>
          </span>
          <span>
            <strong>{plan.totalItems}</strong>
            <small>Items</small>
          </span>
          <span>
            <strong>No</strong>
            <small>Files changed</small>
          </span>
        </div>
      </div>

      <div className="pending-plans-safety-strip" aria-label="Saved plan safety">
        <ShieldCheck size={16} />
        <strong>No files changed</strong>
        <span>
          This saved draft is for review only. Future validation, confirmation,
          backup, and result logging are still required before any file-changing
          workflow can exist.
        </span>
      </div>

      <div className="pending-plans-stats" aria-label="Saved plan counts">
        <span>
          <strong>{plan.applyableItems}</strong>
          <small>Future candidates</small>
        </span>
        <span>
          <strong>{plan.blockedItems}</strong>
          <small>Blocked</small>
        </span>
        <span>
          <strong>{plan.reviewOnlyItems}</strong>
          <small>Review-only</small>
        </span>
        <span>
          <strong>Draft</strong>
          <small>Record type</small>
        </span>
      </div>

      <div className="organize-plan-detail-block">
        <h4>Source scope</h4>
        <p>{formatScope(plan.sourceScope)}</p>
      </div>

      {plan.caveats.length > 0 ? (
        <div className="organize-plan-detail-block">
          <h4>Caveats</h4>
          <ul className="organize-plan-caveats">
            {plan.caveats.map((caveat) => (
              <li key={caveat}>{caveat}</li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="pending-plans-actions">
        <button type="button" className="secondary-action" onClick={onCancelDraft}>
          <ArchiveX size={16} />
          Cancel draft
        </button>
      </div>

      {confirmingCancel ? (
        <div className="staging-result staging-result--warn" role="status">
          <span>
            This only cancels the saved draft record. It does not touch files.
          </span>
          <button
            type="button"
            className="secondary-action"
            disabled={cancelling}
            onClick={onKeepDraft}
          >
            Keep draft
          </button>
          <button
            type="button"
            className="secondary-action"
            disabled={cancelling}
            onClick={onConfirmCancel}
          >
            {cancelling ? (
              <>
                <LoaderCircle size={16} className="spin" />
                Cancelling draft
              </>
            ) : (
              <>
                <ArchiveX size={16} />
                Confirm cancel draft
              </>
            )}
          </button>
        </div>
      ) : null}

      <ReadinessCheckSection
        plan={plan}
        validationPreview={validationPreview}
        validationLoading={validationLoading}
        validationError={validationError}
        dryRunPreview={dryRunPreview}
        dryRunLoading={dryRunLoading}
        dryRunError={dryRunError}
        operationPreview={operationPreview}
        operationLoading={operationLoading}
        operationError={operationError}
        tokenReceipt={tokenReceipt}
        onRunFullCheck={onRunFullCheck}
      />

      <ValidationPreviewSection
        planId={plan.id}
        preview={validationPreview}
        loading={validationLoading}
        error={validationError}
        onCheck={onCheckValidation}
      />

      <DryRunPreviewSection
        planId={plan.id}
        preview={dryRunPreview}
        loading={dryRunLoading}
        error={dryRunError}
        onPreview={onPreviewDryRun}
      />

      <OperationPreviewSection
        planId={plan.id}
        preview={operationPreview}
        loading={operationLoading}
        error={operationError}
        onPreview={onPreviewOperations}
      />

      <TokenReceiptSection
        planId={plan.id}
        receipt={tokenReceipt}
        loading={tokenLoading}
        error={tokenError}
        onIssue={onIssueToken}
      />

      <ConfirmationDesignSection
        plan={plan}
        validationPreview={validationPreview}
        dryRunPreview={dryRunPreview}
      />

      <RecoveryHistorySection
        runs={recoveryRuns}
        selectedRunId={selectedRecoveryRunId}
        results={recoveryResults}
        restoreEntries={recoveryRestoreEntries}
        loading={recoveryLoading}
        error={recoveryError}
        onSelectRun={onSelectRecoveryRun}
      />

      {groupedItems.length === 0 ? (
        <section className="organize-plan-empty">
          <Info size={24} />
          <h3>No saved item details</h3>
          <p>This saved draft has no item rows. No files changed.</p>
        </section>
      ) : (
        <div className="organize-plan-bucket-list">
          {groupedItems.map((group) => (
            <section
              key={group.key}
              className="organize-plan-bucket"
              aria-label={`${group.label} saved items`}
            >
              <div className="organize-plan-bucket-heading">
                <h3>{group.label}</h3>
                <span>{formatCount(group.items.length, "item")}</span>
              </div>
              <div className="organize-plan-item-list">
                {group.items.map((item, index) => (
                  <SavedPlanItemCard key={item.id} item={item} index={index} />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </section>
  );
}

export function SavedPlansReview({
  refreshVersion,
  selectedPlanId: selectedPlanIdFromParent,
  statusMessage,
  onCreatePlan,
}: SavedPlansReviewProps) {
  const [plans, setPlans] = useState<ApplyPlanListItem[]>([]);
  const [selectedPlanId, setSelectedPlanId] = useState<number | null>(null);
  const [selectedPlan, setSelectedPlan] = useState<PersistedApplyPlan | null>(null);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [validationPreview, setValidationPreview] =
    useState<ApplyPlanValidationPreview | null>(null);
  const [validationLoading, setValidationLoading] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [dryRunPreview, setDryRunPreview] =
    useState<ApplyPlanDryRunPreview | null>(null);
  const [dryRunLoading, setDryRunLoading] = useState(false);
  const [dryRunError, setDryRunError] = useState<string | null>(null);
  const [operationPreview, setOperationPreview] =
    useState<ApplyPlanOperationPreview | null>(null);
  const [operationLoading, setOperationLoading] = useState(false);
  const [operationError, setOperationError] = useState<string | null>(null);
  const [tokenReceipt, setTokenReceipt] =
    useState<ApplyPlanConfirmationTokenReceipt | null>(null);
  const [tokenLoading, setTokenLoading] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [recoveryRuns, setRecoveryRuns] = useState<PersistedApplyPlanRun[]>([]);
  const [selectedRecoveryRunId, setSelectedRecoveryRunId] = useState<number | null>(
    null,
  );
  const [recoveryResults, setRecoveryResults] = useState<PersistedApplyPlanResult[]>(
    [],
  );
  const [recoveryRestoreEntries, setRecoveryRestoreEntries] = useState<
    PersistedApplyPlanRestoreEntry[]
  >([]);
  const [recoveryLoading, setRecoveryLoading] = useState(false);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [localStatusMessage, setLocalStatusMessage] = useState<string | null>(null);
  const selectedPlanIdRef = useRef<number | null>(selectedPlanId);
  selectedPlanIdRef.current = selectedPlanId;

  const loadSavedPlans = useCallback(async () => {
    setLoadingList(true);
    setListError(null);
    try {
      const nextPlans = await api.listSavedApplyPlans();
      setPlans(nextPlans);
    } catch (error) {
      setPlans([]);
      setListError(error instanceof Error ? error.message : String(error));
    } finally {
      setLoadingList(false);
    }
  }, []);

  useEffect(() => {
    void loadSavedPlans();
  }, [loadSavedPlans, refreshVersion]);

  useEffect(() => {
    if (selectedPlanIdFromParent !== null) {
      setSelectedPlanId(selectedPlanIdFromParent);
    }
  }, [selectedPlanIdFromParent]);

  useEffect(() => {
    if (selectedPlanId === null) {
      setSelectedPlan(null);
      setDetailError(null);
      setValidationPreview(null);
      setValidationError(null);
      setValidationLoading(false);
      setDryRunPreview(null);
      setDryRunError(null);
      setDryRunLoading(false);
      setOperationPreview(null);
      setOperationError(null);
      setOperationLoading(false);
      setTokenReceipt(null);
      setTokenError(null);
      setTokenLoading(false);
      setRecoveryRuns([]);
      setSelectedRecoveryRunId(null);
      setRecoveryResults([]);
      setRecoveryRestoreEntries([]);
      setRecoveryError(null);
      setRecoveryLoading(false);
      setConfirmingCancel(false);
      return;
    }

    let cancelled = false;
    const loadDetails = async () => {
      setLoadingDetails(true);
      setDetailError(null);
      setValidationPreview(null);
      setValidationError(null);
      setValidationLoading(false);
      setDryRunPreview(null);
      setDryRunError(null);
      setDryRunLoading(false);
      setOperationPreview(null);
      setOperationError(null);
      setOperationLoading(false);
      setTokenReceipt(null);
      setTokenError(null);
      setTokenLoading(false);
      setRecoveryRuns([]);
      setSelectedRecoveryRunId(null);
      setRecoveryResults([]);
      setRecoveryRestoreEntries([]);
      setRecoveryError(null);
      setConfirmingCancel(false);
      try {
        const plan = await api.getApplyPlan(selectedPlanId);
        if (cancelled) return;
        if (!plan) {
          setSelectedPlan(null);
          setDryRunPreview(null);
          setDryRunError(null);
          setDryRunLoading(false);
          setDetailError("Saved preview plan was not found.");
          return;
        }
        setSelectedPlan(plan);
      } catch (error) {
        if (!cancelled) {
          setSelectedPlan(null);
          setDetailError(error instanceof Error ? error.message : String(error));
        }
      } finally {
        if (!cancelled) {
          setLoadingDetails(false);
        }
      }
    };

    void loadDetails();
    return () => {
      cancelled = true;
    };
  }, [selectedPlanId]);

  useEffect(() => {
    if (selectedPlanId === null) {
      return;
    }

    let cancelled = false;
    const loadRecoveryHistory = async () => {
      setRecoveryLoading(true);
      setRecoveryError(null);
      try {
        const runs =
          (await api.listApplyPlanRunLogs({
            applyPlanId: selectedPlanId,
            limit: 20,
          })) ?? [];
        if (cancelled) return;

        setRecoveryRuns(runs);
        const nextRunId = runs[0]?.id ?? null;
        setSelectedRecoveryRunId(nextRunId);

        if (nextRunId === null) {
          setRecoveryResults([]);
          setRecoveryRestoreEntries([]);
          return;
        }

        const [results, restoreEntries] = await Promise.all([
          api.listApplyPlanResultLogs({ applyPlanRunId: nextRunId }),
          api.listApplyPlanRestoreEntries({ applyPlanRunId: nextRunId }),
        ]);

        if (cancelled) return;
        setRecoveryResults(results ?? []);
        setRecoveryRestoreEntries(restoreEntries ?? []);
      } catch (error) {
        if (!cancelled) {
          setRecoveryRuns([]);
          setSelectedRecoveryRunId(null);
          setRecoveryResults([]);
          setRecoveryRestoreEntries([]);
          setRecoveryError(error instanceof Error ? error.message : String(error));
        }
      } finally {
        if (!cancelled) {
          setRecoveryLoading(false);
        }
      }
    };

    void loadRecoveryHistory();
    return () => {
      cancelled = true;
    };
  }, [selectedPlanId]);

  const handleCheckValidation = async (planId: number) => {
    setValidationLoading(true);
    setValidationError(null);
    try {
      const preview = await api.previewApplyPlanValidation({ planId });
      if (selectedPlanIdRef.current !== planId) return;
      setValidationPreview(preview);
    } catch (error) {
      if (selectedPlanIdRef.current !== planId) return;
      setValidationPreview(null);
      setValidationError(error instanceof Error ? error.message : String(error));
    } finally {
      if (selectedPlanIdRef.current === planId) {
        setValidationLoading(false);
      }
    }
  };

  const handlePreviewDryRun = async (planId: number) => {
    setDryRunLoading(true);
    setDryRunError(null);
    setDryRunPreview(null);
    try {
      const preview = await api.previewApplyPlanDryRun({ planId });
      if (selectedPlanIdRef.current !== planId) return;
      setDryRunPreview(preview);
    } catch (error) {
      if (selectedPlanIdRef.current !== planId) return;
      setDryRunPreview(null);
      setDryRunError(error instanceof Error ? error.message : String(error));
    } finally {
      if (selectedPlanIdRef.current === planId) {
        setDryRunLoading(false);
      }
    }
  };

  const handlePreviewOperations = async (planId: number) => {
    setOperationLoading(true);
    setOperationError(null);
    setOperationPreview(null);
    try {
      const preview = await api.previewApplyPlanOperations({ planId });
      if (selectedPlanIdRef.current !== planId) return;
      setOperationPreview(preview);
    } catch (error) {
      if (selectedPlanIdRef.current !== planId) return;
      setOperationPreview(null);
      setOperationError(error instanceof Error ? error.message : String(error));
    } finally {
      if (selectedPlanIdRef.current === planId) {
        setOperationLoading(false);
      }
    }
  };

  const handleRunFullCheck = async (planId: number) => {
    await Promise.all([
      handleCheckValidation(planId),
      handlePreviewDryRun(planId),
      handlePreviewOperations(planId),
    ]);
  };

  const handleIssueToken = async (planId: number) => {
    setTokenLoading(true);
    setTokenError(null);
    try {
      const receipt = await api.issueApplyPlanConfirmationToken({ planId });
      if (selectedPlanIdRef.current !== planId) return;
      setTokenReceipt(receipt);
    } catch (error) {
      if (selectedPlanIdRef.current !== planId) return;
      setTokenReceipt(null);
      setTokenError(error instanceof Error ? error.message : String(error));
    } finally {
      if (selectedPlanIdRef.current === planId) {
        setTokenLoading(false);
      }
    }
  };

  const handleSelectRecoveryRun = async (runId: number) => {
    setSelectedRecoveryRunId(runId);
    setRecoveryLoading(true);
    setRecoveryError(null);
    try {
      const [results, restoreEntries] = await Promise.all([
        api.listApplyPlanResultLogs({ applyPlanRunId: runId }),
        api.listApplyPlanRestoreEntries({ applyPlanRunId: runId }),
      ]);
      setRecoveryResults(results ?? []);
      setRecoveryRestoreEntries(restoreEntries ?? []);
    } catch (error) {
      setRecoveryResults([]);
      setRecoveryRestoreEntries([]);
      setRecoveryError(error instanceof Error ? error.message : String(error));
    } finally {
      setRecoveryLoading(false);
    }
  };

  const handleCancelDraft = async () => {
    if (!selectedPlanId) return;
    setCancelling(true);
    setLocalStatusMessage(null);
    try {
      await api.deleteDraftApplyPlan(selectedPlanId);
      setLocalStatusMessage("Draft cancelled. No files changed.");
      setSelectedPlanId(null);
      setSelectedPlan(null);
      setDryRunPreview(null);
      setDryRunError(null);
      setDryRunLoading(false);
      setRecoveryRuns([]);
      setSelectedRecoveryRunId(null);
      setRecoveryResults([]);
      setRecoveryRestoreEntries([]);
      setRecoveryError(null);
      setRecoveryLoading(false);
      setConfirmingCancel(false);
      await loadSavedPlans();
    } catch (error) {
      setDetailError(error instanceof Error ? error.message : String(error));
    } finally {
      setCancelling(false);
    }
  };

  return (
    <section className="pending-plans-preview saved-plans-review" aria-label="Saved plans">
      <div className="pending-plans-header">
        <div>
          <span className="eyebrow">Saved preview work</span>
          <h2>Saved plans</h2>
          <p>
            Review saved draft preview plans, including item evidence, caveats,
            and blockers. These records are not ready for file changes and do not change files.
          </p>
        </div>
        <button type="button" className="secondary-action" onClick={onCreatePlan}>
          <FolderOpen size={16} />
          Create plan
        </button>
      </div>

      <div className="pending-plans-safety-strip" aria-label="Saved plans safety">
        <ShieldCheck size={16} />
        <strong>No files changed</strong>
        <span>
          Saved plans are draft preview records. SimSuite is not moving,
          deleting, replacing, or changing files from this section.
        </span>
      </div>

      {statusMessage ? (
        <div className="staging-result staging-result--ok" role="status">
          <CheckCircle2 size={16} />
          <span>{statusMessage}</span>
        </div>
      ) : null}

      {localStatusMessage ? (
        <div className="staging-result staging-result--ok" role="status">
          <CheckCircle2 size={16} />
          <span>{localStatusMessage}</span>
        </div>
      ) : null}

      {listError ? (
        <div className="staging-result staging-result--warn" role="status">
          <AlertCircle size={16} />
          <span>{listError} No files changed.</span>
        </div>
      ) : null}

      {loadingList ? (
        <section className="organize-plan-empty" aria-live="polite">
          <LoaderCircle size={24} className="spin" />
          <h3>Loading saved plans</h3>
          <p>SimSuite is checking draft preview records. No files changed.</p>
        </section>
      ) : plans.length === 0 ? (
        <section className="organize-plan-empty">
          <FileCheck2 size={24} />
          <h3>No saved preview plans yet</h3>
          <p>
            Generate a preview plan from the Create plan tab, then save it as a
            draft for later review. No files changed.
          </p>
          <button type="button" className="primary-action" onClick={onCreatePlan}>
            <ListChecks size={16} />
            Create preview plan
          </button>
        </section>
      ) : (
        <div className="organize-plan-layout saved-plans-layout">
          <section className="pending-batches-section" aria-label="Saved preview plans">
            <div className="pending-batches-heading">
              <div>
                <h3>Draft preview plans</h3>
                <p>
                  Summaries stay compact here. Open details to review evidence,
                  blockers, and technical path information.
                </p>
              </div>
            </div>
            <div className="pending-batch-list">
              {plans.map((plan) => (
                <SavedPlanSummaryRow
                  key={plan.id}
                  plan={plan}
                  selected={plan.id === selectedPlanId}
                  onReview={() => setSelectedPlanId(plan.id)}
                />
              ))}
            </div>
          </section>

          <div className="panel-card organize-plan-panel">
            <SavedPlanDetails
              plan={selectedPlan}
              loading={loadingDetails}
              error={detailError}
              validationPreview={validationPreview}
              validationLoading={validationLoading}
              validationError={validationError}
              dryRunPreview={dryRunPreview}
              dryRunLoading={dryRunLoading}
              dryRunError={dryRunError}
              operationPreview={operationPreview}
              operationLoading={operationLoading}
              operationError={operationError}
              tokenReceipt={tokenReceipt}
              tokenLoading={tokenLoading}
              tokenError={tokenError}
              recoveryRuns={recoveryRuns}
              selectedRecoveryRunId={selectedRecoveryRunId}
              recoveryResults={recoveryResults}
              recoveryRestoreEntries={recoveryRestoreEntries}
              recoveryLoading={recoveryLoading}
              recoveryError={recoveryError}
              confirmingCancel={confirmingCancel}
              cancelling={cancelling}
              onCheckValidation={handleCheckValidation}
              onPreviewDryRun={handlePreviewDryRun}
              onPreviewOperations={handlePreviewOperations}
              onRunFullCheck={handleRunFullCheck}
              onIssueToken={handleIssueToken}
              onSelectRecoveryRun={handleSelectRecoveryRun}
              onCancelDraft={() => setConfirmingCancel(true)}
              onConfirmCancel={handleCancelDraft}
              onKeepDraft={() => setConfirmingCancel(false)}
            />
          </div>
        </div>
      )}
    </section>
  );
}
