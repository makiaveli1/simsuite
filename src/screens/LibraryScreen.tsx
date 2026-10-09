import {
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { SkeletonLoader } from "../components/SkeletonLoader";
import { ExternalLink, Search, X, PanelLeftClose } from "lucide-react";
import { DockSectionStack } from "../components/DockSectionStack";
import { Workbench } from "../components/layout/Workbench";
import { WorkbenchStage } from "../components/layout/WorkbenchStage";
import { WorkbenchInspector } from "../components/layout/WorkbenchInspector";
import { useUiPreferences } from "../components/UiPreferencesContext";
import { api } from "../lib/api";
import {
  creatorConfidenceSuffix,
  friendlyTypeLabel,
} from "../lib/uiLanguage";
import type {
  CategoryOverrideInfo,
  CreatorLearningInfo,
  FileDetail,
  InstalledVersionSummary,
  LibraryFacets,
  LibraryFileRow,
  LibraryListResponse,
  Screen,
  UserView,
  VersionConfidence,
  WatchListFilter,
  LibrarySummary,
  LibrarySortField,
  LibraryQuery,
  LibrarySettings,
} from "../lib/types";
import {
  buildSheetAttributionSection,
  buildSheetCompatibilitySection,
  buildSheetContentsSection,
  buildSheetDiagnosticsSection,
  buildSheetRelationshipsSection,
  buildSheetTraySection,
  computeDetailLibraryRelationship,
  computeFolderSummary,
  type FolderSummaryData,
  describeCreatorForInspector,
  describeLibraryFamilyContext,
  describeTrayIdentity,
  describeVersionForInspector,
  extractParentFolder,
  formatLibraryFileFormat,
  groupedFilesLabel,
  proofLevelToLabel,
  trayLocationLabel,
  usefulTrayGroupingValue,
} from "./library/libraryDisplay";
import { LibraryCollectionTable } from "./library/LibraryCollectionTable";
import { LibraryThumbnailGrid } from "./library/LibraryThumbnailGrid";
import { LibraryDetailSheet, type LibrarySheetMode } from "./library/LibraryDetailSheet";
import { LibraryDetailsPanel } from "./library/LibraryDetailsPanel";
import { ErrorBoundary } from "../components/ErrorBoundary";
import { LibraryTopStrip } from "./library/LibraryTopStrip";
import { LibraryLenses } from "./library/LibraryLenses";
import { FolderTreePane } from "./library/FolderTreePane";
import { FolderContentPane } from "./library/FolderContentPane";
import { ActionPreflightDetail, buildFileActionPreflight } from "./library/actionPreflight";
import type { FolderNode } from "./library/folderTree";
import type { FolderTreeMetadata, FolderTreeNode } from "../lib/types";

interface LibraryScreenProps {
  refreshVersion: number;
  onNavigate: (screen: Screen) => void;
  /** Navigate to Updates with optional context. */
  onNavigateWithParams?: (
    screen: Screen,
    mode?: "watching" | "setup" | "attention" | "reminders" | "tracked" | "review",
    filter?: WatchListFilter,
    fileId?: number,
    fileIds?: number[],
  ) => void;
  /** Navigate to Duplicates screen with the given file IDs pre-scoped. */
  onNavigateDuplicates?: (fileIds: number[]) => void;
  userView: UserView;
}

// ── Folder tree helpers ────────────────────────────────────────────────────
// Mirrors the path normalization logic from folderTree.ts so we can
// identify depth-0 root files without importing the tree builder.

const SOURCE_ROOT_NAMES = new Set(["Mods", "Tray"]);

function getRelativePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^[a-zA-Z]:/, "").replace(/^\/+/, "");
}

// Returns the source root name ("Mods" | "Tray") for a file path, or null.
function getSourceRoot(path: string): string | null {
  const segments = getRelativePath(path).split("/").filter(Boolean);
  const idx = segments.findIndex((s) => SOURCE_ROOT_NAMES.has(s));
  return idx < 0 ? null : segments[idx];
}

function getSourceRootForFile(file: LibraryFileRow): string | null {
  if (file.sourceLocation === "mods") return "Mods";
  if (file.sourceLocation === "tray") return "Tray";
  return getSourceRoot(file.path);
}

function getVirtualFolderPathForFile(file: LibraryFileRow): string | null {
  const rootName = getSourceRootForFile(file);
  if (!rootName) return null;

  const relativeParts = getRelativePath(file.path).split("/").filter(Boolean);
  const parentParts = relativeParts.slice(0, -1);
  const nestedFolderParts =
    file.relativeDepth > 0 && parentParts.length >= file.relativeDepth
      ? parentParts.slice(parentParts.length - file.relativeDepth)
      : [];

  return [rootName, ...nestedFolderParts].join("/");
}

function findFolderNodeByPath(nodes: FolderNode[], folderPath: string): FolderNode | undefined {
  for (const node of nodes) {
    if (node.fullPath === folderPath) {
      return node;
    }
    const match = findFolderNodeByPath(node.children, folderPath);
    if (match) {
      return match;
    }
  }
  return undefined;
}

function configuredFolderPath(
  folderPath: string | null,
  settings: LibrarySettings | null,
): string | undefined {
  if (!folderPath || !settings) return undefined;
  const [rootName, ...childParts] = folderPath.split(/[\\/]+/).filter(Boolean);
  const basePath =
    rootName === "Mods" ? settings.modsPath : rootName === "Tray" ? settings.trayPath : null;
  if (!basePath?.trim()) return undefined;

  const normalizedBase = basePath.trim().replace(/\//g, "\\");
  const baseWithoutTrailingSlash = /^[a-zA-Z]:\\$/.test(normalizedBase)
    ? normalizedBase
    : normalizedBase.replace(/\\+$/, "");
  return [baseWithoutTrailingSlash, ...childParts].join("\\");
}

const DEFAULT_PAGE_SIZE = 100;
export function LibraryScreen({
  refreshVersion,
  onNavigate,
  onNavigateWithParams,
  onNavigateDuplicates,
  userView,
}: LibraryScreenProps) {
  const {
    libraryDetailWidth,
    setLibraryDetailWidth,
    libraryFiltersCollapsed,
    setLibraryFiltersCollapsed,
    libraryAtmosphere,
    setLibraryAtmosphere,
  } = useUiPreferences();
  const [facets, setFacets] = useState<LibraryFacets | null>(null);
  const [rows, setRows] = useState<LibraryListResponse | null>(null);
  const [selected, setSelected] = useState<FileDetail | null>(null);
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState("");
  const [subtype, setSubtype] = useState("");
  const [creator, setCreator] = useState("");
  const [source, setSource] = useState("");
  const [minConfidence, setMinConfidence] = useState("");
  const [watchFilter, setWatchFilter] = useState<"all" | "has_updates" | "needs_attention" | "not_tracked" | "duplicates">("all");
  const [sortBy, setSortBy] = useState<LibrarySortField>("name");
  const [librarySummary, setLibrarySummary] = useState<LibrarySummary | null>(null);
  const [librarySettings, setLibrarySettings] = useState<LibrarySettings | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [creatorDraft, setCreatorDraft] = useState("");
  const [aliasDraft, setAliasDraft] = useState("");
  const [lockPreference, setLockPreference] = useState(false);
  const [preferredPathDraft, setPreferredPathDraft] = useState("");
  const [creatorMessage, setCreatorMessage] = useState<string | null>(null);
  const [savingCreator, setSavingCreator] = useState(false);
  const [categoryKindDraft, setCategoryKindDraft] = useState("");
  const [categorySubtypeDraft, setCategorySubtypeDraft] = useState("");
  const [categoryMessage, setCategoryMessage] = useState<string | null>(null);
  const [savingCategory, setSavingCategory] = useState(false);
  const [moreFiltersOpen, setMoreFiltersOpen] = useState(false);
  const [activeLibrarySheet, setActiveLibrarySheet] = useState<LibrarySheetMode>(null);
  const [inspectorCollapsed, setInspectorCollapsed] = useState(false);
  const [viewMode, setViewMode] = useState<"list" | "grid" | "folders">("list");
  const [activeFolderPath, setActiveFolderPath] = useState<string | null>(null);
  const [folderRows, setFolderRows] = useState<LibraryListResponse | null>(null);
  // Loading state for the tree fetch — separate from the paged rows loading.
  const [isTreeLoading, setIsTreeLoading] = useState(false);
  const [densityValue, setDensityValue] = useState(50);
  const deferredSearch = useDeferredValue(search);

  // Track the filter params the current tree metadata was loaded with.
  // If filters haven't changed, we skip the reload — tree persists across folder exits.
  const lastTreeFiltersRef = useRef<{
    search: string;
    kind: string;
    subtype: string;
    creator: string;
    source: string;
    minConfidence: string;
    watchFilter: string;
  } | null>(null);

  // Phase 5ac: Instantly-accessible previous tree — used to render the tree
  // immediately while a new load is in progress (warm reload), avoiding flicker.
  const prevTreeCacheRef = useRef<{
    mods: FolderNode;
    tray: FolderNode;
  } | null>(null);

  // Holds the precomputed folder tree from Rust (lightweight metadata, no file rows).
  const treeMetaRef = useRef<FolderTreeMetadata | null>(null);

  // Renderable tree structure — derived from treeMetaRef.
  const [folderTree, setFolderTree] = useState<{
    mods: FolderNode;
    tray: FolderNode;
  } | null>(null);

  // Monotonic sequence counters discard stale async responses.
  const treeSeqRef = useRef(0);
  const folderContentSeqRef = useRef(0);

  function currentTreeFilterKey() {
    return {
      search: deferredSearch,
      kind: kind ?? "",
      subtype: subtype ?? "",
      creator: creator ?? "",
      source: source ?? "",
      minConfidence: minConfidence ?? "",
      watchFilter: watchFilter ?? "",
    };
  }

  function currentLibraryQuery(): LibraryQuery {
    return {
      search: deferredSearch || undefined,
      kind: kind || undefined,
      subtype: subtype || undefined,
      creator: creator || undefined,
      source: source || undefined,
      minConfidence: minConfidence ? Number(minConfidence) : undefined,
      watchFilter: watchFilter || undefined,
      sortBy: sortBy || undefined,
    };
  }

  // Phase 5ac: Background preloader — warm the tree cache while in list/grid mode.
  // Runs silently (no spinner, no UI disruption) so the tree is ready before user enters folder mode.
  // Only preloads if filters differ from last loaded tree.
  useEffect(() => {
    if (viewMode === "folders") return;
    const filters = currentTreeFilterKey();
    const last = lastTreeFiltersRef.current;
    const filtersUnchanged =
      last !== null &&
      last.search === filters.search &&
      last.kind === filters.kind &&
      last.subtype === filters.subtype &&
      last.creator === filters.creator &&
      last.source === filters.source &&
      last.minConfidence === filters.minConfidence &&
      last.watchFilter === filters.watchFilter;
    if (filtersUnchanged) return; // Tree already loaded for these filters

    // Lightweight metadata API — returns prebuilt tree structure, not flat file rows.
    const seq = ++treeSeqRef.current;
    api
      .getFolderTreeMetadata(currentLibraryQuery())
      .then((meta) => {
        if (seq !== treeSeqRef.current) return; // discard stale
        treeMetaRef.current = meta;
        const tree = convertMetaToFolderTree(meta);
        setFolderTree(tree);
        prevTreeCacheRef.current = tree;
        lastTreeFiltersRef.current = filters;
      })
      .catch(() => {
        // Silently fail — the tree will load on-demand when user enters folder mode
      });
  }, [viewMode, deferredSearch, kind, subtype, creator, source, minConfidence, watchFilter]);

  useEffect(() => {
    const clampedDensity = Math.max(0, Math.min(100, densityValue));
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty("--card-density", (clampedDensity / 100).toString());
    rootStyle.setProperty("--slider-fill", `${clampedDensity}%`);

    return () => {
      rootStyle.removeProperty("--card-density");
      rootStyle.removeProperty("--slider-fill");
    };
  }, [densityValue]);

  // Reload facets when kind changes so subtype chips are kind-scoped.
  useEffect(() => {
    void api.getLibraryFacets(kind || undefined).then(setFacets);
  }, [kind]);

  // Monotonic sequence counter — discards stale async responses from overlapping filter changes.
  const loadSeqRef = useRef(0);

  useEffect(() => {
    void api.getLibraryFacets(kind || undefined).then(setFacets);
    void api.getLibrarySummary().then(setLibrarySummary).catch(() => {
      // If getLibrarySummary fails (e.g. not yet implemented), fall through silently.
    });
    void api.getLibrarySettings().then(setLibrarySettings).catch(() => {
      setLibrarySettings(null);
    });
  }, [refreshVersion]);

  // Close the detail sheet whenever a different file is selected so stale sections don't show.
  useEffect(() => {
    setActiveLibrarySheet(null);
  }, [selected?.id]);

  // Clear selection when page changes to prevent phantom selections.
  useEffect(() => {
    setSelectedIds(new Set());
  }, [page]);

  useEffect(() => {
    void loadRows();
  }, [
    refreshVersion,
    deferredSearch,
    kind,
    subtype,
    creator,
    source,
    minConfidence,
    watchFilter,
    sortBy,
    viewMode,
    page,
    pageSize,
  ]);

  // Load lightweight tree metadata when entering folder mode or when filters change.
  // File rows are loaded separately for only the active folder.
  // Phase 5ah FIX: setActiveFolderPath(null) and setSelected(null) moved to a separate
  // "enter folder mode" effect below — they must NOT run on every search/filter change
  // (which was causing blank-screen: every keystroke fired setSelected(null), wiping
  // the sidebar preview mid-fetch whenever the user typed with a file selected).
  useEffect(() => {
    if (viewMode !== "folders") return;

    const filters = currentTreeFilterKey();
    const last = lastTreeFiltersRef.current;
    const filtersUnchanged =
      last !== null &&
      last.search === filters.search &&
      last.kind === filters.kind &&
      last.subtype === filters.subtype &&
      last.creator === filters.creator &&
      last.source === filters.source &&
      last.minConfidence === filters.minConfidence &&
      last.watchFilter === filters.watchFilter;
    if (filtersUnchanged && folderTree !== null) {
      return;
    }
    void loadFolderTree(filters);
  }, [viewMode, deferredSearch, kind, subtype, creator, source, minConfidence, watchFilter]);

  // Phase 5ah: Enter folder mode — runs ONCE when switching from list/grid to folders.
  // NOT on every filter/search change (that belongs to the effect above).
  useEffect(() => {
    if (viewMode !== "folders") return;
    setActiveFolderPath(null); // Reset to root when entering folder mode
    setSelected(null); // Clear stale sidebar from list/grid mode
  }, [viewMode]);

  // Phase 5ab: separate effect — reset active path when LEAVING folder mode.
  // Does NOT clear the tree cache; the tree survives view switches.
  useEffect(() => {
    if (viewMode === "folders") return;
    setActiveFolderPath(null);
  }, [viewMode]);

  useEffect(() => {
    if (viewMode !== "folders" || !activeFolderPath) return;
    if (source === "mods" && activeFolderPath.startsWith("Tray")) {
      setActiveFolderPath(null);
    }
    if (source === "tray" && activeFolderPath.startsWith("Mods")) {
      setActiveFolderPath(null);
    }
  }, [activeFolderPath, source, viewMode]);

  useEffect(() => {
    if (viewMode !== "folders") return;

    const seq = ++folderContentSeqRef.current;
    const filters = currentLibraryQuery();
    setFolderRows(null);

    async function loadFolderContents() {
      try {
        if (!activeFolderPath) {
          const rootFolders =
            source === "mods"
              ? ["Mods"]
              : source === "tray"
                ? ["Tray"]
                : ["Mods", "Tray"];
          const responses = await Promise.all(
            rootFolders.map((folderPath) =>
              api.listLibraryFolderFiles({
                folderPath,
                recursive: false,
                filters,
                includePreviews: true,
              }),
            ),
          );
          if (seq !== folderContentSeqRef.current) return;
          setFolderRows({
            total: responses.reduce((sum, response) => sum + response.total, 0),
            items: responses.flatMap((response) => response.items),
          });
          return;
        }

        const response = await api.listLibraryFolderFiles({
          folderPath: activeFolderPath,
          recursive: true,
          filters,
          includePreviews: true,
        });
        if (seq !== folderContentSeqRef.current) return;
        setFolderRows(response);
      } catch (err) {
        if (seq === folderContentSeqRef.current) {
          setFolderRows({ total: 0, items: [] });
        }
        void err;
      }
    }

    void loadFolderContents();
  }, [
    viewMode,
    activeFolderPath,
    deferredSearch,
    kind,
    subtype,
    creator,
    source,
    minConfidence,
    watchFilter,
    sortBy,
  ]);

  useEffect(() => {
    if (!selected) {
      setCreatorDraft("");
      setAliasDraft("");
      setLockPreference(false);
      setPreferredPathDraft("");
      setCreatorMessage(null);
      setCategoryKindDraft("");
      setCategorySubtypeDraft("");
      setCategoryMessage(null);
      return;
    }

    // Phase 5ai: creatorLearning/categoryOverride may be undefined in the preview
    // object (LibraryFileRow spread doesn't include them). Guard to avoid crashes
    // when the effect fires immediately after setSelected(preview) in openFile.
    const cl = selected.creatorLearning;
    const co = selected.categoryOverride;
    setCreatorDraft(selected.creator ?? selected.insights.creatorHints[0] ?? "");
    setAliasDraft("");
    setLockPreference(cl?.lockedByUser ?? false);
    setPreferredPathDraft(cl?.preferredPath ?? "");
    setCreatorMessage(null);
    setCategoryKindDraft(co?.kind ?? selected.kind);
    setCategorySubtypeDraft(co?.subtype ?? selected.subtype ?? "");
    setCategoryMessage(null);
  }, [selected]);

  useEffect(() => {
    if (!subtype || !facets?.subtypes?.length) {
      return;
    }
    if (!facets.subtypes.includes(subtype)) {
      setSubtype("");
      setPage(0);
    }
  }, [facets, subtype]);


  async function loadRows(preferredSelectedId?: number) {
    const seq = ++loadSeqRef.current;

    const result = await api.listLibraryFiles({
      search: deferredSearch || undefined,
      kind: kind || undefined,
      subtype: subtype || undefined,
      creator: creator || undefined,
      source: source || undefined,
      minConfidence: minConfidence ? Number(minConfidence) : undefined,
      watchFilter: watchFilter || undefined,
      sortBy: sortBy || undefined,
      limit: pageSize,
      offset: page * pageSize,
      // Visible Library rows should show cached/extracted previews when the
      // index already has them. This does not trigger thumbnail parsing here.
      includePreviews: true,
    });

    // Discard stale response — a newer request may have fired since this one started.
    if (seq !== loadSeqRef.current) return;

    setRows(result);

    // Real page-speed fix: only refresh detail when a caller explicitly asks for it
    // (for example after an edit action that returned an updated file id).
    // Plain pagination should update the rows immediately and avoid a second
    // backend round-trip for detail/thumbnails.
    if (preferredSelectedId != null) {
      const stillInResults = result.items.some((r) => r.id === preferredSelectedId);
      if (stillInResults) {
        setSelected(await api.getFileDetail(preferredSelectedId));
      }
    }
  }

  // Loads lightweight tree metadata only. Folder file rows are fetched separately.
  async function loadFolderTree(
    filters: {
      search: string;
      kind: string;
      subtype: string;
      creator: string;
      source: string;
      minConfidence: string;
      watchFilter: string;
    } | null,
  ) {
    const seq = ++treeSeqRef.current;
    setIsTreeLoading(true);
    try {
      const meta = await api.getFolderTreeMetadata(currentLibraryQuery());
      if (seq !== treeSeqRef.current) return;
      treeMetaRef.current = meta;
      const tree = convertMetaToFolderTree(meta);
      setFolderTree(tree);
      prevTreeCacheRef.current = tree;
      if (filters) lastTreeFiltersRef.current = filters;
    } catch (err) {
      // Silently fail — the app continues with whatever data it already had cached.
      void err;
    } finally {
      setIsTreeLoading(false);
    }
  }

  // Phase 5ac: Convert Rust FolderTreeMetadata to the FolderNode[] tree format.
  // Rust already built the tree — JS just maps the fields and injects root files.
  function convertMetaToFolderTree(meta: FolderTreeMetadata): { mods: FolderNode; tray: FolderNode } {
    function nodeToFolderNode(n: FolderTreeNode): FolderNode {
      return {
        name: n.name,
        fullPath: n.path,
        diskPath: n.diskPath ?? null,
        depth: n.depth,
        children: n.children.map(nodeToFolderNode),
        directFileCount: n.directFileCount,
        totalFileCount: n.totalFileCount,
        childFolderCount: n.childFolderCount,
      };
    }
    const roots = meta.roots.map(nodeToFolderNode);
    const mods = roots.find((r) => r.name === "Mods") ?? {
      name: "Mods", fullPath: "Mods", depth: 0,
      diskPath: librarySettings?.modsPath ?? null,
      children: [], directFileCount: 0, totalFileCount: 0, childFolderCount: 0,
    };
    const tray = roots.find((r) => r.name === "Tray") ?? {
      name: "Tray", fullPath: "Tray", depth: 0,
      diskPath: librarySettings?.trayPath ?? null,
      children: [], directFileCount: 0, totalFileCount: 0, childFolderCount: 0,
    };
    return { mods, tray };
  }

  async function openFile(row: LibraryFileRow) {
    // Phase 5y: show a minimal preview IMMEDIATELY so the sidebar does not go
    // blank while getFileDetail round-trips. Only the thumbnail + id are needed
    // from the row; everything else populates when the full detail arrives.
    //
    // Phase 5ai — two crash guards:
    // 1. creatorLearning / categoryOverride are required by creator-learning and
    //    category-override blocks in LibraryDetailsPanel, but LibraryFileRow does
    //    not carry them (they come only from get_file_detail). Supply safe empty
    //    defaults here so the preview is always safe to render.
    // 2. If getFileDetail throws in Tauri, do NOT blank the sidebar — keep the
    //    preview showing rather than wiping it.
    let previewThumbnail: string | null = null;
    try {
      previewThumbnail =
        row.insights?.thumbnailPreview ??
        row.insights?.cachedThumbnailPreview ??
        null;
      const preview: FileDetail = {
        ...row,
        _cardThumbnail: previewThumbnail,
        insights: row.insights ?? {
          embeddedNames: [],
          creatorHints: [],
          familyHints: [],
          scriptNamespaces: [],
          versionHints: [],
          resourceSummary: [],
          safetyNotes: [],
          parserWarnings: [],
          thumbnailPreview: null,
          cachedThumbnailPreview: null,
        },
        // Phase 5ai — required by creator-learning and category-override blocks
        creatorLearning: {
          lockedByUser: false,
          preferredPath: null,
          learnedAliases: [],
        },
        categoryOverride: {
          savedByUser: false,
          kind: null,
          subtype: null,
        },
      } as unknown as FileDetail;
      setSelected(preview);

      const detail = await api.getFileDetail(row.id);
      if (!detail) return;
      setSelected(detail);
    } catch (err) {
      // Phase 5ai: keep the preview — don't blank the sidebar on detail fetch failure
      console.error("openFile detail fetch failed:", err);
    }
  }

  async function openContainingFolder(path: string) {
    try {
      await api.revealFileInFolder(path);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error("Open folder failed", { path, error });
      window.alert(`Couldn't open that folder. ${message}`);
    }
  }

  async function saveCreatorOverride() {
    const trimmedCreator = creatorDraft.trim();
    if (!selected || !trimmedCreator) {
      return;
    }

    setSavingCreator(true);
    setCreatorMessage(null);

    try {
      const updated = await api.saveCreatorLearning(
        selected.id,
        trimmedCreator,
        aliasDraft.trim() || undefined,
        lockPreference,
        preferredPathDraft.trim() || undefined,
      );

      if (!updated) {
        return;
      }

      setSelected(updated);
      setCreatorMessage("Saved for future scans.");
      await Promise.all([
        loadRows(updated.id),
        api.getLibraryFacets(kind || undefined).then(setFacets),
      ]);
    } finally {
      setSavingCreator(false);
    }
  }

  async function saveCategoryClassification() {
    const trimmedKind = categoryKindDraft.trim();
    if (!selected || !trimmedKind) {
      return;
    }

    setSavingCategory(true);
    setCategoryMessage(null);

    try {
      const updated = await api.saveCategoryOverride(
        selected.id,
        trimmedKind,
        categorySubtypeDraft.trim() || undefined,
      );

      if (!updated) {
        return;
      }

      setSelected(updated);
      setCategoryMessage("Type override saved.");
      await Promise.all([
        loadRows(updated.id),
        api.getLibraryFacets(kind || undefined).then(setFacets),
      ]);
    } finally {
      setSavingCategory(false);
    }
  }

  function resetFilters() {
    setSearch("");
    setKind("");
    setSubtype("");
    setCreator("");
    setSource("");
    setMinConfidence("");
    setWatchFilter("all");
    setPage(0);
  }

  const creatorSuggestions = selected
    ? Array.from(
        new Set(
          [selected.creator, ...selected.insights.creatorHints].filter(
            (value): value is string => Boolean(value),
          ),
        ),
      )
    : [];
  const categoryKindOptions = facets?.taxonomyKinds?.length
    ? facets.taxonomyKinds
    : ["CAS", "BuildBuy", "Gameplay", "ScriptMods", "OverridesAndDefaults", "PosesAndAnimation", "PresetsAndSliders", "TrayHousehold", "TrayLot", "TrayRoom", "TrayItem", "Unknown"];
  const totalPages = rows ? Math.max(1, Math.ceil(rows.total / pageSize)) : 1;

  const isPowerView = userView === "power";
  const traySelection = selected ? describeTrayIdentity(selected) : null;
  const isTraySelection = Boolean(traySelection && traySelection.kind !== "standard");
  const hasInspectionSignals = Boolean(
    selected &&
      (isTraySelection ||
        selected.insights.format ||
        selected.insights.creatorHints.length ||
        selected.insights.familyHints.length ||
        selected.insights.versionHints.length ||
        selected.insights.versionSignals.length ||
        selected.insights.embeddedNames.length ||
        selected.insights.scriptNamespaces.length ||
        selected.insights.resourceSummary.length)
  );
  
  const playerFacingNames = selected ? collectPlayerFacingNames(selected) : [];
  const trayGroupingValue = selected ? usefulTrayGroupingValue(selected) : null;
  const trayGroupedCount = selected ? groupedFilesLabel(selected.groupedFileCount) : null;
  const showSafetySection = Boolean(
    selected &&
      (isPowerView ||
        selected.bundleName ||
        selected.safetyNotes.length ||
        selected.parserWarnings.length),
  );
  
  const hasVersionWatchInfo = Boolean(selected?.installedVersionSummary);
  const updatesTarget = selected ? getUpdatesWorkspaceTarget(selected) : null;
  const needsReviewSignals = selected ? getNeedsReviewSignals(selected) : [];
  const canOpenNeedsReview = Boolean(
    selected &&
      (needsReviewSignals.length > 0 ||
        selected.safetyNotes.length > 0 ||
        selected.parserWarnings.length > 0),
  );
  const isCasualView = userView === "beginner";
  // Tracks every active narrowing dimension so the reset button and badge are honest.
  const hasActiveFilters =
    search.trim().length > 0 ||
    kind !== "" ||
    subtype !== "" ||
    creator !== "" ||
    source !== "" ||
    minConfidence !== "" ||
    watchFilter !== "all";
  const activeFilterCount = hasActiveFilters
    ? [
        search.trim(),
        kind,
        subtype,
        creator,
        source,
        minConfidence,
        watchFilter !== "all" ? "watch" : null,
      ].filter(Boolean).length
    : 0;

  // ── Relationship + folder context (derived, memoised) ─────────────────────
  const relationship = useMemo(
    () => (selected && rows ? computeDetailLibraryRelationship(selected, rows.items) : null),
    [selected, rows],
  );
  const selectedPreflight = useMemo(
    () => (selected ? buildFileActionPreflight(selected, relationship, "change") : null),
    [selected, relationship],
  );
  const preflightHasUpdatesRoute = Boolean(
    selectedPreflight?.signals.some((signal) => signal.route === "updates"),
  );
  const preflightHasReviewRoute = Boolean(
    selectedPreflight?.signals.some((signal) => signal.route === "review"),
  );
  const folderName = useMemo(
    () => (selected ? extractParentFolder(selected.path) : null),
    [selected],
  );

  // ── Folder tree ──────────────────────────────────────────────────────────
  // Tree rendering uses lightweight metadata and keeps the previous tree during warm reload.
  const folderTreeRoots = folderTree ?? prevTreeCacheRef.current ?? null;
  const showModsFolderRoot = source !== "tray";
  const showTrayFolderRoot = source !== "mods";

  const activeFolderNode = useMemo(() => {
    if (!activeFolderPath || !folderTreeRoots) return undefined;
    return findFolderNodeByPath(
      [folderTreeRoots.mods, folderTreeRoots.tray],
      activeFolderPath,
    );
  }, [activeFolderPath, folderTreeRoots]);

  // Root loose files come from the paged folder-content endpoint, not the whole library.
  const { rootItemsBySource, rootFileCount } = useMemo(() => {
    const items = folderRows?.items ?? [];
    const rootItemsBySource: Record<string, LibraryFileRow[]> = { Mods: [], Tray: [] };
    let rootFileCount = 0;
    for (const item of items) {
      const folderPath = getVirtualFolderPathForFile(item);
      if (folderPath === "Mods" || folderPath === "Tray") {
        rootItemsBySource[folderPath].push(item);
        rootFileCount += 1;
      }
    }
    return { rootItemsBySource, rootFileCount };
  }, [folderRows?.items]);

  // ── Folder contents for the active path ─────────────────────────────────
  // Uses only the active folder's backend-owned file rows.
  const folderContents = useMemo(() => {
    const items = folderRows?.items ?? [];
    if (!folderTreeRoots) {
      return { subfolders: [], files: [], rootFiles: [] };
    }

    if (!activeFolderPath) {
      const modsWithRoots: FolderNode = {
        ...folderTreeRoots.mods,
        rootFiles: rootItemsBySource.Mods,
      };
      const trayWithRoots: FolderNode = {
        ...folderTreeRoots.tray,
        rootFiles: rootItemsBySource.Tray,
      };
      const rootFolders = [
        showModsFolderRoot ? modsWithRoots : null,
        showTrayFolderRoot ? trayWithRoots : null,
      ].filter((item): item is FolderNode => item !== null);
      return {
        subfolders: rootFolders,
        files: [],
        rootFiles: [...rootItemsBySource.Mods, ...rootItemsBySource.Tray],
      };
    }

    if (!activeFolderNode) {
      return { subfolders: [], files: [], rootFiles: [] };
    }

    const rootFiles = items.filter((item) => getVirtualFolderPathForFile(item) === activeFolderPath);
    const rootFileIds = new Set(rootFiles.map((item) => item.id));
    const files = items.filter((item) => !rootFileIds.has(item.id));
    return {
      subfolders: activeFolderNode.children,
      files,
      rootFiles,
    };
  }, [
    folderRows?.items,
    folderTreeRoots,
    activeFolderPath,
    activeFolderNode,
    rootItemsBySource,
    showModsFolderRoot,
    showTrayFolderRoot,
  ]);

  // ── Synthetic root node for FolderContentPane when at root ─────────────
  const syntheticRoot: FolderNode = useMemo(() => {
    if (!folderTreeRoots) {
      return { name: "Root", fullPath: "", depth: 0, children: [], directFileCount: 0, totalFileCount: 0, childFolderCount: 0 };
    }
    return {
      name: "Root",
      fullPath: "",
      depth: -1,
      children: [
        showModsFolderRoot ? folderTreeRoots.mods : null,
        showTrayFolderRoot ? folderTreeRoots.tray : null,
      ].filter((item): item is FolderNode => item !== null),
      directFileCount: 0,
      totalFileCount:
        (showModsFolderRoot ? folderTreeRoots.mods.totalFileCount : 0) +
        (showTrayFolderRoot ? folderTreeRoots.tray.totalFileCount : 0) +
        rootFileCount,
      childFolderCount: Number(showModsFolderRoot) + Number(showTrayFolderRoot),
    };
  }, [folderTreeRoots, rootFileCount, showModsFolderRoot, showTrayFolderRoot]);

  // ── Folder full path for "Open folder" (Phase 5ap) ───────────────────────────────
  // activeFolderPath is relative (e.g. "Mods/CAS/hairs") but Explorer needs the real
  // Windows path (e.g. "C:\\Users\\...\\Mods\\CAS\\hairs").
  // Prefer the configured Mods/Tray roots so empty folders can still resolve.
  // Fall back to the first available file path when settings are unavailable.
  const folderFullPath = useMemo<string | undefined>(() => {
    if (!activeFolderPath) return undefined;
    if (activeFolderNode?.diskPath) return activeFolderNode.diskPath;
    const configuredPath = configuredFolderPath(activeFolderPath, librarySettings);
    if (configuredPath) return configuredPath;
    const first = folderContents?.files[0] ?? folderContents?.rootFiles[0];
    if (!first?.path) return undefined;
    // Remove the filename segment from the end — the backend stores full file paths.
    // Handles both C:\\...\\path and /mnt/c/.../path formats.
    const normalised = first.path.replace(/\\/g, "/");
    const lastSlash = normalised.lastIndexOf("/");
    if (lastSlash < 0) return undefined;
    return normalised.substring(0, lastSlash).replace(/\//g, "\\");
  }, [activeFolderPath, activeFolderNode?.diskPath, folderContents, librarySettings]);

  // ── Folder summary (Phase 5ao) ───────────────────────────────────────────────
  // Computed when: in folder view (activeFolderPath set) and no file selected.
  // O(n) in folderContents.files — acceptable because folderContents is already filtered.
  // Returns undefined when not in folder view or when a file IS selected.
  const folderSummary = useMemo<FolderSummaryData | undefined>(() => {
    if (!activeFolderPath || selected !== null || !activeFolderNode) return undefined;
    const { files, rootFiles } = folderContents;
    // Pass a minimal folder node shape; folderContents.files already holds the
    // loaded recursive file rows for the selected folder.
    return computeFolderSummary(
      files,
      {
        name: activeFolderNode.name,
        fullPath: activeFolderNode.fullPath,
        childFolderCount: activeFolderNode.childFolderCount,
        files: undefined,
      },
      rootFiles.length, // depth-0 loose files stored directly in this folder
    );
  }, [activeFolderPath, selected, folderContents, activeFolderNode]);

  const libraryInspectorSections = selected
    ? [
        {
          id: "facts",
          label:
            userView === "beginner"
              ? "File facts"
              : isPowerView
                ? "File details"
                : "Overview",
          hint:
            isPowerView
              ? "Core classification, file metadata, and confidence."
              : "Only the details most simmers usually care about.",
          children: (
            <>
              {/* ── Casual: file identity + size/date (genuinely new vs sidebar Snapshot) ── */}
              {isCasualView ? (
                <div className="detail-list">
                  <DetailRow
                    label="Type"
                    value={`${friendlyTypeLabel(selected.kind)}${
                      selected.subtype?.trim() ? ` / ${selected.subtype}` : ""
                    }`}
                  />
                  {selected.size > 0 && (
                    <DetailRow
                      label="Size"
                      value={formatBytes(selected.size)}
                    />
                  )}
                  {selected.modifiedAt && (
                    <DetailRow
                      label="Modified"
                      value={new Date(selected.modifiedAt).toLocaleDateString()}
                    />
                  )}
                </div>
              ) : isPowerView ? (
                /* ── Power: full file story ── */
                <div className="detail-list">
                  <DetailRow
                    label="Creator"
                    value={((): string | ReactNode => {
                      const info = describeCreatorForInspector(selected);
                      return (
                        <span>
                          {info.label}
                          {info.suffix ? (
                            <span className="detail-row-suffix" title={`Creator ${info.suffix}`}>
                              {" "}({info.suffix})
                            </span>
                          ) : null}
                        </span>
                      );
                    })()}
                  />
                  <DetailRow
                    label="Type"
                    value={friendlyTypeLabel(selected.kind)}
                  />
                  {isTraySelection ? (
                    <>
                      <DetailRow
                        label="Tray type"
                        value={`${traySelection?.label ?? "Tray Item"} (${traySelection?.evidenceKind ?? "inferred"})`}
                      />
                      <DetailRow
                        label="Stored"
                        value={traySelection?.isMisplaced ? `${trayLocationLabel(traySelection?.location ?? "mods")} · review needed` : trayLocationLabel(traySelection?.location ?? "tray")}
                      />
                      {trayGroupingValue ? (
                        <DetailRow label="Grouped as" value={trayGroupingValue} />
                      ) : null}
                      {trayGroupedCount ? (
                        <DetailRow label="Tray set" value={trayGroupedCount} />
                      ) : null}
                    </>
                  ) : null}
                  <DetailRow
                    label="Subtype"
                    value={selected.subtype ?? "Unspecified"}
                  />
                  <DetailRow label="Format" value={formatLibraryFileFormat(selected)} />
                  <DetailRow label="Root" value={selected.sourceLocation} />
                  <DetailRow label="Depth" value={`${selected.relativeDepth}`} />
                  <DetailRow label="Size" value={formatBytes(selected.size)} />
                  <DetailRow
                    label="Modified"
                    value={
                      selected.modifiedAt
                        ? new Date(selected.modifiedAt).toLocaleString()
                        : "Unknown"
                    }
                  />
                  <DetailRow label="Hash" value={selected.hash ?? "Not available"} mono />
                  {relationship && relationship.type !== "none" ? (
                    <DetailRow
                      label="Related"
                      value={
                        <span>
                          {relationship.label}
                          <span
                            className={`detail-row-suffix detail-row-suffix--${relationship.proofLevel}`}
                            title={`This related-file clue is ${proofLevelToLabel(relationship.proofLevel).toLowerCase()}`}
                          >
                            {" "}({proofLevelToLabel(relationship.proofLevel)})
                          </span>
                        </span>
                      }
                    />
                  ) : folderName ? (
                    <DetailRow
                      label="Folder"
                      value={
                        <span className="ghost-chip">
                          {folderName}
                        </span>
                      }
                    />
                  ) : null}
                </div>
              ) : (
                /* ── Seasoned: middle ground ── */
                <>
                  <div className="detail-list">
                    <DetailRow
                      label="Creator"
                      value={((): string | ReactNode => {
                        const info = describeCreatorForInspector(selected);
                        return (
                          <span>
                            {info.label}
                            {info.suffix ? (
                              <span className="detail-row-suffix" title={`Creator ${info.suffix}`}>
                                {" "}({info.suffix})
                              </span>
                            ) : null}
                          </span>
                        );
                      })()}
                    />
                    <DetailRow
                      label="Type"
                      value={friendlyTypeLabel(selected.kind)}
                    />
                    {isTraySelection ? (
                      <>
                        <DetailRow
                          label="Stored"
                          value={traySelection?.isMisplaced ? `${trayLocationLabel(traySelection?.location ?? "mods")} · review needed` : trayLocationLabel(traySelection?.location ?? "tray")}
                        />
                        {trayGroupingValue ? (
                          <DetailRow label="Grouped as" value={trayGroupingValue} />
                        ) : null}
                        {trayGroupedCount ? (
                          <DetailRow label="Tray set" value={trayGroupedCount} />
                        ) : null}
                      </>
                    ) : null}
                    {selected.subtype?.trim() ? (
                      <DetailRow label="Subtype" value={selected.subtype} />
                    ) : null}
                    <DetailRow label="File format" value={formatLibraryFileFormat(selected)} />
                    <DetailRow
                      label="Size"
                      value={formatBytes(selected.size)}
                    />
                    {selected.modifiedAt ? (
                      <DetailRow
                        label="Modified"
                        value={new Date(selected.modifiedAt).toLocaleDateString()}
                      />
                    ) : null}
                    {selected.createdAt ? (
                      <DetailRow
                        label="Added to library"
                        value={new Date(selected.createdAt).toLocaleDateString()}
                      />
                    ) : null}
                    {relationship && relationship.type !== "none" ? (
                      <DetailRow
                        label="Related"
                        value={
                          <span>
                            {relationship.label}
                            <span
                              className={`detail-row-suffix detail-row-suffix--${relationship.proofLevel}`}
                              title={`This related-file clue is ${proofLevelToLabel(relationship.proofLevel).toLowerCase()}`}
                            >
                              {" "}({proofLevelToLabel(relationship.proofLevel)})
                            </span>
                          </span>
                        }
                      />
                    ) : folderName ? (
                      <DetailRow
                        label="Folder"
                        value={
                          <span className="ghost-chip">
                            {folderName}
                          </span>
                        }
                      />
                    ) : null}
                  </div>
                  {playerFacingNames.length ? (
                    <div className="detail-block">
                      <div className="section-label">Found in game as</div>
                      <div className="tag-list">
                        {playerFacingNames.map((item) => (
                          <span key={item} className="ghost-chip">
                            {item}
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : null}
                  {selected.insights.resourceSummary.length ? (
                    <div className="detail-block">
                      <div className="section-label">Contents</div>
                      <div className="tag-list">
                        {selected.insights.resourceSummary.map((item) => (
                          <span key={item} className="ghost-chip">{item}</span>
                        ))}
                      </div>
                    </div>
                  ) : null}
                  {selected.insights.familyHints.length ? (
                    <div className="detail-block">
                      <div className="section-label">Family</div>
                      <div className="tag-list">
                        {selected.insights.familyHints.map((hint) => (
                          <span key={hint} className="ghost-chip">{hint}</span>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </>
              )}
            </>
          ),
        },
        ...(selectedPreflight && selectedPreflight.signals.length > 0
          ? [
              {
                id: "preflight",
                label: "Before you change this file",
                hint:
                  "Preflight notes before removing, moving, disabling, or replacing this file. Calm guidance only — not dependency proof.",
                defaultCollapsed: false,
                children: (
                  <ActionPreflightDetail
                    preflight={selectedPreflight}
                    onOpenNeedsReview={
                      canOpenNeedsReview
                        ? () => {
                            if (!selected) {
                              return;
                            }

                            if (onNavigateWithParams) {
                              onNavigateWithParams("review", undefined, undefined, selected.id);
                              return;
                            }

                            onNavigate("review");
                          }
                        : undefined
                    }
                    onOpenDuplicates={
                      onNavigateDuplicates && selected
                        ? () => onNavigateDuplicates([selected.id])
                        : undefined
                    }
                    onOpenUpdates={
                      selected && onNavigateWithParams && updatesTarget
                        ? () =>
                            onNavigateWithParams(
                              "updates",
                              updatesTarget.mode,
                              undefined,
                              selected.id,
                            )
                        : undefined
                    }
                  />
                ),
              },
            ]
          : []),
        ...(hasVersionWatchInfo || selected
          ? [
              {
                id: "updatesHint",
                label: userView === "beginner" ? "Updates" : "Update watch",
                hint:
                  isPowerView
                    ? "Tracking status, latest version clues, and watch source details."
                    : isCasualView
                      ? "Whether this file is being tracked for updates."
                      : "Whether this file is tracked and what SimSuite knows about new versions.",
                children: (
                  <div className="detail-block">
                    {hasVersionWatchInfo ? (
                      <>
                        <DetailRow
                          label="Watch status"
                          value={selected.watchResult?.status ? watchStatusLabel(selected.watchResult.status) : "Tracked"}
                        />
                        <DetailRow
                          label="Installed"
                          value={
                            ((): string | ReactNode => {
                              const vInfo = describeVersionForInspector(
                                selected.installedVersionSummary?.version ?? null,
                                selected.installedVersionSummary?.confidence ?? null,
                              );
                              if (!vInfo.label) {
                                return "Unknown";
                              }
                              return (
                                <span>
                                  {vInfo.label}
                                  {vInfo.tierLabel !== "Confirmed" ? (
                                    <span
                                      className="detail-row-suffix"
                                      title={`Version ${vInfo.tierLabel.toLowerCase()}`}
                                    >
                                      {" "}
                                      ({vInfo.tierLabel})
                                    </span>
                                  ) : null}
                                </span>
                              );
                            })()
                          }
                        />
                        {selected.watchResult?.sourceLabel ? (
                          <DetailRow
                            label="Source"
                            value={selected.watchResult.sourceLabel}
                          />
                        ) : null}
                        {selected.watchResult?.latestVersion ? (
                          <DetailRow
                            label="Latest seen"
                            value={selected.watchResult.latestVersion}
                          />
                        ) : null}
                        {selected.watchResult?.checkedAt ? (
                          <DetailRow
                            label="Last checked"
                            value={new Date(selected.watchResult.checkedAt).toLocaleString()}
                          />
                        ) : null}
                        {isPowerView && selected.watchResult?.capability ? (
                          <DetailRow
                            label="Watch capability"
                            value={selected.watchResult.capability}
                          />
                        ) : null}
                        {selected.watchResult?.note ? (
                          <p className="text-muted" style={{ marginTop: "0.4rem" }}>
                            {selected.watchResult.note}
                          </p>
                        ) : (
                          <p className="text-muted" style={{ marginTop: "0.4rem" }}>
                            Open Updates to manage sources, check for new versions, and review changes.
                          </p>
                        )}
                      </>
                    ) : (
                      <p className="text-muted">
                        No version tracking yet. Open Updates to start tracking this file.
                      </p>
                    )}

                    {onNavigateWithParams && updatesTarget && !preflightHasUpdatesRoute ? (
                      <button
                        type="button"
                        className="secondary-action"
                        onClick={() =>
                          onNavigateWithParams(
                            "updates",
                            updatesTarget.mode,
                            undefined,
                            selected.id,
                          )
                        }
                        style={{ marginTop: "0.5rem" }}
                      >
                        <ExternalLink size={12} strokeWidth={2} />
                        Open in Updates
                      </button>
                    ) : null}
                  </div>
                ),
              },
            ]
          : []),
        ...(showSafetySection
          ? [
              {
                id: "safety",
                label:
                  userView === "beginner"
                    ? "Keep together"
                    : isPowerView
                      ? "Bundle and warnings"
                      : "Care and bundle",
                hint: isPowerView
                  ? "Bundle grouping, warnings, and parser notes."
                  : "Shows grouped files and any warning notes that matter for normal play.",
                badge:
                  (selected.problemSignals?.filter((signal) => signal.destination !== "duplicates" && signal.destination !== "updates").length ?? 0) > 0
                    ? `${selected.problemSignals?.filter((signal) => signal.destination !== "duplicates" && signal.destination !== "updates").length} signal${(selected.problemSignals?.filter((signal) => signal.destination !== "duplicates" && signal.destination !== "updates").length ?? 0) === 1 ? "" : "s"}`
                    : selected.safetyNotes.length > 0
                      ? `${selected.safetyNotes.length} warning${selected.safetyNotes.length === 1 ? "" : "s"}`
                      : selected.bundleName
                        ? "bundled"
                        : null,
                children: (
                  <>
                    {(selected.problemSignals?.filter((signal) => signal.destination !== "duplicates" && signal.destination !== "updates").length ?? 0) > 0 ? (
                      <div className="detail-block">
                        <div className="section-label">
                          {userView === "beginner" ? "Signals" : "Problem signals"}
                        </div>
                        <div className="detail-list">
                          {selected.problemSignals
                            ?.filter((signal) => signal.destination !== "duplicates" && signal.destination !== "updates")
                            .map((signal) => (
                              <div key={`${signal.signalType}-${signal.shortLabel}`} className="detail-row detail-row--block">
                                <span>{signal.shortLabel}</span>
                                <strong>{signal.explanation}</strong>
                                {signal.evidence.length ? (
                                  <div className="tag-list">
                                    {signal.evidence.map((item) => (
                                      <span
                                        key={`${signal.signalType}-${item}`}
                                        className={signal.severity === "warning" || signal.severity === "severe" ? "warning-tag" : "ghost-chip"}
                                      >
                                        {item}
                                      </span>
                                    ))}
                                  </div>
                                ) : null}
                              </div>
                            ))}
                        </div>
                        {canOpenNeedsReview && !preflightHasReviewRoute ? (
                          <button
                            type="button"
                            className="secondary-action"
                            onClick={() => {
                              if (!selected) {
                                return;
                              }

                              if (onNavigateWithParams) {
                                onNavigateWithParams("review", undefined, undefined, selected.id);
                                return;
                              }

                              onNavigate("review");
                            }}
                            style={{ marginTop: "0.5rem" }}
                          >
                            <ExternalLink size={12} strokeWidth={2} />
                            Open Needs Review
                          </button>
                        ) : null}
                      </div>
                    ) : null}

                    {selected.bundleName ? (
                      <div className="detail-block">
                        <div className="section-label">
                          {userView === "beginner" ? "Keep with" : "Bundle"}
                        </div>
                        <p>
                          {selected.bundleName}
                          {isPowerView && selected.bundleType
                            ? ` (${selected.bundleType})`
                            : ""}
                        </p>
                      </div>
                    ) : null}

                    {selected.safetyNotes.length || isPowerView ? (
                      <div className="detail-block">
                        <div className="section-label">
                          {userView === "beginner" ? "Safety notes" : "Warnings"}
                        </div>
                        {selected.safetyNotes.length ? (
                          <div className="tag-list">
                            {selected.safetyNotes.map((note) => (
                              <span key={note} className="warning-tag">
                                {note}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <p>No safety warnings.</p>
                        )}
                      </div>
                    ) : null}

                    {/* Parser warnings — uncapped in sheet, shown for seasoned+ */}
                    {isPowerView || selected.parserWarnings.length > 0 ? (
                      <div className="detail-block">
                        <div className="section-label">Parser notes</div>
                        {selected.parserWarnings.length ? (
                          <div className="tag-list">
                            {selected.parserWarnings.map((note) => (
                              <span key={note} className="ghost-chip">
                                {note}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <p>No parser notes.</p>
                        )}
                      </div>
                    ) : null}

                    {/* Version signals — rich structured data for power users only */}
                    {isPowerView && selected.insights.versionSignals.length > 0 ? (
                      <div className="detail-block">
                        <div className="section-label">Version signals</div>
                        <p className="text-muted" style={{ marginBottom: "0.4rem" }}>
                          Where SimSuite found version clues and how confident it is.
                        </p>
                        {selected.insights.versionSignals.map((signal) => (
                          <div
                            key={signal.rawValue}
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              gap: "0.4rem",
                              marginBottom: "0.3rem",
                            }}
                          >
                            <span
                              className="ghost-chip"
                              style={{ fontSize: "0.72rem" }}
                            >
                              {signal.sourceKind}
                              {signal.matchedBy ? ` · ${signal.matchedBy}` : null}
                            </span>
                            <span
                              style={{
                                fontSize: "0.68rem",
                                color: "var(--text-dim)",
                                fontWeight: 600,
                              }}
                            >
                              {Math.round(signal.confidence * 100)}%
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </>
                ),
              },
            ]
          : []),
        // Replaced inspection soup with three focused sections
        ...(userView !== "beginner" && hasInspectionSignals
          ? [
              ...(isTraySelection
                ? [
                    {
                      id: "tray-context",
                      label: "Tray Context",
                      hint:
                        "What kind of tray item this is, where it lives, and what SimSuite is inferring versus actually knows.",
                      defaultCollapsed: false,
                      children: buildSheetTraySection(selected, userView),
                    },
                  ]
                : [
                    {
                      id: "whats-inside",
                      label: "What's Inside",
                      hint:
                        "What SimSuite extracted from the file — namespaces, contents, and embedded names.",
                      defaultCollapsed: false,
                      children: buildSheetContentsSection(selected, userView),
                    },
                  ]),
              {
                id: "attribution",
                label: isTraySelection ? "Identity & Attribution" : "Attribution",
                hint: isTraySelection
                  ? "Creator clues, tray grouping, and any related identity hints SimSuite can support honestly."
                  : "Who made this, what set it belongs to, and the evidence behind those clues.",
                defaultCollapsed: false,
                children: buildSheetAttributionSection(selected, userView),
              },
              {
                id: "compatibility",
                label: "Compatibility & Health",
                hint:
                  "Version signals, update status, and what might need attention.",
                defaultCollapsed: true,
                children: buildSheetCompatibilitySection(selected, "inspect", userView),
              },
              {
                id: "relationships",
                label: "Related File Clues",
                hint:
                  "Relationship hints only: duplicate, pack, folder, and tray grouping clues SimSuite can support honestly today.",
                defaultCollapsed: false,
                children: buildSheetRelationshipsSection(selected, relationship, userView),
              },
            ]
          : []),
        ...(!isCasualView
          ? [
              {
                id: "creator",
                label: "Creator learning",
                hint: "Save creator matches and optional folder preferences.",
                defaultCollapsed: false,
                children: (
                  <CreatorLearningBlock
                    userView={userView}
                    creatorDraft={creatorDraft}
                    aliasDraft={aliasDraft}
                    lockPreference={lockPreference}
                    preferredPathDraft={preferredPathDraft}
                    savingCreator={savingCreator}
                    creatorMessage={creatorMessage}
                    suggestions={creatorSuggestions}
                    creatorLearning={selected.creatorLearning}
                    onCreatorDraftChange={(value) => {
                      setCreatorDraft(value);
                      setCreatorMessage(null);
                    }}
                    onAliasDraftChange={(value) => {
                      setAliasDraft(value);
                      setCreatorMessage(null);
                    }}
                    onLockPreferenceChange={(value) => {
                      setLockPreference(value);
                      setCreatorMessage(null);
                    }}
                    onPreferredPathChange={(value) => {
                      setPreferredPathDraft(value);
                      setCreatorMessage(null);
                    }}
                    onSelectSuggestion={(value) => {
                      setCreatorDraft(value);
                      setCreatorMessage(null);
                    }}
                    onSave={() => void saveCreatorOverride()}
                    onOpenAudit={() => onNavigate("creatorAudit")}
                  />
                ),
              },
              {
                id: "category",
                label: "Type override",
                hint: "Override type and subtype for later scans and previews.",
                defaultCollapsed: false,
                children: (
                  <CategoryOverrideBlock
                    userView={userView}
                    kindOptions={categoryKindOptions}
                    categoryKindDraft={categoryKindDraft}
                    categorySubtypeDraft={categorySubtypeDraft}
                    categoryMessage={categoryMessage}
                    savingCategory={savingCategory}
                    categoryOverride={selected.categoryOverride}
                    onKindChange={(value) => {
                      setCategoryKindDraft(value);
                      setCategoryMessage(null);
                    }}
                    onSubtypeChange={(value) => {
                      setCategorySubtypeDraft(value);
                      setCategoryMessage(null);
                    }}
                    onSave={() => void saveCategoryClassification()}
                    onOpenAudit={() => onNavigate("categoryAudit")}
                  />
                ),
              },
              {
                id: "path",
                label: "Path",
                hint: "Absolute path for this indexed file.",
                defaultCollapsed: true,
                children: <div className="path-card">{selected.path}</div>,
              },
            ]
          : []),
      ]
    : [];
  // ─── Sheet sections — view-aware ──────────────────────────────────────────
  // health: genuinely deeper diagnostics not shown in the sidebar
  //   • file path + size + modified date (shown nowhere else in Casual)
  //   • version signals with source + confidence (only in power view)
  //   • last-checked-at + watch capability (never shown anywhere)
  //   • full warnings list uncapped for all views
  // inspect: the file's embedded identity and structural facts
  //   • all insights (creator hints, version numbers, embedded names, etc.)
  //   • file path (shown in sidebar only for power)
  // edit: creator learning + category override (always the same — interactive)
  // ─────────────────────────────────────────────────────────────────────────

  const librarySheetSections =
    activeLibrarySheet && selected
      ? libraryInspectorSections.filter((section) => {
          if (activeLibrarySheet === "health") {
            // health = deep diagnostics:
            // Casual: path/size/date (genuinely new) + full warnings (uncapped)
            // Seasoned: + bundle info + watch signals (versionSignals)
            // Creator: + watch capability + last-checked-at
            if (isCasualView) {
              return ["preflight", "safety", "updatesHint"].includes(section.id);
            }
            if (isPowerView) {
              return ["preflight", "safety", "updatesHint", "facts", "tray-context", "whats-inside", "attribution", "compatibility"].includes(section.id);
            }
            // Seasoned
            return ["preflight", "safety", "updatesHint"].includes(section.id);
          }

          if (activeLibrarySheet === "inspect") {
            // inspect = file's full story: facts + type-aware insight sections + path
            if (isCasualView) {
              return ["facts"].includes(section.id);
            }
            if (isPowerView) {
              return [
                "facts",
                "tray-context",
                "whats-inside",
                "attribution",
                "compatibility",
                "relationships",
                "path",
              ].includes(section.id);
            }
            return [
              "facts",
              "tray-context",
              "whats-inside",
              "attribution",
              "compatibility",
              "relationships",
            ].includes(section.id);
          }

          // edit: always creator + category
          return ["creator", "category"].includes(section.id);
        })
      : [];

  return (
    <>
    <Workbench
      fullHeight
      className={`library-workbench${inspectorCollapsed ? " is-inspector-collapsed" : ""}`}
      data-library-atmosphere={libraryAtmosphere ? "cozy" : "standard"}
    >
      <WorkbenchStage className="library-stage-shell">
        <LibraryTopStrip
          userView={userView}
          search={search}
          activeFilterCount={activeFilterCount}
          drawerOpen={moreFiltersOpen}
          watchFilter={watchFilter}
          sortBy={sortBy}
          librarySummary={librarySummary}
          facets={facets}
          viewMode={viewMode}
          pageSize={pageSize}
          densityValue={densityValue}
          filtersCollapsed={libraryFiltersCollapsed}
          atmosphereEnabled={libraryAtmosphere}
          onPageSizeChange={(v) => { setPageSize(v); setPage(0); }}
          onDensityChange={setDensityValue}
          onFiltersCollapsedChange={setLibraryFiltersCollapsed}
          onAtmosphereChange={setLibraryAtmosphere}
          onViewModeChange={setViewMode}
          filters={{
            kind,
            creator,
            source,
            subtype,
            minConfidence,
          }}
          onSearchChange={(value) => {
            setSearch(value);
            setPage(0);
          }}
          onFiltersChange={(next) => {
            if (typeof next.kind === "string") {
              setKind(next.kind);
              setSubtype("");
            }
            if (typeof next.creator === "string") setCreator(next.creator);
            if (typeof next.source === "string") setSource(next.source);
            if (typeof next.subtype === "string") setSubtype(next.subtype);
            if (typeof next.minConfidence === "string") setMinConfidence(next.minConfidence);
            setPage(0);
          }}
          onResetFilters={resetFilters}
          onDrawerToggle={() => setMoreFiltersOpen((current) => !current)}
          onWatchFilterChange={(value) => {
            setWatchFilter(value);
            setPage(0);
          }}
          onSortByChange={(value) => {
            setSortBy(value);
            setPage(0);
          }}
          onResetSort={() => {
            setSortBy("name");
            setPage(0);
          }}
        />

        <LibraryLenses onNavigate={onNavigate} />

        {selectedIds.size > 0 ? (
          <div className="library-selection-strip">
            <span className="library-selection-count">
              {selectedIds.size} selected
            </span>
            <div className="library-selection-actions">
              <button
                type="button"
                className="secondary-action"
                onClick={() => {
                  const selected = rows?.items.filter((r) => selectedIds.has(r.id)) ?? [];
                  const paths = selected.map((r) => r.path).join("\n");
                  void navigator.clipboard.writeText(paths);
                }}
                title="Copy file paths to clipboard"
              >
                Copy path{selectedIds.size > 1 ? "s" : ""}
              </button>
              <button
                type="button"
                className="secondary-action"
                onClick={() => {
                  const selected = rows?.items.filter((r) => selectedIds.has(r.id)) ?? [];
                  const names = selected.map((r) => r.filename).join("\n");
                  void navigator.clipboard.writeText(names);
                }}
                title="Copy filenames to clipboard"
              >
                Copy names
              </button>
              {selectedIds.size === 1 ? (
                <button
                  type="button"
                  className="secondary-action"
                  onClick={() => {
                    const selected = rows?.items.find((r) => selectedIds.has(r.id));
                    if (selected) {
                      void openContainingFolder(selected.path);
                    }
                  }}
                  title="Open containing folder"
                >
                  Open folder
                </button>
              ) : null}
              <button
                type="button"
                className="secondary-action"
                onClick={() => {
                  const pageIds = (rows?.items ?? []).map((r) => r.id);
                  setSelectedIds((current) => {
                    const next = new Set(current);
                    pageIds.forEach((id) => next.add(id));
                    return next;
                  });
                }}
                title="Select all items on this page"
              >
                Select all
              </button>
              {selectedIds.size > 0 && onNavigateDuplicates ? (
                <button
                  type="button"
                  className="secondary-action"
                  onClick={() => {
                    onNavigateDuplicates(Array.from(selectedIds));
                  }}
                  title="View duplicate pairs for selected files"
                >
                  Open in Duplicates
                </button>
              ) : null}
              {selectedIds.size > 0 && onNavigateWithParams ? (
                <button
                  type="button"
                  className="secondary-action"
                  onClick={() => {
                    onNavigateWithParams(
                      "updates",
                      undefined,
                      undefined,
                      undefined,
                      Array.from(selectedIds),
                    );
                  }}
                  title="Open update status for selected files"
                >
                  Open in Updates
                </button>
              ) : null}
              <button
                type="button"
                className="secondary-action"
                onClick={() => setSelectedIds(new Set())}
              >
                Clear
              </button>
            </div>
          </div>
        ) : null}

        {rows === null ? (
          <SkeletonLoader rows={8} height={44} />
        ) : viewMode === "grid" ? (
          <LibraryThumbnailGrid
            userView={userView}
            rows={rows?.items ?? []}
            selectedId={selected?.id ?? null}
            page={page}
            totalPages={totalPages}
            onSelect={(row) => void openFile(row)}
            onPrevPage={() => setPage((current) => Math.max(current - 1, 0))}
            onNextPage={() => setPage((current) => current + 1)}
          />
        ) : viewMode === "folders" ? (
          <div className="library-folders-layout">
            <div className="library-folder-tree-pane">
              {/*
                Phase 5ac: Cold start — no tree cached AND nothing loaded yet.
                Show skeleton rows (not spinner) so the first entry has a polished feel.
                After first load, prevTreeCacheRef is always warm (background preloader
                keeps folder metadata populated while in list/grid mode).
              */}
              {!prevTreeCacheRef.current && !folderTreeRoots ? (
                <div className="folder-tree-skeleton" aria-label="Loading folder tree">
                  <div className="folder-tree-skeleton-row">
                    <div className="folder-tree-skeleton-row__chevron" />
                    <div className="folder-tree-skeleton-row__icon" />
                    <div className="folder-tree-skeleton-row__label" style={{ width: "60px" }} />
                  </div>
                  <div className="folder-tree-skeleton-row folder-tree-skeleton-row--l1">
                    <div className="folder-tree-skeleton-row__chevron" />
                    <div className="folder-tree-skeleton-row__icon" />
                    <div className="folder-tree-skeleton-row__label" style={{ width: "90px" }} />
                  </div>
                  <div className="folder-tree-skeleton-row folder-tree-skeleton-row--l1">
                    <div className="folder-tree-skeleton-row__chevron" />
                    <div className="folder-tree-skeleton-row__icon" />
                    <div className="folder-tree-skeleton-row__label" style={{ width: "120px" }} />
                  </div>
                  <div className="folder-tree-skeleton-row folder-tree-skeleton-row--l2">
                    <div className="folder-tree-skeleton-row__chevron" />
                    <div className="folder-tree-skeleton-row__icon" />
                    <div className="folder-tree-skeleton-row__label" style={{ width: "80px" }} />
                  </div>
                  <div className="folder-tree-skeleton-row folder-tree-skeleton-row--l2">
                    <div className="folder-tree-skeleton-row__chevron" />
                    <div className="folder-tree-skeleton-row__icon" />
                    <div className="folder-tree-skeleton-row__label" style={{ width: "110px" }} />
                  </div>
                </div>
              ) : null}
              {/*
                Phase 5ac: Show tree immediately — either fresh (folderTreeRoots) or
                cached (prevTreeCacheRef.current during a warm reload).
                No spinner, no "Building folder tree…" text — the tree feels instant.
              */}
              {(folderTreeRoots ?? prevTreeCacheRef.current) && showModsFolderRoot ? (
                <FolderTreePane
                  tree={(folderTreeRoots ?? prevTreeCacheRef.current)!.mods}
                  activePath={activeFolderPath}
                  onNavigate={(path) => setActiveFolderPath(path)}
                />
              ) : null}
              {(folderTreeRoots ?? prevTreeCacheRef.current) && showTrayFolderRoot ? (
                <FolderTreePane
                  tree={(folderTreeRoots ?? prevTreeCacheRef.current)!.tray}
                  activePath={activeFolderPath}
                  onNavigate={(path) => setActiveFolderPath(path)}
                />
              ) : null}
            </div>
            <FolderContentPane
              userView={userView}
              folderPath={activeFolderPath}
              subfolders={folderContents.subfolders}
              files={folderContents.files}
              rootFiles={folderContents.rootFiles}
              tree={syntheticRoot}
              onNavigate={(path) => setActiveFolderPath(path)}
              onSelectFile={(row) => void openFile(row)}
              selectedFile={selected}
            />
          </div>
        ) : (
          <LibraryCollectionTable
            userView={userView}
            rows={rows?.items ?? []}
            selectedId={selected?.id ?? null}
            selectedIds={selectedIds}
            page={page}
            totalPages={totalPages}
            onSelect={(row) => void openFile(row)}
            onToggleSelect={(id) => {
              setSelectedIds((prev) => {
                const next = new Set(prev);
                if (next.has(id)) {
                  next.delete(id);
                } else {
                  next.add(id);
                }
                return next;
              });
            }}
            onPrevPage={() => setPage((current) => Math.max(current - 1, 0))}
            onNextPage={() => setPage((current) => current + 1)}
          />
        )}
      </WorkbenchStage>

      {!inspectorCollapsed ? (
        <button
          type="button"
          className="library-inspector-backdrop"
          aria-label="Close inspector overlay"
          onClick={() => setInspectorCollapsed(true)}
        />
      ) : null}

      {/* Right inspector panel */}
      <WorkbenchInspector
        className="library-inspector-shell"
        width={libraryDetailWidth}
        minWidth={300}
        maxWidth={480}
        onWidthChange={setLibraryDetailWidth}
        collapsible
        collapsed={inspectorCollapsed}
        onCollapse={setInspectorCollapsed}
      >
        <ErrorBoundary
          fallback={
            <div style={{ padding: "1rem", color: "var(--text-dim, #7f928a)", fontSize: "0.82rem" }}>
              Details unavailable.
            </div>
          }
        >
          <LibraryDetailsPanel
            userView={userView}
            selectedFile={selected}
            onOpenInspectDetails={() => setActiveLibrarySheet("inspect")}
            onOpenHealthDetails={() => setActiveLibrarySheet("health")}
            onOpenNeedsReview={
              canOpenNeedsReview
                ? () => {
                    if (!selected) {
                      return;
                    }

                    if (onNavigateWithParams) {
                      onNavigateWithParams("review", undefined, undefined, selected.id);
                      return;
                    }

                    onNavigate("review");
                  }
                : undefined
            }
            onOpenDuplicates={
              onNavigateDuplicates && selected
                ? () => onNavigateDuplicates([selected.id])
                : undefined
            }
            onOpenEditDetails={() => setActiveLibrarySheet("edit")}
            onOpenUpdates={() => {
              if (!selected || !onNavigateWithParams || !updatesTarget) {
                return;
              }

              onNavigateWithParams(
                "updates",
                updatesTarget.mode,
                undefined,
                selected.id,
              );
            }}
            onOpenFolder={(path) => {
              void openContainingFolder(path);
            }}
            relationship={relationship}
            folderName={folderName}
            folderSummary={folderSummary}
            folderPath={activeFolderPath}
            folderFullPath={folderFullPath}
            headerRight={
              <button
                type="button"
                className="inspector-collapse-btn"
                onClick={() => setInspectorCollapsed(true)}
                aria-label="Collapse inspector"
                title="Collapse inspector"
              >
                <PanelLeftClose size={16} strokeWidth={2} />
              </button>
            }
          />
        </ErrorBoundary>
      </WorkbenchInspector>
    </Workbench>

      <LibraryDetailSheet
        open={Boolean(activeLibrarySheet && selected)}
        mode={activeLibrarySheet}
        selectedFile={selected}
        sections={librarySheetSections}
        userView={userView}
        onClose={() => setActiveLibrarySheet(null)}
        relationship={relationship}
        folderName={folderName}
      />
    </>
  );
}

function CreatorLearningBlock({
  userView,
  creatorDraft,
  aliasDraft,
  lockPreference,
  preferredPathDraft,
  savingCreator,
  creatorMessage,
  suggestions,
  creatorLearning,
  onCreatorDraftChange,
  onAliasDraftChange,
  onLockPreferenceChange,
  onPreferredPathChange,
  onSelectSuggestion,
  onSave,
  onOpenAudit,
}: {
  userView: UserView;
  creatorDraft: string;
  aliasDraft: string;
  lockPreference: boolean;
  preferredPathDraft: string;
  savingCreator: boolean;
  creatorMessage: string | null;
  suggestions: string[];
  creatorLearning: CreatorLearningInfo;
  onCreatorDraftChange: (value: string) => void;
  onAliasDraftChange: (value: string) => void;
  onLockPreferenceChange: (value: boolean) => void;
  onPreferredPathChange: (value: string) => void;
  onSelectSuggestion: (value: string) => void;
  onSave: () => void;
  onOpenAudit: () => void;
}) {
  const showAdvanced = userView !== "beginner";

  return (
    <div className="creator-learning-block">
      <div className="creator-learning-header">
        <div className="section-label">
          {userView === "beginner" ? "Set creator" : "Creator learning"}
        </div>
        {creatorLearning.lockedByUser ? (
          <span className="ghost-chip">
            {userView === "beginner" ? "saved folder" : "locked route"}
          </span>
        ) : null}
      </div>

      <div className="learning-intro">
        <strong>
          {userView === "beginner"
            ? "Use this when the creator is wrong or missing."
            : "Save the creator for this file."}
        </strong>
        <span>
          {userView === "beginner"
            ? "Saving here helps future scans recognize this creator again."
            : "This saves a creator name or extra clue and reuses it in later scans."}
        </span>
      </div>

      {suggestions.length ? (
        <div className="creator-suggestion-strip">
          {suggestions.map((value) => (
            <button
              key={value}
              type="button"
              className={`creator-suggestion ${creatorDraft === value ? "is-active" : ""}`}
              onClick={() => onSelectSuggestion(value)}
              title={`Use ${value}`}
            >
              {value}
            </button>
          ))}
        </div>
      ) : null}

      <div className={`creator-learning-grid ${showAdvanced ? "" : "is-compact"}`}>
        <label className="field">
          <span>Creator</span>
          <input
            value={creatorDraft}
            onChange={(event) => onCreatorDraftChange(event.target.value)}
            placeholder={userView === "beginner" ? "Creator name" : "Creator"}
          />
        </label>

        {showAdvanced ? (
          <label className="field">
            <span>Also save this clue</span>
            <input
              value={aliasDraft}
              onChange={(event) => onAliasDraftChange(event.target.value)}
              placeholder="[creator] / file tag"
            />
          </label>
        ) : null}
      </div>

      {showAdvanced ? (
        <>
          <label className="creator-toggle">
            <input
              type="checkbox"
              checked={lockPreference}
              onChange={(event) => onLockPreferenceChange(event.target.checked)}
            />
            <span>Lock this creator to one preview folder</span>
          </label>

          {lockPreference ? (
            <label className="field">
              <span>Preferred path</span>
              <input
                value={preferredPathDraft}
                onChange={(event) => onPreferredPathChange(event.target.value)}
                placeholder="Relative to Mods or Tray root"
              />
            </label>
          ) : null}
        </>
      ) : null}

      {creatorLearning.learnedAliases.length ? (
        <div className="creator-known-strip">
          {creatorLearning.learnedAliases.map((alias) => (
            <span key={alias} className="ghost-chip">
              {alias}
            </span>
          ))}
        </div>
      ) : null}

      <div className="creator-learning-actions">
        <button
          type="button"
          className="primary-action"
          disabled={!creatorDraft.trim() || savingCreator}
          onClick={onSave}
        >
          {savingCreator
            ? "Saving..."
            : userView === "beginner"
              ? "Save creator"
              : "Save creator"}
        </button>
        <button type="button" className="secondary-action" onClick={onOpenAudit}>
          {userView === "beginner" ? "Fix many creators" : "Open creator batches"}
        </button>
        {creatorMessage ? <span className="creator-learning-message">{creatorMessage}</span> : null}
      </div>
    </div>
  );
}

function CategoryOverrideBlock({
  userView,
  kindOptions,
  categoryKindDraft,
  categorySubtypeDraft,
  categoryMessage,
  savingCategory,
  categoryOverride,
  onKindChange,
  onSubtypeChange,
  onSave,
  onOpenAudit,
}: {
  userView: UserView;
  kindOptions: string[];
  categoryKindDraft: string;
  categorySubtypeDraft: string;
  categoryMessage: string | null;
  savingCategory: boolean;
  categoryOverride: CategoryOverrideInfo;
  onKindChange: (value: string) => void;
  onSubtypeChange: (value: string) => void;
  onSave: () => void;
  onOpenAudit: () => void;
}) {
  const showSubtype = userView !== "beginner";

  return (
    <div className="category-override-block">
      <div className="creator-learning-header">
        <div className="section-label">
          {userView === "beginner" ? "Set type" : "Type override"}
        </div>
        {categoryOverride.savedByUser ? (
          <span className="ghost-chip">
            {userView === "beginner" ? "saved" : "manual"}
          </span>
        ) : null}
      </div>

      <div className="learning-intro">
        <strong>
          {userView === "beginner"
            ? "Use this when the type looks wrong."
            : "Set the type and subtype when the automatic guess is off."}
        </strong>
        <span>
          {userView === "beginner"
            ? "Saving here changes the label SimSuite uses later. It does not move the file yet."
            : "This changes the library label and future guesses. Moves still happen only from Organize."}
        </span>
      </div>

      <div className={`creator-learning-grid ${showSubtype ? "" : "is-compact"}`}>
        <label className="field">
          <span>Type</span>
          <select
            value={categoryKindDraft}
            onChange={(event) => onKindChange(event.target.value)}
          >
            <option value="">{userView === "beginner" ? "Choose a type" : "Select type"}</option>
            {kindOptions.map((item) => (
              <option key={item} value={item}>
                {friendlyTypeLabel(item)}
              </option>
            ))}
          </select>
        </label>

        {showSubtype ? (
          <label className="field">
            <span>Subtype</span>
            <input
              value={categorySubtypeDraft}
              onChange={(event) => onSubtypeChange(event.target.value)}
              placeholder="Optional subtype"
            />
          </label>
        ) : null}
      </div>

      <div className="creator-learning-actions">
        <button
          type="button"
          className="primary-action"
          disabled={!categoryKindDraft.trim() || savingCategory}
          onClick={onSave}
        >
          {savingCategory
            ? "Saving..."
            : userView === "beginner"
              ? "Save type"
              : "Save type"}
        </button>
        <button type="button" className="secondary-action" onClick={onOpenAudit}>
          {userView === "beginner" ? "Fix many types" : "Open type batches"}
        </button>
        {categoryMessage ? <span className="creator-learning-message">{categoryMessage}</span> : null}
      </div>
    </div>
  );
}

function DetailRow({
  label,
  value,
  mono,
}: {
  label: string;
  value: string | ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="detail-row">
      <span className="detail-row-label">{label}</span>
      <strong className={`detail-row-value${mono ? " mono-text" : ""}`}>
        <span className="detail-row-value-content">{value}</span>
      </strong>
    </div>
  );
}

function collectPlayerFacingNames(detail: FileDetail) {
  const normalizedFilename = normalizeForNameComparison(detail.filename);

  return detail.insights.embeddedNames
    .map((value) => value.trim())
    .filter((value) => {
      if (!value || value.length < 3 || value.length > 72) {
        return false;
      }
      if (/^0x[0-9a-f]+$/i.test(value) || /[\\/]/.test(value)) {
        return false;
      }

      const normalizedValue = normalizeForNameComparison(value);
      if (!normalizedValue || normalizedValue === normalizedFilename) {
        return false;
      }

      const letters = value.match(/[a-z]/gi)?.length ?? 0;
      return letters >= 3;
    })
    .filter((value, index, values) =>
      values.findIndex((candidate) => candidate.toLowerCase() === value.toLowerCase()) === index,
    )
    .slice(0, 4);
}

function normalizeForNameComparison(value: string) {
  return value
    .replace(/\.[^.]+$/, "")
    .replace(/[_\-\s]+/g, "")
    .toLowerCase()
    .trim();
}

function formatPlayerInstalledVersion(summary: InstalledVersionSummary | null) {
  if (!summary?.version?.trim()) {
    return "Not confirmed yet";
  }

  return hasConfirmedInstalledVersion(summary)
    ? summary.version
    : "Not confirmed yet";
}

function hasConfirmedInstalledVersion(summary: InstalledVersionSummary | null) {
  return Boolean(
    summary?.version?.trim() &&
      (summary.confidence === "exact" || summary.confidence === "strong"),
  );
}

function formatInstalledVersionValue(value: string | null) {
  return value?.trim() ? value : "Not clear yet";
}

function watchStatusLabel(status: NonNullable<FileDetail["watchResult"]>["status"]) {
  switch (status) {
    case "current":
      return "Checked recently";
    case "exact_update_available":
      return "Update may be available";
    case "possible_update":
      return "Possible update";
    case "check_failed":
      return "Could not check";
    case "reminder_only":
      return "Reminder only";
    case "unknown":
      return "Manual review needed";
    case "not_watched":
    default:
      return "No update source";
  }
}

function versionConfidenceLabel(confidence: VersionConfidence) {
  switch (confidence) {
    case "exact":
      return "Exact";
    case "strong":
      return "Strong";
    case "medium":
      return "Medium";
    case "weak":
      return "Weak";
    default:
      return "Unknown";
  }
}

function getNeedsReviewSignals(file: FileDetail): NonNullable<FileDetail["problemSignals"]> {
  return (file.problemSignals ?? []).filter(
    (signal) => signal.destination === "review" && signal.showInNeedsReview,
  );
}

function getUpdatesWorkspaceTarget(file: FileDetail): {
  mode: "watching" | "setup" | "attention" | "reminders";
} {
  const watchResult = file.watchResult;

  if (!watchResult?.sourceKind) {
    return { mode: "setup" };
  }

  if (watchResult.capability === "saved_reference_only") {
    return { mode: "reminders" };
  }

  if (watchResult.capability === "provider_required") {
    return { mode: "attention" };
  }

  switch (watchResult.status) {
    case "exact_update_available":
    case "possible_update":
    case "check_failed":
    case "unknown":
      return { mode: "attention" };
    case "reminder_only":
      return { mode: "reminders" };
    case "current":
    case "not_watched":
      return { mode: "watching" };
    default:
      return { mode: "attention" };
  }
}

function formatBytes(size: number) {
  if (size < 1024) {
    return `${size} B`;
  }

  if (size < 1024 * 1024) {
    return `${(size / 1024).toFixed(1)} KB`;
  }

  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function confidenceTone(confidence: number) {
  if (confidence >= 0.85) {
    return "good";
  }

  if (confidence >= 0.6) {
    return "medium";
  }

  return "low";
}
