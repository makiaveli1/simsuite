import { useEffect, useRef, type CSSProperties } from "react";
import { ArrowUpDown, ChevronDown, Folder, Grid3X3, LayoutList, Search, SlidersHorizontal, Sparkles, X } from "lucide-react";
import type { LibraryFacets, LibrarySortField, LibrarySummary, LibraryWatchFilter, UserView } from "../../lib/types";
import { libraryViewFlags } from "./libraryDisplay";
import { friendlyTypeLabel } from "../../lib/uiLanguage";

type WatchFilter = LibraryWatchFilter;
type SortField = LibrarySortField;

const WATCH_FILTER_OPTIONS: { value: WatchFilter; label: string }[] = [
  { value: "all", label: "All signals" },
  { value: "has_updates", label: "Possible updates" },
  { value: "needs_attention", label: "Needs review" },
  { value: "not_tracked", label: "No update source" },
  { value: "duplicates", label: "Duplicates" },
];

const SORT_OPTIONS: { value: SortField; label: string }[] = [
  { value: "name", label: "Name" },
  { value: "creator", label: "Creator" },
  { value: "recently_modified", label: "Recently Modified" },
  { value: "has_updates_first", label: "Update leads first" },
];

const CONFIDENCE_OPTIONS = [
  { value: "", label: "Any match" },
  { value: "0.35", label: "35%+" },
  { value: "0.55", label: "55%+" },
  { value: "0.75", label: "75%+" },
] as const;

export interface LibraryToolbarFilters {
  kind: string;
  creator: string;
  source: string;
  subtype: string;
  minConfidence: string;
}

interface LibraryTopStripProps {
  userView: UserView;
  activeFilterCount: number;
  search: string;
  sortBy: SortField;
  watchFilter: WatchFilter;
  filters: LibraryToolbarFilters;
  facets: LibraryFacets | null;
  drawerOpen: boolean;
  librarySummary: LibrarySummary | null;
  viewMode: "list" | "grid" | "folders";
  pageSize: number;
  densityValue: number;
  filtersCollapsed: boolean;
  atmosphereEnabled: boolean;
  onPageSizeChange: (value: number) => void;
  onDensityChange: (value: number) => void;
  onFiltersCollapsedChange: (collapsed: boolean) => void;
  onAtmosphereChange: (enabled: boolean) => void;
  onSearchChange: (value: string) => void;
  onSortByChange: (value: SortField) => void;
  onResetSort: () => void;
  onWatchFilterChange: (value: WatchFilter) => void;
  onFiltersChange: (next: Partial<LibraryToolbarFilters>) => void;
  onDrawerToggle: () => void;
  onResetFilters: () => void;
  onViewModeChange: (mode: "list" | "grid" | "folders") => void;
}

function clampDensity(value: number) {
  return Math.max(0, Math.min(100, value));
}

function sourceLabel(source: string) {
  if (!source) return "";
  if (source === "mods") return "Mods";
  if (source === "tray") return "Tray";
  return source;
}

function watchFilterLabel(value: WatchFilter) {
  return WATCH_FILTER_OPTIONS.find((option) => option.value === value)?.label ?? value;
}

function sortLabel(value: SortField) {
  return SORT_OPTIONS.find((option) => option.value === value)?.label ?? value;
}

export function LibraryTopStrip({
  userView,
  activeFilterCount,
  search,
  sortBy,
  watchFilter,
  filters,
  facets,
  drawerOpen,
  librarySummary,
  viewMode,
  onSearchChange,
  onSortByChange,
  onResetSort,
  onWatchFilterChange,
  onFiltersChange,
  onDrawerToggle,
  onResetFilters,
  onViewModeChange,
  pageSize,
  onPageSizeChange,
  densityValue,
  onDensityChange,
  filtersCollapsed,
  atmosphereEnabled,
  onFiltersCollapsedChange,
  onAtmosphereChange,
}: LibraryTopStripProps) {
  const flags = libraryViewFlags(userView);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const filterButtonRef = useRef<HTMLButtonElement | null>(null);
  const firstDrawerControlRef = useRef<HTMLSelectElement | null>(null);
  const previousDrawerOpenRef = useRef(drawerOpen);
  const filterPanelId = "library-filter-panel";
  const filtersExpanded = !filtersCollapsed;
  const normalizedDensity = clampDensity(densityValue);
  const densityStyle = {
    "--density-position": `${normalizedDensity}%`,
  } as CSSProperties;
  const hasActiveFilters = activeFilterCount > 0;
  const drawerFilterCount = [filters.creator, filters.source, filters.minConfidence, filters.subtype].filter(Boolean).length;
  const sortIsActive = sortBy !== "name";
  const activeDrawerFilters = [
    filters.creator
      ? { key: "creator", label: `Creator: ${filters.creator}`, clear: () => onFiltersChange({ creator: "" }) }
      : null,
    filters.source
      ? { key: "source", label: `Source: ${sourceLabel(filters.source)}`, clear: () => onFiltersChange({ source: "" }) }
      : null,
    filters.minConfidence
      ? {
          key: "minConfidence",
          label: `Confidence: ${Math.round(Number(filters.minConfidence) * 100)}%+`,
          clear: () => onFiltersChange({ minConfidence: "" }),
        }
      : null,
    filters.subtype
      ? { key: "subtype", label: `Subtype: ${filters.subtype}`, clear: () => onFiltersChange({ subtype: "" }) }
      : null,
  ].filter(Boolean) as { key: string; label: string; clear: () => void }[];
  const activeFilterPills = [
    search.trim()
      ? { key: "search", label: `Search: ${search.trim()}`, clear: () => onSearchChange("") }
      : null,
    filters.kind
      ? { key: "kind", label: `Type: ${friendlyTypeLabel(filters.kind)}`, clear: () => onFiltersChange({ kind: "" }) }
      : null,
    watchFilter !== "all"
      ? { key: "signal", label: `Signal: ${watchFilterLabel(watchFilter)}`, clear: () => onWatchFilterChange("all") }
      : null,
    ...activeDrawerFilters,
  ].filter(Boolean) as { key: string; label: string; clear: () => void }[];
  const showActiveStateRow = activeFilterPills.length > 0 || sortIsActive;
  const activeFilterBadgeCount = activeFilterPills.length;

  const toggleFiltersExpanded = () => {
    if (filtersExpanded && drawerOpen) {
      onDrawerToggle();
    }

    onFiltersCollapsedChange(filtersExpanded);
  };

  useEffect(() => {
    function handleLibrarySearchShortcut(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.altKey ||
        !(event.ctrlKey || event.metaKey) ||
        event.key.toLowerCase() !== "f"
      ) {
        return;
      }

      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target !== searchInputRef.current &&
        target.closest("input, textarea, select, [contenteditable='true']")
      ) {
        return;
      }

      event.preventDefault();
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    }

    window.addEventListener("keydown", handleLibrarySearchShortcut);
    return () => window.removeEventListener("keydown", handleLibrarySearchShortcut);
  }, []);

  useEffect(() => {
    if (drawerOpen && !previousDrawerOpenRef.current) {
      firstDrawerControlRef.current?.focus();
    }

    if (!drawerOpen && previousDrawerOpenRef.current) {
      filterButtonRef.current?.focus();
    }

    previousDrawerOpenRef.current = drawerOpen;
  }, [drawerOpen]);

  return (
    <div className={`library-top-strip library-top-strip--${userView}`}>
      {/* ── Primary row: search + core controls + density widget ── */}
      <div className="library-toolbar-row library-command-row">
        <label className="field library-toolbar-search">
          <span className="sr-only">Search by file or creator</span>
          <div className="downloads-search-input">
            <Search size={14} strokeWidth={2} />
            <input
              ref={searchInputRef}
              value={search}
              onChange={(event) => onSearchChange(event.target.value)}
              placeholder="Search name or creator"
              aria-label="Search library"
              aria-keyshortcuts="Control+F Meta+F"
              title="Focus My Mods search with Ctrl+F or Command+F"
            />
            {search ? (
              <button
                type="button"
                className="search-clear"
                onClick={() => onSearchChange("")}
                aria-label="Clear search"
              >
                <X size={12} strokeWidth={2} />
              </button>
            ) : null}
          </div>
        </label>

        <div className="library-toolbar-actions library-command-actions">
          {/* UX plan U6b: controls group by job. Organize (sort + filters)
              leads; layout and view settings follow, separated by a divider. */}
          <div className="library-strip-zone" role="group" aria-label="Sort and filters">
            <div className="library-sort-control" aria-label="Sort library">
              <ArrowUpDown size={13} strokeWidth={2} />
              <select
                value={sortBy}
                onChange={(event) => onSortByChange(event.target.value as SortField)}
                aria-label="Sort by"
              >
                {SORT_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>{opt.label}</option>
                ))}
              </select>
            </div>

            <button
              type="button"
              className={`library-filter-toggle${filtersExpanded ? " is-open" : ""}${activeFilterBadgeCount > 0 ? " has-active-filters" : ""}`}
              onClick={toggleFiltersExpanded}
              aria-expanded={filtersExpanded}
              aria-controls={filterPanelId}
              aria-label={`${filtersExpanded ? "Hide" : "Show"} filters${activeFilterBadgeCount > 0 ? `, ${activeFilterBadgeCount} active` : ""}`}
            >
              <SlidersHorizontal size={13} strokeWidth={2} aria-hidden="true" />
              Filters
              {activeFilterBadgeCount > 0 ? (
                <span className="library-filter-toggle__badge">{activeFilterBadgeCount}</span>
              ) : null}
              <ChevronDown
                size={12}
                strokeWidth={2}
                className="library-filter-toggle__caret"
                aria-hidden="true"
              />
            </button>

            {filtersExpanded && flags.showAdvancedFilters ? (
              <button
                ref={filterButtonRef}
                type="button"
                className={`library-advanced-btn${drawerOpen ? " is-active" : ""}`}
                onClick={onDrawerToggle}
                aria-expanded={drawerOpen}
                aria-controls="library-filter-drawer"
              >
                <SlidersHorizontal size={13} strokeWidth={2} />
                Advanced
                {drawerFilterCount > 0 ? (
                  <span className="active-badge">{drawerFilterCount}</span>
                ) : null}
                <ChevronDown
                  size={12}
                  strokeWidth={2}
                  className={`library-advanced-btn__caret${drawerOpen ? " is-open" : ""}`}
                  aria-hidden="true"
                />
              </button>
            ) : null}
          </div>

          <div className="library-strip-zone" role="group" aria-label="Layout and view">
            {/* ── Items per page — sits with layout controls, not filters ── */}
            <div className="library-page-size-control" aria-label="Items per page">
              <select
                value={pageSize}
                onChange={(event) => onPageSizeChange(Number(event.target.value))}
                aria-label="Items per page"
              >
                {[50, 100, 250, 500].map((n) => (
                  <option key={n} value={n}>{n}</option>
                ))}
              </select>
            </div>

            <div className="library-view-toggle" role="group" aria-label="View mode">
              <button
                type="button"
                className={`library-view-btn${viewMode === "grid" ? " is-active" : ""}`}
                onClick={() => onViewModeChange("grid")}
                aria-label="Grid view"
                aria-pressed={viewMode === "grid"}
              >
                <Grid3X3 size={15} strokeWidth={2} />
              </button>
              <button
                type="button"
                className={`library-view-btn${viewMode === "list" ? " is-active" : ""}`}
                onClick={() => onViewModeChange("list")}
                aria-label="List view"
                aria-pressed={viewMode === "list"}
              >
                <LayoutList size={15} strokeWidth={2} />
              </button>
              <button
                type="button"
                className={`library-view-btn${viewMode === "folders" ? " is-active" : ""}`}
                onClick={() => onViewModeChange("folders")}
                aria-label="Folders view"
                aria-pressed={viewMode === "folders"}
              >
                <Folder size={15} strokeWidth={2} />
              </button>
            </div>

            {/* ── Grid card size — continuous rail with visible handle ── */}
            {viewMode === "grid" && (
              <div className="library-density-rail" role="group" aria-label="Grid card size">
                <span className="density-rail-label">Size</span>
                <Grid3X3
                  size={12}
                  strokeWidth={1.8}
                  className="density-rail-icon density-rail-icon--small"
                  aria-hidden="true"
                />
                <div className="density-rail-track" style={densityStyle}>
                  <div className="density-rail-fill" aria-hidden="true" />
                  <span className="density-rail-thumb" aria-hidden="true">
                    <span />
                  </span>
                  <input
                    type="range"
                    min="0"
                    max="100"
                    step="1"
                    value={normalizedDensity}
                    onChange={(event) => onDensityChange(clampDensity(Number(event.target.value)))}
                    className="density-rail-slider"
                    aria-label="Grid card size"
                    aria-valuetext={`${Math.round(normalizedDensity)} percent card size`}
                  />
                </div>
                <Grid3X3
                  size={16}
                  strokeWidth={1.8}
                  className="density-rail-icon density-rail-icon--large"
                  aria-hidden="true"
                />
              </div>
            )}
          </div>
        </div>
      </div>

      <div
        id={filterPanelId}
        className={`library-filter-collapse-shell${filtersExpanded ? " is-expanded" : " is-collapsed"}`}
        aria-hidden={!filtersExpanded}
      >
        <div className="library-filter-collapse-inner">
          {/* ── Quick filters row: kind chips + watch chips (secondary, visually subordinate) ── */}
          <div className="library-browse-row library-filter-deck" aria-label="Library filters">
            <div className="library-filter-group library-browse-group library-browse-group--kinds" role="group" aria-label="Filter by type">
              <div className="library-filter-group-header">
                <span className="library-browse-label">Types</span>
              </div>
              <div className="library-filter-chip-row">
                <button
                  type="button"
                  className={`library-kind-chip${filters.kind === "" ? " is-active" : ""}`}
                  onClick={() => onFiltersChange({ kind: "" })}
                  aria-pressed={filters.kind === ""}
                  title="Show all types"
                >
                  All types
                </button>
                {facets?.kinds.map((kind) => {
                  const cssClass = `type-pill--${kind.charAt(0).toLowerCase() + kind.slice(1)}`;
                  const isActive = filters.kind === kind;
                  return (
                    <button
                      key={kind}
                      type="button"
                      className={`library-kind-chip ${cssClass}${isActive ? " is-active" : ""}`}
                      onClick={() => onFiltersChange({ kind: isActive ? "" : kind })}
                      aria-pressed={isActive}
                      title={isActive ? `Showing ${friendlyTypeLabel(kind)} - click to clear` : `Show ${friendlyTypeLabel(kind)}`}
                    >
                      {friendlyTypeLabel(kind)}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Contextual subtype chips — only in grid view, when a kind is active */}
            {viewMode === 'grid' && filters.kind && facets?.subtypes && facets.subtypes.length > 0 && (
              <div className="library-browse-sep" aria-hidden="true" />
            )}
            {viewMode === 'grid' && filters.kind && facets?.subtypes && facets.subtypes.length > 0 && (
              <div className="library-filter-group library-subtype-chips" role="group" aria-label="Filter by subtype">
                {facets.subtypes.map((s) => {
                  const isActive = filters.subtype === s;
                  return (
                    <button
                      key={s}
                      type="button"
                      className={`library-subtype-chip${isActive ? " is-active" : ""}`}
                      onClick={() => onFiltersChange({ subtype: isActive ? "" : s })}
                      aria-pressed={isActive}
                      title={isActive ? `Showing ${s} - click to clear` : `Show ${s}`}
                    >
                      {s}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="library-browse-sep" aria-hidden="true" />

            <div className="library-filter-group library-browse-group library-browse-group--watch" role="group" aria-label="Filter by signal">
              <div className="library-filter-group-header">
                <span className="library-browse-label">Signals</span>
              </div>
              <div className="library-filter-chip-row">
                {WATCH_FILTER_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    className={`library-quick-chip${watchFilter === opt.value ? " is-active" : ""}`}
                    onClick={() => onWatchFilterChange(opt.value)}
                    aria-pressed={watchFilter === opt.value}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {librarySummary ? (
              <div className="library-browse-summary" aria-label="Library health summary">
                {librarySummary.tracked > 0 && (
                  <span className="library-summary-pill">
                    <strong>{librarySummary.tracked.toLocaleString()}</strong> tracked
                  </span>
                )}
                {librarySummary.hasUpdates > 0 && (
                  <span className="library-summary-pill has-updates">
                    <strong>{librarySummary.hasUpdates.toLocaleString()}</strong> update leads
                  </span>
                )}
                {librarySummary.needsReview > 0 && (
                  <span className="library-summary-pill needs-review">
                    <strong>{librarySummary.needsReview.toLocaleString()}</strong> review
                  </span>
                )}
              </div>
            ) : null}
          </div>

          {showActiveStateRow ? (
            <div className="library-active-filter-row" aria-label="Active Library filters">
              {activeFilterPills.length > 0 ? (
                <>
                  <span className="library-active-filter-row__label">Showing</span>
                  <div className="library-active-filter-pills">
                    {activeFilterPills.map((filter) => (
                      <button
                        key={filter.key}
                        type="button"
                        className="library-active-filter-pill"
                        onClick={filter.clear}
                        aria-label={`Clear ${filter.label}`}
                        title={`Clear ${filter.label}`}
                      >
                        {filter.label}
                        <X size={11} strokeWidth={2} />
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="library-clear-filters-button"
                    onClick={onResetFilters}
                  >
                    Clear filters
                  </button>
                </>
              ) : null}

              {sortIsActive ? (
                <div className="library-sort-state">
                  <span className="library-sort-state-pill">Sorted: {sortLabel(sortBy)}</span>
                  <button
                    type="button"
                    className="library-reset-sort-button"
                    onClick={onResetSort}
                  >
                    Reset sort
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* ── Advanced drawer: creator/source/confidence/subtype + active filter pills ── */}
          {filtersExpanded && flags.showAdvancedFilters ? (
            <div
              id="library-filter-drawer"
              className="library-filter-drawer"
              aria-hidden={!drawerOpen}
            >
              <div className="library-filter-drawer-inner">
                <label className="field library-toolbar-select">
                  <span className="sr-only">Creator</span>
                  <select
                    ref={firstDrawerControlRef}
                    id="lib-filter-creator"
                    value={filters.creator}
                    onChange={(event) => onFiltersChange({ creator: event.target.value })}
                    aria-label="Filter by creator"
                  >
                    <option value="">All creators</option>
                    {facets?.creators.map((creatorOption) => (
                      <option key={creatorOption} value={creatorOption}>{creatorOption}</option>
                    ))}
                  </select>
                </label>

                <label className="field library-toolbar-select">
                  <span className="sr-only">Source</span>
                  <select
                    id="lib-filter-source"
                    value={filters.source}
                    onChange={(event) => onFiltersChange({ source: event.target.value })}
                    aria-label="Filter by source"
                  >
                    <option value="">All sources</option>
                    <option value="mods">Mods</option>
                    <option value="tray">Tray</option>
                  </select>
                </label>

                <label className="field library-toolbar-select">
                  <span className="sr-only">Confidence</span>
                  <select
                    value={filters.minConfidence}
                    onChange={(event) => onFiltersChange({ minConfidence: event.target.value })}
                    aria-label="Minimum confidence"
                  >
                    {CONFIDENCE_OPTIONS.map((option) => (
                      <option key={option.value || "any"} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                </label>

                <label className="field library-toolbar-select">
                  <span className="sr-only">Subtype</span>
                  <select
                    value={filters.subtype}
                    onChange={(event) => onFiltersChange({ subtype: event.target.value })}
                    aria-label="Filter by subtype"
                  >
                    <option value="">All subtypes</option>
                    {facets?.subtypes.map((item) => (
                      <option key={item} value={item}>{item}</option>
                    ))}
                  </select>
                </label>

                <button
                  type="button"
                  className={`library-atmosphere-toggle${atmosphereEnabled ? " is-active" : ""}`}
                  onClick={() => onAtmosphereChange(!atmosphereEnabled)}
                  aria-pressed={atmosphereEnabled}
                  aria-label={`${atmosphereEnabled ? "Turn off" : "Turn on"} cozy Library glow`}
                  title="Warm the Library surfaces without changing data"
                >
                  <Sparkles size={13} strokeWidth={2} aria-hidden="true" />
                  <span className="library-atmosphere-toggle__copy">
                    <strong>Cozy glow</strong>
                    <span>Soft Library atmosphere</span>
                  </span>
                </button>

                {activeDrawerFilters.length > 0 && (
                  <div className="library-drawer-active-filters" aria-label="Active precision filters">
                    {activeDrawerFilters.map((filter) => (
                      <button
                        key={filter.key}
                        type="button"
                        className="library-inline-filter-pill"
                        onClick={filter.clear}
                        title={`Clear ${filter.label}`}
                      >
                        {filter.label}
                        <X size={11} strokeWidth={2} />
                      </button>
                    ))}
                  </div>
                )}

                {hasActiveFilters ? (
                  <button
                    type="button"
                    className="secondary-action library-drawer-reset"
                    onClick={onResetFilters}
                  >
                    Clear filters
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
