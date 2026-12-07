import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  FileWarning,
  Layers,
  LoaderCircle,
  RefreshCw,
  ScanSearch,
  ShieldCheck,
} from "lucide-react";
import { api } from "../lib/api";
import { screenHelperLine } from "../lib/uiLanguage";
import type { HomeOverview, Screen, UserView } from "../lib/types";
import { formatTimestamp } from "./homeDisplay";

// UX Consolidation Plan U3: Health is one read-only "what needs my eyes" list.
// It only reads the existing home overview - no backend command is added and
// no organize, token, or apply API is ever called from this screen.

interface HealthScreenProps {
  refreshVersion: number;
  onNavigate: (screen: Screen) => void;
  userView: UserView;
}

type HealthTone = "good" | "warn" | "danger" | "neutral";

interface HealthRow {
  key: string;
  label: string;
  fact: string;
  tone: HealthTone;
  actionLabel: string;
  actionScreen: Screen;
}

function chipClassFor(tone: HealthTone) {
  if (tone === "good") return "health-chip is-good";
  if (tone === "warn") return "health-chip is-warn";
  if (tone === "danger") return "health-chip is-danger";
  return "health-chip is-neutral";
}

function chipTextFor(tone: HealthTone) {
  if (tone === "good") return "OK";
  if (tone === "warn" || tone === "danger") return "Needs your eyes";
  return "Info";
}

function pluralFiles(count: number) {
  return `${count} file${count === 1 ? "" : "s"}`;
}

export function HealthScreen({
  refreshVersion,
  onNavigate,
  userView,
}: HealthScreenProps) {
  const [overview, setOverview] = useState<HomeOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await api.getHomeOverview();
      setOverview(next);
    } catch (cause) {
      setOverview(null);
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview, refreshVersion]);

  if (loading && !overview) {
    return (
      <section className="health-surface" aria-live="polite">
        <div className="health-loading">
          <LoaderCircle size={24} className="spin" />
          <h3>Checking your library's health</h3>
          <p>No files changed. Health only reads your library summary.</p>
        </div>
      </section>
    );
  }

  if (error) {
    return (
      <section className="health-surface" aria-live="polite">
        <div className="health-error">
          <AlertCircle size={24} />
          <h3>Could not load health summary</h3>
          <p>
            {error} No files changed. Health only reads your library summary.
          </p>
          <button
            type="button"
            className="secondary-action"
            onClick={() => void loadOverview()}
          >
            <RefreshCw size={16} />
            Try again
          </button>
        </div>
      </section>
    );
  }

  const exactUpdates = overview?.exactUpdateItems ?? 0;
  const possibleUpdates = overview?.possibleUpdateItems ?? 0;
  const totalUpdateLeads = exactUpdates + possibleUpdates;
  const reviewCount = overview?.reviewCount ?? 0;
  const duplicatesCount = overview?.duplicatesCount ?? 0;
  const riskyCount = overview?.unsafeCount ?? 0;
  const scanNeedsRefresh = overview?.scanNeedsRefresh ?? false;
  const lastScanAt = overview?.lastScanAt ?? null;
  const readOnlyMode = overview?.readOnlyMode ?? false;

  const scanTone: HealthTone = !lastScanAt
    ? "warn"
    : scanNeedsRefresh
      ? "warn"
      : "good";

  const rows: HealthRow[] = [
    {
      key: "updates",
      label: "Updates",
      fact:
        totalUpdateLeads > 0
          ? `${totalUpdateLeads} tracked page${totalUpdateLeads === 1 ? "" : "s"} have update leads - ${exactUpdates} exact and ${possibleUpdates} still need a closer look.`
          : "No tracked pages have update leads right now.",
      tone: totalUpdateLeads > 0 ? "warn" : "good",
      actionLabel: "Open Updates",
      actionScreen: "updates",
    },
    {
      key: "review",
      label: "Needs review",
      fact:
        reviewCount > 0
          ? `${pluralFiles(reviewCount)} still need a human check.`
          : "No files are waiting on a human check.",
      tone: reviewCount > 0 ? "warn" : "good",
      actionLabel: "Open Needs review",
      actionScreen: "review",
    },
    {
      key: "duplicates",
      label: "Duplicates",
      fact:
        duplicatesCount > 0
          ? `${pluralFiles(duplicatesCount)} sit in duplicate groups - compare the evidence before any tidy-up plan.`
          : "No duplicate groups were found in the last scan.",
      tone: duplicatesCount > 0 ? "warn" : "good",
      actionLabel: "Open Duplicates",
      actionScreen: "duplicates",
    },
    {
      key: "risky",
      label: "Risky files",
      fact:
        riskyCount > 0
          ? `${pluralFiles(riskyCount)} are flagged risky. Give them a human check first.`
          : "No files are flagged risky right now.",
      tone: riskyCount > 0 ? "danger" : "good",
      actionLabel: "Open Needs review",
      actionScreen: "review",
    },
    {
      key: "scan",
      label: "Scan facts",
      fact: !lastScanAt
        ? "No scan has run yet - scan once so these counts mean something."
        : scanNeedsRefresh
          ? "Library facts changed since the last scan. Refresh before trusting old counts."
          : `Library facts are current. Last scan ${formatTimestamp(lastScanAt)}.`,
      tone: scanTone,
      actionLabel: "Scan from Home",
      actionScreen: "home",
    },
    {
      key: "safety-mode",
      label: "Safety mode",
      fact: readOnlyMode
        ? "Read-only mode is on. SimSuite will not write to your folders."
        : "Read-only mode is off.",
      tone: "neutral",
      actionLabel: "Open Settings",
      actionScreen: "settings",
    },
    {
      key: "preview-only",
      label: "Preview-only status",
      fact: "Organize stays preview-only: plans never move files. Apply, backup, and Restore stay blocked.",
      tone: "neutral",
      actionLabel: "Open Tidy Up",
      actionScreen: "organize",
    },
  ];

  const attentionAreas = rows.filter(
    (row) => row.tone === "warn" || row.tone === "danger",
  ).length;
  const verdict =
    attentionAreas === 0
      ? "Nothing needs your eyes right now."
      : `${attentionAreas} of these areas need your eyes - every row says its next step.`;

  return (
    <section className="health-surface" aria-label="Health">
      <header className="health-header">
        <div>
          <h1>What needs your eyes</h1>
          <p className="workspace-toolbar-copy">
            {screenHelperLine("health", userView)}
          </p>
        </div>
      </header>

      <div
        className={`health-verdict ${attentionAreas === 0 ? "is-clear" : "is-attention"}`}
        role="status"
        aria-live="polite"
      >
        <span className="health-verdict-mark" aria-hidden="true">
          {attentionAreas === 0 ? <CheckCircle2 size={18} /> : <AlertCircle size={18} />}
        </span>
        <span>{verdict}</span>
      </div>

      <div className="validation-preview-safety-strip">
        <ShieldCheck size={16} />
        <strong>No files changed</strong>
        <span>
          Health is read-only. It summarizes the queues where human checks
          happen and never authorizes file changes.
        </span>
      </div>

      <div className="health-summary-rows" aria-label="Health areas">
        {rows.map((row) => (
          <div className="health-summary-row" key={row.key}>
            <span className="health-row-label">{row.label}</span>
            <span className="health-row-fact">
              {row.key === "duplicates" ? <Layers size={14} /> : null}
              {row.key === "risky" ? <FileWarning size={14} /> : null}
              {row.key === "scan" ? <ScanSearch size={14} /> : null}
              {row.key === "preview-only" ? <ShieldCheck size={14} /> : null}
              {row.fact}
            </span>
            <span className={chipClassFor(row.tone)}>
              <span className="health-chip-dot" aria-hidden="true" />
              {chipTextFor(row.tone)}
            </span>
            <button
              type="button"
              className="secondary-action health-row-action"
              onClick={() => onNavigate(row.actionScreen)}
            >
              {row.actionLabel}
            </button>
          </div>
        ))}
      </div>

      <p className="health-footnote">
        Health reads the same library summary as Home. Scan from Home to
        refresh these facts; each destination screen keeps its own details.
      </p>
    </section>
  );
}
