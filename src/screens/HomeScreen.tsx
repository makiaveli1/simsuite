import { useEffect, useState, type ReactNode } from "react";
import { AnimatePresence, m, useReducedMotion } from "motion/react";
import {
  Activity,
  Check,
  FolderCog,
  FolderOpen,
  LibraryBig,
  Palette,
  RefreshCw,
  ScanSearch,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  X,
} from "lucide-react";
import { useUiPreferences } from "../components/UiPreferencesContext";
import { FirstRunFlow } from "../components/FirstRunFlow";
import { api } from "../lib/api";
import { isFirstRunDismissed, setFirstRunDismissed } from "../lib/firstRunStorage";
import { hoverLift, overlayTransition, panelSpring, stagedListItem, tapPress } from "../lib/motion";
import { isNudgeDismissed, clearNudgeDismissed } from "../lib/guidedFlowStorage";
import { UI_THEMES, getThemeDefinition } from "../lib/themeMeta";
import type {
  DetectedLibraryPaths,
  HomeOverview,
  LibrarySettings,
  Screen,
  UserView,
  WatchListFilter,
} from "../lib/types";
import {
  allowedHomeModules,
  HOME_DENSITY_OPTIONS,
  HOME_MODULE_LABELS,
  HOME_MODULE_ORDER,
  buildHeroState,
  defaultHomePrefs,
  describeHomeModule,
  formatHomeTime,
  formatTimestamp,
  getHomeGreeting,
  normalizeHomePrefs,
  readHomePrefs,
  saveHomePrefs,
  type HomeDisplayPrefs,
  type HomeHeroFocus,
  type HomeModuleId,
} from "./homeDisplay";

interface HomeScreenProps {
  refreshVersion: number;
  settings: LibrarySettings | null;
  onSettingsChange: (settings: LibrarySettings) => Promise<void>;
  onNavigate: (screen: Screen) => void;
  onNavigateWithParams: (
    screen: Screen,
    mode?: "watching" | "setup" | "attention" | "reminders" | "tracked" | "review",
    filter?: WatchListFilter,
  ) => void;
  onScan: () => Promise<void>;
  isScanning: boolean;
  userView: UserView;
}

export function HomeScreen({
  refreshVersion,
  settings,
  onSettingsChange,
  onNavigate,
  onScan,
  isScanning,
  userView,
}: HomeScreenProps) {
  const [overview, setOverview] = useState<HomeOverview | null>(null);
  const [detectedPaths, setDetectedPaths] = useState<DetectedLibraryPaths | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  // UX plan U5: the welcome flow resolves once, right after settings load.
  const [firstRunState, setFirstRunState] = useState<"pending" | "active" | "done">("pending");
  const [customizing, setCustomizing] = useState(false);
  const [displayPrefs, setDisplayPrefs] = useState<HomeDisplayPrefs>(() =>
    readHomePrefs(userView),
  );
  const { theme, density, setTheme, setDensity } = useUiPreferences();
  const reducedMotion = useReducedMotion();
  const activeTheme = getThemeDefinition(theme);
  const ambientHero = displayPrefs.ambientMotion && !reducedMotion;

  useEffect(() => {
    void api.getHomeOverview().then(setOverview);
  }, [refreshVersion]);

  useEffect(() => {
    void api.detectDefaultLibraryPaths().then(setDetectedPaths);
  }, []);

  useEffect(() => {
    // Resolve exactly once, as soon as real settings arrive: returning users
    // (any folder linked, or previously dismissed) never see the welcome.
    if (firstRunState !== "pending" || settings === null) {
      return;
    }
    const unconfigured = !(
      settings.modsPath || settings.trayPath || settings.downloadsPath
    );
    setFirstRunState(
      isFirstRunDismissed() || !unconfigured ? "done" : "active",
    );
  }, [firstRunState, settings]);

  useEffect(() => {
    setDisplayPrefs(readHomePrefs(userView));
  }, [userView]);

  useEffect(() => {
    saveHomePrefs(userView, displayPrefs);
  }, [displayPrefs, userView]);

  async function chooseFolder(kind: "modsPath" | "trayPath" | "downloadsPath") {
    const title =
      kind === "modsPath"
        ? "Choose your Sims Mods folder"
        : kind === "trayPath"
          ? "Choose your Sims Tray folder"
          : "Choose your Downloads folder";
    const picked = await api.pickFolder(title);
    if (!picked || !settings) {
      return;
    }

    setIsSaving(true);
    try {
      await onSettingsChange({ ...settings, [kind]: picked });
    } finally {
      setIsSaving(false);
    }
  }

  async function applyDetectedPaths() {
    if (!detectedPaths || !settings) {
      return;
    }

    setIsSaving(true);
    try {
      await onSettingsChange({
        modsPath: detectedPaths.modsPath ?? settings.modsPath,
        trayPath: detectedPaths.trayPath ?? settings.trayPath,
        downloadsPath: detectedPaths.downloadsPath ?? settings.downloadsPath,
        downloadRejectFolder: settings.downloadRejectFolder,
      });
    } finally {
      setIsSaving(false);
    }
  }

  function dismissFirstRun() {
    setFirstRunDismissed();
    setFirstRunState("done");
  }

  async function chooseFirstMissingFolder() {
    if (!settings) {
      return;
    }
    if (!settings.modsPath) {
      await chooseFolder("modsPath");
      return;
    }
    if (!settings.trayPath) {
      await chooseFolder("trayPath");
      return;
    }
    if (!settings.downloadsPath) {
      await chooseFolder("downloadsPath");
    }
  }

  function updateDisplayPrefs(next: Partial<HomeDisplayPrefs>) {
    setDisplayPrefs((current) => normalizeHomePrefs({ ...current, ...next }, userView));
  }

  function setModuleVisible(moduleId: HomeModuleId, visible: boolean) {
    setDisplayPrefs((current) => {
      const nextVisible = { ...current.visibleModules, [moduleId]: visible };
      if (!visible && Object.values(nextVisible).filter(Boolean).length === 0) {
        return current;
      }
      return { ...current, visibleModules: nextVisible };
    });
  }

  const now = new Date();
  const greeting = getHomeGreeting(now);
  const canScan = Boolean(settings?.modsPath || settings?.trayPath);
  const sourceCount =
    Number(Boolean(settings?.modsPath)) +
    Number(Boolean(settings?.trayPath)) +
    Number(Boolean(settings?.downloadsPath));
  const hasDetectedPathSuggestion = Boolean(
    detectedPaths &&
      ((!settings?.modsPath && detectedPaths.modsPath) ||
        (!settings?.trayPath && detectedPaths.trayPath) ||
        (!settings?.downloadsPath && detectedPaths.downloadsPath)),
  );
  const totalAttentionCount =
    (overview?.downloadsCount ?? 0) +
    (overview?.reviewCount ?? 0) +
    (overview?.exactUpdateItems ?? 0) +
    (overview?.checkFailedWatchItems ?? 0) +
    (overview?.watchSetupItems ?? 0);
  const totalWatchCount =
    (overview?.exactUpdateItems ?? 0) +
    (overview?.possibleUpdateItems ?? 0) +
    (overview?.checkFailedWatchItems ?? 0) +
    (overview?.unknownWatchItems ?? 0) +
    (overview?.watchReviewItems ?? 0) +
    (overview?.watchSetupItems ?? 0);
  const calmDetails = userView === "beginner";
  const denseDetails = userView === "power";
  const allowedModules = allowedHomeModules(userView);
  const heroState = buildHeroState({
    focus: displayPrefs.focus,
    overview,
    userView,
    sourceCount,
    totalWatchCount,
    totalAttentionCount,
  });
  const visibleModules = HOME_MODULE_ORDER.filter(
    (moduleId) => displayPrefs.visibleModules[moduleId],
  ).filter((moduleId) => allowedModules.includes(moduleId));
  const moduleBands = buildModuleBands(userView, visibleModules);
  const emphasizedModuleId: HomeModuleId =
    displayPrefs.focus === "setup" ? "folders" : displayPrefs.focus;
  const watchSetupLabel = userView === "beginner" ? "Needs source" : "Needs source";
  const watchFollowupLabel = userView === "beginner" ? "Reminder only" : "Reminder only";

  // UX plan U6a: snapshot rows are objects so each row carries its own
  // next-action destination (status+action rule, U1b).
  const snapshotRows: Array<{
    label: string;
    value: string;
    note: string;
    nav?: Screen;
  }> = [
    {
      label: "New Stuff",
      value: (overview?.downloadsCount ?? 0).toLocaleString(),
      note: "Fresh downloads still waiting for a safe pass.",
      nav: "downloads",
    },
    {
      label: "Needs review",
      value: (overview?.reviewCount ?? 0).toLocaleString(),
      note: "Files that still need a human check.",
      nav: "review",
    },
    {
      label: "Update may be available",
      value: (overview?.exactUpdateItems ?? 0).toLocaleString(),
      note: "Tracked pages with stronger evidence that a newer release may exist.",
      nav: "updates",
    },
    ...(denseDetails
      ? [
          {
            label: "Pages to set",
            value: (overview?.watchSetupItems ?? 0).toLocaleString(),
            note: "Installed files that still need one saved page.",
            nav: "updates" as const,
          },
        ]
      : []),
  ];

  // UX plan U6a: health rows link to the surface where each fact is handled.
  const healthRows: Array<{ label: string; value: string; nav?: Screen }> = [
    { label: "Scan state", value: overview?.scanNeedsRefresh ? "Needs refresh" : "Current" },
    { label: "Safety mode", value: overview?.readOnlyMode ? "Read-only on" : "Read-only off" },
    { label: "Risky files", value: (overview?.unsafeCount ?? 0).toLocaleString(), nav: "review" },
    { label: "Duplicates", value: (overview?.duplicatesCount ?? 0).toLocaleString(), nav: "duplicates" },
    ...(denseDetails
      ? [
          {
            label: userView === "power" ? "Script mods" : "Scripts",
            value: (overview?.scriptModsCount ?? 0).toLocaleString(),
          },
        ]
      : []),
  ];

  // UX plan U6a: watch rows are one-click entries into the Updates workbench.
  const watchRows: Array<{ label: string; value: string; note: string }> = [
    { label: "Update may be available", value: (overview?.exactUpdateItems ?? 0).toLocaleString(), note: "Pages with stronger evidence that a newer release may exist." },
    { label: "Possible updates", value: (overview?.possibleUpdateItems ?? 0).toLocaleString(), note: "Pages that changed but still need a little caution." },
    { label: "Could not check", value: (overview?.checkFailedWatchItems ?? 0).toLocaleString(), note: "Watched checks that could not finish." },
    { label: watchSetupLabel, value: (overview?.watchSetupItems ?? 0).toLocaleString(), note: "Installed items that still need one saved update page first." },
    ...(!calmDetails
      ? [{ label: watchFollowupLabel, value: (overview?.watchReviewItems ?? 0).toLocaleString(), note: "Saved reminder pages and provider-limited sources that still need a human follow-up." }]
      : []),
    ...(denseDetails
      ? [{ label: "Unclear results", value: (overview?.unknownWatchItems ?? 0).toLocaleString(), note: "Saved pages that still do not give a clean answer." }]
      : []),
  ];

  const libraryRows = [
    ["Indexed files", (overview?.totalFiles ?? 0).toLocaleString()],
    ["Mods", (overview?.modsCount ?? 0).toLocaleString()],
    ["Tray", (overview?.trayCount ?? 0).toLocaleString()],
    ["Creators", (overview?.creatorCount ?? 0).toLocaleString()],
    ...(!calmDetails ? [["Bundles", (overview?.bundlesCount ?? 0).toLocaleString()]] : []),
  ] as const;

  const statusChips = [
    [overview?.scanNeedsRefresh ? "Scan needs refresh" : "Scan current", overview?.scanNeedsRefresh ? "warn" : "good"],
    [`${sourceCount}/3 folders ready`, sourceCount < 3 ? "warn" : "good"],
    [`${overview?.unsafeCount ?? 0} risky`, (overview?.unsafeCount ?? 0) > 0 ? "danger" : "good"],
    [`${totalWatchCount} watched`, (overview?.exactUpdateItems ?? 0) > 0 || (overview?.watchSetupItems ?? 0) > 0 ? "warn" : "neutral"],
  ] as const;

  const libraryConfigured = sourceCount >= 2;
  const reviewQueueCount =
    (overview?.downloadsCount ?? 0) +
    (overview?.reviewCount ?? 0) +
    (overview?.duplicatesCount ?? 0) +
    totalWatchCount;
  const safetyRows = [
    [
      libraryConfigured ? "Library configured" : "Library not configured",
      `${sourceCount}/3 folders ready`,
      libraryConfigured
        ? "Scans have enough roots to build a useful picture."
        : "Choose folders first so the rest of the app knows where to look.",
      libraryConfigured ? "good" : "warn",
    ],
    [
      "Last scan",
      formatTimestamp(overview?.lastScanAt),
      overview?.scanNeedsRefresh
        ? "Refresh before treating old facts as current."
        : "Current enough for review and preview work.",
      overview?.scanNeedsRefresh ? "warn" : "good",
    ],
    [
      "Review queues",
      reviewQueueCount.toLocaleString(),
      "Inbox, Review, Duplicates, and Updates are where human checks happen before organizing.",
      reviewQueueCount > 0 ? "warn" : "good",
    ],
    [
      "Preview-only status",
      "No files changed",
      "Organize can save draft previews; Apply, backup, and Restore stay blocked.",
      "neutral",
    ],
  ] as const;
  const blockedActionRows = [
    ["Apply not ready yet", "Draft previews are identity/provenance records, not permission to move files."],
    ["Restore not ready yet", "Restore needs a backend run log and restore map before any button appears."],
    ["Preview only", "No files changed from Home, Inbox, or Organize preview screens."],
  ] as const;
  const evidenceRows = [
    ["Exact match", "Backend facts that match directly, such as stable hashes or stored metadata."],
    ["Evidence-backed cue", "Strong signals that can guide review but still avoid mutation promises."],
    ["Heuristic hint", "Useful weak clues, never treated as proof by themselves."],
    ["Manual review needed", "The app is telling you a human decision is still required."],
    ["Not supported yet", "Real Apply, Restore, and file-changing workflows are intentionally blocked."],
  ] as const;
  const journeySteps: Array<{
    label: string;
    note: string;
    actionLabel: string;
    onSelect: () => void | Promise<void>;
    disabled?: boolean;
  }> = [
    {
      label: "Scan Library",
      note: canScan
        ? "Refresh the facts SimSuite uses before review and preview work."
        : "Choose folders first so the scan has a safe scope.",
      actionLabel: canScan ? "Scan Library" : "Choose folders",
      onSelect: canScan ? onScan : () => onNavigate("settings"),
      disabled: canScan && isScanning,
    },
    {
      label: "Check New Stuff",
      note: "Check new downloads before they become part of your library story.",
      actionLabel: "Check New Stuff",
      onSelect: () => onNavigate("downloads"),
    },
    {
      label: "Check Duplicates",
      note: "Compare evidence without removal, deletion, or replacement claims.",
      actionLabel: "Check Duplicates",
      onSelect: () => onNavigate("duplicates"),
    },
    {
      label: "Review Updates",
      note: "Separate stronger update leads from reminders and pages that need caution.",
      actionLabel: "Review Updates",
      onSelect: () => onNavigate("updates"),
    },
    {
      label: "Plan a Tidy-Up",
      note: "Generate a preview-only draft plan after the review queues make sense.",
      actionLabel: "Plan a Tidy-Up",
      onSelect: () => onNavigate("organize"),
    },
  ];

  // UX plan U6a: the hero carries exactly one next action.
  const heroAction = (() => {
    if (!canScan) {
      return { label: "Choose folders", run: () => onNavigate("settings") };
    }
    if (!overview?.lastScanAt) {
      return { label: "Scan Library", run: () => void onScan() };
    }
    const newCount = overview?.downloadsCount ?? 0;
    if (newCount > 0) {
      return {
        label: `Check New Stuff (${newCount})`,
        run: () => onNavigate("downloads"),
      };
    }
    const updateLeads =
      (overview?.exactUpdateItems ?? 0) + (overview?.possibleUpdateItems ?? 0);
    if (updateLeads > 0) {
      return {
        label: `Review Updates (${updateLeads})`,
        run: () => onNavigate("updates"),
      };
    }
    const attentionCount =
      (overview?.reviewCount ?? 0) +
      (overview?.duplicatesCount ?? 0) +
      (overview?.unsafeCount ?? 0);
    if (attentionCount > 0) {
      return {
        label: `Check Needs review (${attentionCount})`,
        run: () => onNavigate("review"),
      };
    }
    return { label: "Open Health", run: () => onNavigate("health") };
  })();

  return (
    <div className={`screen-shell home-hub-screen home-hub-view-${userView}`}>
      <div className="home-hub-shell">
        <m.header className="home-hub-topbar" {...stagedListItem(0)}>
          <div className="home-hub-intro">
            <span className="section-label">
              <Sparkles size={14} strokeWidth={2} />
              Home
            </span>
            <div>
              <h1>{greeting}</h1>
              <p className="workspace-toolbar-copy">
                {userView === "beginner"
                  ? "A calm, easy read of your mod setup before you dive into the game."
                  : userView === "power"
                    ? "Your personal landing page for library health, watch status, and setup truth."
                    : "A steady overview of system health without turning the page into a dashboard wall."}
              </p>
            </div>
          </div>

          <div className="home-hub-actions">
            <span className="ghost-chip"><Palette size={12} strokeWidth={2} />{activeTheme.label}</span>
            <span className="ghost-chip">{formatHomeTime(now)}</span>
            {userView !== "beginner" && (
              <m.button type="button" className="secondary-action" onClick={() => setCustomizing(true)} whileHover={hoverLift} whileTap={tapPress}>
                <SlidersHorizontal size={14} strokeWidth={2} />
                Customize Home
              </m.button>
            )}
            <m.button type="button" className="primary-action" onClick={() => void onScan()} disabled={!canScan || isScanning} whileHover={!canScan || isScanning ? undefined : hoverLift} whileTap={!canScan || isScanning ? undefined : tapPress}>
              <ScanSearch size={14} strokeWidth={2} />
              {isScanning ? "Scanning..." : "Scan"}
            </m.button>
          </div>
        </m.header>

        {firstRunState === "active" ? (
          <FirstRunFlow
            detectedPaths={detectedPaths}
            isScanning={isScanning}
            scanReady={Boolean(overview?.lastScanAt)}
            onDetect={() => {
              void api.detectDefaultLibraryPaths().then(setDetectedPaths);
            }}
            onApplyDetected={() => void applyDetectedPaths()}
            onScan={() => void onScan()}
            onSkip={dismissFirstRun}
            onFinish={dismissFirstRun}
          />
        ) : null}

        <m.section
          className={`home-hero home-hero-${heroState.tone}`}
          data-atmosphere={ambientHero ? "ambient" : "still"}
          {...stagedListItem(1)}
        >
          <div className="home-hero-surface" aria-hidden="true">
            <span className="home-hero-gridwash" />
            <span className="home-hero-ridge" />
            <m.span
              className="home-hero-aura home-hero-aura-a"
              initial={false}
              animate={
                ambientHero
                  ? {
                      x: [-10, 12, -8, -10],
                      y: [0, 10, -6, 0],
                      opacity: [0.18, 0.38, 0.24, 0.18],
                      scale: [1, 1.04, 0.98, 1],
                    }
                  : { x: 0, y: 0, opacity: 0.12, scale: 0.98 }
              }
              transition={
                ambientHero
                  ? { duration: 18, repeat: Number.POSITIVE_INFINITY, ease: "easeInOut" }
                  : { duration: 0.24, ease: "easeOut" }
              }
            />
            <m.span
              className="home-hero-aura home-hero-aura-b"
              initial={false}
              animate={
                ambientHero
                  ? {
                      x: [8, -12, 6, 8],
                      y: [0, -12, 8, 0],
                      opacity: [0.14, 0.3, 0.2, 0.14],
                      scale: [1, 0.96, 1.03, 1],
                    }
                  : { x: 0, y: 0, opacity: 0.1, scale: 0.96 }
              }
              transition={
                ambientHero
                  ? { duration: 22, repeat: Number.POSITIVE_INFINITY, ease: "easeInOut" }
                  : { duration: 0.24, ease: "easeOut" }
              }
            />
            <m.span
              className="home-hero-pulse"
              initial={false}
              animate={
                ambientHero
                  ? {
                      opacity: [0.16, 0.34, 0.16],
                      scale: [0.98, 1.05, 0.98],
                    }
                  : { opacity: 0, scale: 0.98 }
              }
              transition={
                ambientHero
                  ? { duration: 14, repeat: Number.POSITIVE_INFINITY, ease: "easeInOut" }
                  : { duration: 0.24, ease: "easeOut" }
              }
            />
            <m.span
              className="home-hero-trace"
              initial={false}
              animate={
                ambientHero
                  ? {
                      x: ["-6%", "10%", "-2%", "-6%"],
                      opacity: [0.14, 0.44, 0.18, 0.14],
                    }
                  : { x: "0%", opacity: 0 }
              }
              transition={
                ambientHero
                  ? { duration: 12, repeat: Number.POSITIVE_INFINITY, ease: "easeInOut" }
                  : { duration: 0.24, ease: "easeOut" }
              }
            />
          </div>

          <div className="home-hero-copy">
            <h2>{heroState.title}</h2>
            <p className="home-hero-summary">{heroState.summary}</p>
            <button
              type="button"
              className="primary-action home-hero-action"
              onClick={() => heroAction.run()}
            >
              {heroAction.label}
            </button>
            <div className="health-chip-group home-hero-chip-row">
              {statusChips.slice(0, denseDetails ? statusChips.length : 3).map(([label, tone]) => (
                <span key={label} className={`health-chip ${tone === "good" ? "is-good" : tone === "warn" ? "is-warn" : tone === "danger" ? "is-danger" : ""}`}>
                  <span className="health-chip-dot"></span>
                  {label}
                </span>
              ))}
            </div>
            <p className="home-hero-footnote">{heroState.footnote}</p>
          </div>

          <div className="home-hero-metrics">
            {heroState.metrics.map((metric) => (
              <div key={metric.label} className="home-hero-metric">
                <span>{metric.label}</span>
                <strong>{metric.value}</strong>
                <small>{metric.note}</small>
              </div>
            ))}
          </div>
        </m.section>

        <m.section className="panel-card home-phase0-guide" {...stagedListItem(2)}>
          <div className="panel-heading home-phase0-guide-heading">
            <div>
              <span className="section-label">
                <ShieldCheck size={14} strokeWidth={2} />
                Start here
              </span>
              <h2>Scan, review, then create a preview</h2>
              <p className="workspace-toolbar-copy">
                Home now shows what SimSuite knows, what it only suspects, and what stays blocked before any file-changing workflow exists.
              </p>
            </div>
            <span className="ghost-chip">Preview only</span>
          </div>

          <div className="home-phase0-grid">
            <div className="home-journey-card-stack" aria-label="SimSuite journey">
              {journeySteps.map((step, index) => (
                <button
                  key={step.label}
                  type="button"
                  className="home-journey-card"
                  onClick={() => void step.onSelect()}
                  disabled={step.disabled}
                >
                  <span className="home-journey-step">{index + 1}</span>
                  <span className="home-journey-copy">
                    <strong>{step.label}</strong>
                    <small>{step.note}</small>
                  </span>
                  <span className="ghost-chip home-journey-action">{step.actionLabel}</span>
                </button>
              ))}
            </div>

            <div className="home-status-card" aria-label="Home safety and status">
              <div className="home-status-card-heading">
                <strong>What SimSuite knows</strong>
                <span>Safety/status panel</span>
              </div>
              <div className="home-fact-list">
                {safetyRows.map(([label, value, note, tone]) => (
                  <HomeStatusRow key={label} label={label} value={value} note={note} tone={tone} />
                ))}
              </div>
            </div>
          </div>

          <details className="home-safety-ledger">
            <summary>
              <strong>
                SimSuite never changes files without showing you exactly what
                will happen first.
              </strong>
              <span className="home-safety-ledger-toggle">
                Show what stays blocked
              </span>
            </summary>
            <div className="home-evidence-strip" aria-label="Evidence labels">
              {evidenceRows.map(([label, note]) => (
                <span key={label} className="home-evidence-pill" title={note}>
                  <strong>{label}</strong>
                  <small>{note}</small>
                </span>
              ))}
            </div>
            <div className="home-blocked-actions" aria-label="Locked future actions">
              {blockedActionRows.map(([label, note]) => (
                <span key={label} className="home-blocked-action">
                  <strong>{label}</strong>
                  <small>{note}</small>
                </span>
              ))}
            </div>
          </details>
        </m.section>

        {userView === "beginner" &&
        (overview?.downloadsCount ?? 0) > 0 ? (
          <div
            className="casual-home-cta-card"
            role="button"
            tabIndex={0}
            onClick={() => {
              clearNudgeDismissed();
              onNavigate("downloads");
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                clearNudgeDismissed();
                onNavigate("downloads");
              }
            }}
          >
            <div className="casual-home-cta-icon">
              <svg viewBox="0 0 24 24" fill="none" strokeWidth="1.8">
                <polyline points="22 12 16 12 14 15 10 15 8 12 2 12" />
                <path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
              </svg>
            </div>
            <div className="casual-home-cta-text">
              <p className="casual-home-cta-headline">
                You have{" "}
                {(overview?.downloadsCount ?? 0)}{" "}
                item
                {(overview?.downloadsCount ?? 0) !== 1
                  ? "s"
                  : ""}{" "}
                waiting in Downloads
              </p>
              <p className="casual-home-cta-sub">
                Review them before they get added to your game
              </p>
            </div>
            <div className="casual-home-cta-arrow">
              <svg viewBox="0 0 24 24" fill="none" strokeWidth="2">
                <line x1="5" y1="12" x2="19" y2="12" />
                <polyline points="12 5 19 12 12 19" />
              </svg>
            </div>
          </div>
        ) : null}

        <div className="home-module-stack">
          {userView === "beginner" ? (
            <div className="home-module-band home-module-band-1">
              {visibleModules
                .filter((moduleId) => moduleId !== "health")
                .map((moduleId) => (
                  <CasualCollapsedModuleBand
                    key={moduleId}
                    moduleId={moduleId}
                    overview={overview}
                    sourceCount={sourceCount}
                    onNavigate={onNavigate}
                    reducedMotion={Boolean(reducedMotion)}
                    emphasized={moduleId === emphasizedModuleId}
                  />
                ))}
            </div>
          ) : (
            moduleBands.map((band, bandIndex) => (
              <div
                key={`band-${bandIndex + 1}`}
                className={`home-module-band home-module-band-${bandIndex + 1}`}
              >
                {band.map((moduleId) => {
                  if (moduleId === "snapshot") {
                    return (
                      <HomeModuleCard
                        key={moduleId}
                        index={2}
                        moduleId={moduleId}
                        label="Today snapshot"
                        title="What is active right now"
                        icon={<Activity size={14} strokeWidth={2} />}
                      >
                        {snapshotRows.map((row) => (
                          <HomeGlanceRow
                            key={row.label}
                            label={row.label}
                            value={row.value}
                            note={calmDetails ? undefined : row.note}
                            onSelect={row.nav ? () => onNavigate(row.nav!) : undefined}
                          />
                        ))}
                      </HomeModuleCard>
                    );
                  }

                  if (moduleId === "health") {
                    return (
                      <HomeModuleCard
                        key={moduleId}
                        index={3}
                        moduleId={moduleId}
                        label="System health"
                        title="Current system truth"
                        icon={<ShieldCheck size={14} strokeWidth={2} />}
                        priority={moduleId === emphasizedModuleId}
                      >
                        <div className="health-chip-group">
                          <span
                            className={`health-chip ${
                              overview?.scanNeedsRefresh ? "is-warn" : "is-good"
                            }`}
                          >
                            <span className="health-chip-dot"></span>
                            {overview?.scanNeedsRefresh ? "Refresh scan" : "Scan current"}
                          </span>
                          <span
                            className={`health-chip ${
                              (overview?.unsafeCount ?? 0) > 0 ? "is-danger" : "is-good"
                            }`}
                          >
                            <span className="health-chip-dot"></span>
                            {(overview?.unsafeCount ?? 0) > 0
                              ? "Needs care"
                              : "No active risks"}
                          </span>
                        </div>
                        <div className="home-fact-list">
                          {healthRows.map((row) => (
                            <HomeFactRow
                              key={row.label}
                              label={row.label}
                              value={row.value}
                              onSelect={row.nav ? () => onNavigate(row.nav!) : undefined}
                            />
                          ))}
                        </div>
                      </HomeModuleCard>
                    );
                  }

                  if (moduleId === "watch") {
                    return (
                      <HomeModuleCard
                        key={moduleId}
                        index={4}
                        moduleId={moduleId}
                        label="Update watch"
                        title="Updates workflow summary"
                        icon={<RefreshCw size={14} strokeWidth={2} />}
                        priority={moduleId === emphasizedModuleId}
                      >
                        {watchRows.map((row) => (
                          <HomeGlanceRow
                            key={row.label}
                            label={row.label}
                            value={row.value}
                            note={calmDetails ? undefined : row.note}
                            onSelect={() => onNavigate("updates")}
                          />
                        ))}
                      </HomeModuleCard>
                    );
                  }

                  if (moduleId === "folders") {
                    return (
                      <HomeModuleCard
                        key={moduleId}
                        index={5}
                        moduleId={moduleId}
                        label="Folders"
                        title={
                          sourceCount < 3
                            ? "Finish setup gently"
                            : "Library roots are linked"
                        }
                        icon={<FolderOpen size={14} strokeWidth={2} />}
                        badge={`${sourceCount}/3 ready`}
                        extraClass="home-folders-module"
                        priority={moduleId === emphasizedModuleId}
                      >
                        <div className="home-folder-list">
                          <HomeFolderRow
                            label="Mods"
                            path={settings?.modsPath}
                            onChoose={() => void chooseFolder("modsPath")}
                            disabled={isSaving}
                          />
                          <HomeFolderRow
                            label="Tray"
                            path={settings?.trayPath}
                            onChoose={() => void chooseFolder("trayPath")}
                            disabled={isSaving}
                          />
                          <HomeFolderRow
                            label="Downloads"
                            path={settings?.downloadsPath}
                            onChoose={() => void chooseFolder("downloadsPath")}
                            disabled={isSaving}
                          />
                        </div>
                        <div className="home-folder-actions">
                          {sourceCount < 3 ? (
                            <button
                              type="button"
                              className="secondary-action"
                              onClick={() => void chooseFirstMissingFolder()}
                              disabled={isSaving}
                            >
                              <FolderOpen size={14} strokeWidth={2} />
                              Choose next folder
                            </button>
                          ) : null}
                          {hasDetectedPathSuggestion ? (
                            <button
                              type="button"
                              className="secondary-action"
                              onClick={() => void applyDetectedPaths()}
                              disabled={isSaving}
                            >
                              <FolderCog size={14} strokeWidth={2} />
                              Use detected folders
                            </button>
                          ) : null}
                        </div>
                        <p className="home-module-note">
                          {sourceCount < 3
                            ? "Once the missing folders are linked, scans and inbox checks can stay calm and reliable."
                            : "These roots are ready, so SimSuite can keep using one steady desktop flow."}
                        </p>
                      </HomeModuleCard>
                    );
                  }

                  return (
                    <HomeModuleCard
                      key={moduleId}
                      index={6}
                      moduleId={moduleId}
                      label="Library facts"
                      title={
                        userView === "power"
                          ? "Receipts at a glance"
                          : "The shape of the library"
                      }
                      icon={<LibraryBig size={14} strokeWidth={2} />}
                    >
                      <div className="summary-matrix home-library-matrix">
                        {libraryRows.map(([label, value]) => (
                          <div key={label} className="summary-stat home-library-stat">
                            <span>{label}</span>
                            <strong>{value}</strong>
                          </div>
                        ))}
                      </div>
                      <div className="home-fact-list">
                        <HomeFactRow
                          label="Last scan"
                          value={formatTimestamp(overview?.lastScanAt)}
                        />
                        <HomeFactRow label="Theme" value={activeTheme.label} />
                      </div>
                    </HomeModuleCard>
                  );
                })}
              </div>
            ))
          )}
        </div>
      </div>

      <AnimatePresence>
        {customizing ? (
          <m.div className="workbench-sheet-shell" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={overlayTransition} onClick={() => setCustomizing(false)}>
            <m.aside className="workbench-sheet home-customize-sheet" role="dialog" aria-modal="true" aria-labelledby="home-customize-title" initial={{ opacity: 0, x: 52 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 58 }} transition={panelSpring} onClick={(event) => event.stopPropagation()}>
              <div className="workbench-sheet-header">
                <div>
                  <p className="eyebrow">Customize Home</p>
                  <h2 id="home-customize-title">Make this page feel more like yours</h2>
                  <p className="workbench-sheet-copy">Pick the parts that matter most to you here. Your app view still decides how much detail SimSuite shows overall.</p>
                </div>
                <button type="button" className="workspace-toggle" onClick={() => setCustomizing(false)} aria-label="Close Customize Home">
                  <X size={14} strokeWidth={2} />
                </button>
              </div>

              <div className="workbench-sheet-body">
                <HomeCustomSection label="Hero focus" copy="Choose what the main panel puts front and center." icon={<Sparkles size={14} strokeWidth={2} />}>
                  <SegmentPicker<HomeHeroFocus> options={[["health", "Library health"], ["watch", "Update watch"], ["setup", "Folder setup"]]} value={displayPrefs.focus} onChange={(value) => updateDisplayPrefs({ focus: value })} />
                </HomeCustomSection>

                <HomeCustomSection label="Show on Home" copy="Keep only the parts you want to glance at here." icon={<SlidersHorizontal size={14} strokeWidth={2} />}>
                  <div className="home-toggle-grid">
                    {allowedModules.map((moduleId) => (
                      <m.button key={moduleId} type="button" className={`home-toggle-card ${displayPrefs.visibleModules[moduleId] ? "is-active" : ""}`} onClick={() => setModuleVisible(moduleId, !displayPrefs.visibleModules[moduleId])} whileHover={hoverLift} whileTap={tapPress}>
                        <span className="home-toggle-check" aria-hidden="true">{displayPrefs.visibleModules[moduleId] ? <Check size={12} strokeWidth={2.4} /> : null}</span>
                        <div className="home-toggle-copy">
                          <strong>{HOME_MODULE_LABELS[moduleId]}</strong>
                          <span>{describeHomeModule(moduleId)}</span>
                        </div>
                      </m.button>
                    ))}
                  </div>
                </HomeCustomSection>

                <HomeCustomSection label="Theme and spacing" copy="Personalize the color mood and how airy the page feels." icon={<Palette size={14} strokeWidth={2} />}>
                  <div className="theme-strip home-theme-strip">
                    {UI_THEMES.map((item) => (
                      <m.button key={item.id} type="button" className={`theme-chip ${theme === item.id ? "is-active" : ""}`} onClick={() => setTheme(item.id)} whileHover={hoverLift} whileTap={tapPress} title={`${item.label}: ${item.hint}`}>
                        <div className="theme-chip-swatches" aria-hidden="true">
                          {item.swatch.map((value) => <span key={value} className="theme-chip-swatch" style={{ background: value }} />)}
                        </div>
                        <div className="theme-chip-copy">
                          <strong>{item.label}</strong>
                          <span>{item.mood}</span>
                        </div>
                      </m.button>
                    ))}
                  </div>
                  <SegmentPicker options={HOME_DENSITY_OPTIONS.map((option) => [option.id, option.label])} value={density} onChange={setDensity} />
                </HomeCustomSection>

                <HomeCustomSection label="Atmosphere" copy="Still keeps the hero settled. Ambient adds a soft drift and light sweep." icon={<RefreshCw size={14} strokeWidth={2} />}>
                  <SegmentPicker options={[["still", "Still"], ["ambient", "Ambient"]]} value={displayPrefs.ambientMotion ? "ambient" : "still"} onChange={(value) => updateDisplayPrefs({ ambientMotion: value === "ambient" })} />
                </HomeCustomSection>
              </div>

              <div className="workbench-sheet-footer">
                <button type="button" className="secondary-action" onClick={() => setDisplayPrefs(defaultHomePrefs(userView))}>Reset Home</button>
                <button type="button" className="primary-action" onClick={() => setCustomizing(false)}>Done</button>
              </div>
            </m.aside>
          </m.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

function HomeModuleCard({
  children,
  index,
  moduleId,
  label,
  title,
  icon,
  badge,
  extraClass,
  priority = false,
}: {
  children: ReactNode;
  index: number;
  moduleId: HomeModuleId;
  label: string;
  title: string;
  icon: ReactNode;
  badge?: string;
  extraClass?: string;
  priority?: boolean;
}) {
  return (
    <m.section
      className={`panel-card home-module-card home-module-card-${moduleId}${
        extraClass ? ` ${extraClass}` : ""
      }${priority ? " is-priority" : ""}`}
      {...stagedListItem(index)}
    >
      <div className="panel-heading home-module-heading">
        <div style={{ display: "grid", gap: "0.32rem" }}>
          <span className="section-label">{icon}{label}</span>
          <h2>{title}</h2>
        </div>
        <div className="home-module-heading-meta">
          {priority ? <span className="home-priority-chip">Focus</span> : null}
          {badge ? <span className="ghost-chip">{badge}</span> : null}
        </div>
      </div>
      {children}
    </m.section>
  );
}

function HomeCustomSection({ children, label, copy, icon }: { children: ReactNode; label: string; copy: string; icon: ReactNode }) {
  return (
    <section className="home-custom-section">
      <div className="home-custom-section-heading">
        <span className="section-label">{icon}{label}</span>
        <p className="workspace-toolbar-copy">{copy}</p>
      </div>
      {children}
    </section>
  );
}

function SegmentPicker<T extends string>({ options, value, onChange }: { options: Array<readonly [T, string]>; value: T; onChange: (value: T) => void }) {
  return (
    <div className="segmented-control" role="tablist">
      {options.map(([id, label]) => (
        <m.button key={id} type="button" className={`segment-button ${value === id ? "is-active" : ""}`} onClick={() => onChange(id)} whileHover={hoverLift} whileTap={tapPress}>
          {label}
        </m.button>
      ))}
    </div>
  );
}

function HomeGlanceRow({
  label,
  value,
  note,
  onSelect,
}: {
  label: string;
  value: string;
  note?: string;
  onSelect?: () => void;
}) {
  const content = (
    <>
      <div className="home-glance-copy">
        <strong>{label}</strong>
        {note ? <span>{note}</span> : null}
      </div>
      <span className="ghost-chip home-value-chip">{value}</span>
    </>
  );
  if (onSelect) {
    return (
      <button
        type="button"
        className="home-glance-row is-link"
        onClick={onSelect}
      >
        {content}
      </button>
    );
  }
  return <div className="home-glance-row">{content}</div>;
}

function HomeFactRow({
  label,
  value,
  onSelect,
}: {
  label: string;
  value: string;
  onSelect?: () => void;
}) {
  const content = (
    <>
      <span>{label}</span>
      <strong>{value}</strong>
    </>
  );
  if (onSelect) {
    return (
      <button type="button" className="home-fact-row is-link" onClick={onSelect}>
        {content}
      </button>
    );
  }
  return <div className="home-fact-row">{content}</div>;
}

function HomeStatusRow({
  label,
  value,
  note,
  tone,
}: {
  label: string;
  value: string;
  note: string;
  tone: string;
}) {
  return (
    <div className={`home-status-row home-status-row-${tone}`}>
      <div className="home-status-row-copy">
        <strong>{label}</strong>
        <span>{note}</span>
      </div>
      <span className="ghost-chip home-value-chip">{value}</span>
    </div>
  );
}

function HomeFolderRow({ label, path, onChoose, disabled }: { label: string; path: string | null | undefined; onChoose: () => void; disabled: boolean }) {
  return (
    <div className={`home-folder-row ${path ? "is-ready" : "is-empty"}`}>
      <div className="home-folder-copy">
        <strong>{label}</strong>
        <span className="text-path">{path || "Not chosen yet"}</span>
      </div>
      <button type="button" className="secondary-action folder-action" onClick={onChoose} disabled={disabled}>
        <FolderOpen size={12} strokeWidth={2} />
        Choose
      </button>
    </div>
  );
}

function CasualCollapsedModuleBand({
  moduleId,
  overview,
  sourceCount,
  onNavigate,
  reducedMotion,
  emphasized = false,
}: {
  moduleId: HomeModuleId;
  overview: HomeOverview | null;
  sourceCount: number;
  onNavigate: (screen: Screen) => void;
  reducedMotion: boolean;
  emphasized?: boolean;
}) {
  const MODULE_META: Record<HomeModuleId, { label: string; icon: ReactNode; tone: "good" | "warn" | "danger" | "neutral" }> = {
    snapshot: {
      label: "Today snapshot",
      icon: <Activity size={14} strokeWidth={2} />,
      tone: (overview?.downloadsCount ?? 0) > 0 || (overview?.reviewCount ?? 0) > 0 ? "warn" : "good",
    },
    watch: {
      label: "Update watch",
      icon: <RefreshCw size={14} strokeWidth={2} />,
      tone: (overview?.exactUpdateItems ?? 0) > 0 ? "warn" : "good",
    },
    folders: {
      label: "Folders",
      icon: <FolderOpen size={14} strokeWidth={2} />,
      tone: sourceCount < 3 ? "warn" : "good",
    },
    library: {
      label: "My Mods",
      icon: <LibraryBig size={14} strokeWidth={2} />,
      tone: "neutral",
    },
    health: {
      label: "System health",
      icon: <ShieldCheck size={14} strokeWidth={2} />,
      tone: (overview?.unsafeCount ?? 0) > 0 ? "danger" : "good",
    },
  };

  const meta = MODULE_META[moduleId];
  if (!meta) return null;

  const summaries: Record<HomeModuleId, string> = {
    snapshot:
      (overview?.downloadsCount ?? 0) > 0
        ? `${overview?.downloadsCount} waiting`
        : (overview?.reviewCount ?? 0) > 0
          ? `${overview?.reviewCount} to review`
          : "All clear",
    watch:
      (overview?.exactUpdateItems ?? 0) > 0
        ? `${overview?.exactUpdateItems} update lead${(overview?.exactUpdateItems ?? 0) === 1 ? "" : "s"}`
        : (overview?.possibleUpdateItems ?? 0) > 0
          ? `${overview?.possibleUpdateItems} possible updates`
          : (overview?.checkFailedWatchItems ?? 0) > 0
            ? `${overview?.checkFailedWatchItems} could not check`
          : (overview?.unknownWatchItems ?? 0) > 0
            ? `${overview?.unknownWatchItems} unclear results`
            : (overview?.watchReviewItems ?? 0) > 0
              ? `${overview?.watchReviewItems} reminder-only`
              : (overview?.watchSetupItems ?? 0) > 0
                ? `${overview?.watchSetupItems} need a source`
                : "Nothing flagged",
    folders: `${sourceCount}/3 folders ready`,
    library: overview
      ? `${overview.totalFiles?.toLocaleString() ?? 0} files indexed`
      : "Loading...",
    health: (overview?.unsafeCount ?? 0) > 0
      ? `${overview?.unsafeCount} risks need attention`
      : "No active risks",
  };

  const NAVIGATE_MAP: Record<HomeModuleId, Screen> = {
    snapshot: "downloads",
    watch: "updates",
    folders: "settings",
    library: "library",
    health: "home",
  };

  return (
    <m.div
      className={`casual-collapsed-module ${meta.tone !== "good" ? `is-tone-${meta.tone}` : ""}${emphasized ? " is-emphasis" : ""}`}
      role="button"
      tabIndex={0}
      onClick={() => onNavigate(NAVIGATE_MAP[moduleId])}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          onNavigate(NAVIGATE_MAP[moduleId]);
        }
      }}
      whileHover={reducedMotion ? undefined : hoverLift}
      whileTap={reducedMotion ? undefined : tapPress}
      {...stagedListItem(2)}
    >
      <span className="casual-collapsed-module-icon">{meta.icon}</span>
      <span className="casual-collapsed-module-label">{meta.label}</span>
      <span className="casual-collapsed-module-summary">{summaries[moduleId]}</span>
      <span className="casual-collapsed-module-arrow">
        <svg viewBox="0 0 24 24" fill="none" strokeWidth="2">
          <line x1="5" y1="12" x2="19" y2="12" />
          <polyline points="12 5 19 12 12 19" />
        </svg>
      </span>
    </m.div>
  );
}

function buildModuleBands(
  userView: UserView,
  visibleModules: HomeModuleId[],
) {
  if (userView === "beginner") {
    return [visibleModules];
  }

  const preferredBands =
    userView === "power"
      ? [
          ["watch", "health"],
          ["snapshot", "folders"],
          ["library"],
        ]
      : [
          ["snapshot", "health"],
          ["watch", "folders"],
          ["library"],
        ];

  const remaining = new Set(visibleModules);
  const bands = preferredBands
    .map((band) => band.filter((moduleId) => remaining.has(moduleId as HomeModuleId)))
    .filter((band) => band.length > 0)
    .map((band) => {
      band.forEach((moduleId) => remaining.delete(moduleId as HomeModuleId));
      return band as HomeModuleId[];
    });

  if (remaining.size > 0) {
    bands.push(Array.from(remaining));
  }

  return bands;
}
