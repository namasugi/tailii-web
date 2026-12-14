import { For, Show } from "@solidjs/web";
import { createEffect, createMemo, createSignal } from "solid-js";
import { VList, type VListHandle } from "virtua/solid";
import { filterFolderName, filterTabLimit, hasActiveFilters, type SavedFilterTab } from "../domain/filterTabs";
import { cycleTriFilter, filterSessions, type SessionFilterState, type SessionListItem, type TriFilterState } from "../domain/sessionFilters";
import { formatLocaleTime, intlLocale, t } from "../i18n/locale";
import { sessionRecoveryText } from "./sessionRecovery";
import "./sessionFilters.css";

export interface SessionListSectionProps {
  items: readonly SessionListItem[];
  filteredItems: readonly SessionListItem[];
  filters: SessionFilterState;
  filterTabs: readonly SavedFilterTab[];
  activeFilterTabId?: string;
  modifiedFilterTabId?: string;
  openSessionKey?: string;
  searchActive: boolean;
  bodySearch: { items: readonly SessionListItem[]; query: string; loading: boolean; message?: string };
  canSearchBody: boolean;
  onFilters: (filters: SessionFilterState) => void;
  onApplyFilterTab: (id: string | null) => void;
  onSaveFilterTab: (label?: string) => SavedFilterTab | undefined;
  onUpdateFilterTab: (id: string) => SavedFilterTab | undefined;
  onRenameFilterTab: (id: string, label: string) => boolean;
  onRemoveFilterTab: (id: string) => boolean;
  onQuery: (query: string) => void;
  onSearchActive: (active: boolean) => void;
  onSearchBody: () => void;
  onOpen: (item: SessionListItem) => void;
  onTogglePin: (item: SessionListItem) => void;
}

const stateKeys = ["live", "turn", "unread", "worktree"] as const;
const providerKeys = ["claude", "codex", "api"] as const;
const filterGroups = [
  { id: "state", keys: stateKeys },
  { id: "provider", keys: providerKeys },
] as const;
type FilterKey = typeof stateKeys[number] | typeof providerKeys[number];

function filterGroupLabel(id: "state" | "provider"): string {
  return id === "state" ? t("会話の状態", "Session Status") : t("会話の種類", "Session Type");
}

function filterKeyLabel(key: FilterKey): string {
  switch (key) {
    case "live": return t("稼働中", "Live");
    case "turn": return t("要対応", "Needs Action");
    case "unread": return t("未読", "Unread");
    case "worktree": return t("ワークツリー", "Worktree");
    case "claude": return "Claude";
    case "codex": return "Codex";
    case "api": return t("API経由", "API");
  }
}

function filterModeLabel(mode: TriFilterState): string {
  switch (mode) {
    case "off": return t("指定なし", "Any");
    case "only": return t("のみ", "Only");
    case "exclude": return t("除外", "Exclude");
  }
}

const agentLabels = { claude: "Claude", codex: "Codex", agy: "Antigravity" };
const agentMarks = { claude: "CL", codex: "CX", agy: "AG" };

export function agentLabel(agent: SessionListItem["agent"]): string {
  return agentLabels[agent];
}

export function SessionAgentMark(props: { agent: SessionListItem["agent"] }) {
  return (
    <span class="agent-mark" data-agent={props.agent} role="img" aria-label={agentLabel(props.agent)}>
      {agentMarks[props.agent]}
    </span>
  );
}

export function sessionStatus(item: SessionListItem): string {
  if (item.error) return t("エラー", "Error");
  if (item.turn) return t("あなたの番", "Your turn");
  if (item.busy) return t("作業中", "Working");
  if (item.live || item.peerLive || item.peerBridged) return t("稼働中", "Live");
  return t("停止中", "Stopped");
}

export function SessionListSection(props: SessionListSectionProps) {
  let list: VListHandle | undefined;
  let section!: HTMLElement;
  let saveFlight!: HTMLSpanElement;
  let filterToggle!: HTMLButtonElement;
  let filterTray!: HTMLDivElement;
  let filterRibbon!: HTMLDivElement;
  let queryInput!: HTMLInputElement;
  let searchEye!: HTMLSpanElement;
  let manageSummary: HTMLElement | undefined;
  const [filtersOpen, setFiltersOpen] = createSignal(false);
  const [editingTab, setEditingTab] = createSignal("");
  const [deletingTab, setDeletingTab] = createSignal("");
  const [tabName, setTabName] = createSignal("");
  const [feedback, setFeedback] = createSignal("");
  const folder = () => props.filters.cwdScope ?? "";
  const query = () => props.filters.query;
  const folders = createMemo(() => [...new Set(props.items.map((item) => item.cwd).filter(Boolean))]
    .sort((left, right) => left.localeCompare(right, intlLocale())));
  const hasConditions = () => hasActiveFilters(props.filters);
  const selectedTabIndex = () => {
    if (!hasConditions()) return 0;
    const index = props.filterTabs.findIndex(tab => tab.id === props.activeFilterTabId);
    return index < 0 ? -1 : index + 1;
  };
  const tabCounts = createMemo(() => props.filterTabs.map(tab =>
    filterSessions(props.items, tab.filters, undefined, props.openSessionKey).length));
  const activeBodyQuery = createMemo(() => {
    const value = query().trim();
    return value === props.bodySearch.query ? value : "";
  });
  const bodyRows = createMemo(() => activeBodyQuery() ? props.bodySearch.items : []);
  const listRows = createMemo(() => [
    ...props.filteredItems,
    ...(activeBodyQuery() ? ["body" as const] : []),
    ...bodyRows(),
  ]);

  createEffect(
    activeBodyQuery,
    (query) => {
      if (!query) return;
      const frame = requestAnimationFrame(() => list?.scrollToIndex(props.filteredItems.length));
      return () => cancelAnimationFrame(frame);
    },
  );

  const resetScroll = () => list?.scrollToIndex(0);
  const queryChanged = (value: string) => {
    resetScroll();
    setFeedback("");
    props.onQuery(value);
  };
  const endSearch = () => {
    queryInput.blur();
    queryChanged("");
    props.onSearchActive(false);
  };
  const blinkSearchEye = () => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    for (const animation of searchEye.getAnimations()) animation.cancel();
    searchEye.animate([
      { transform: "none" },
      { transform: "scaleY(.16)", offset: .45 },
      { transform: "none" },
    ], { duration: 190, easing: "ease-in-out" });
  };
  const activeCount = () => [...stateKeys, ...providerKeys]
    .filter(key => props.filters[key] !== "off").length + Number(!!folder());
  const canSave = () => hasConditions() && !props.activeFilterTabId;
  const updateTarget = () => props.filterTabs.find(tab => tab.id === props.modifiedFilterTabId);
  const clearFilters = () => {
    setFeedback("");
    resetScroll();
    props.onApplyFilterTab(null);
  };
  const setFolder = (path: string) => {
    setFeedback("");
    resetScroll();
    props.onFilters({ ...props.filters, cwdScope: path || null });
  };
  const closeFilters = () => {
    setFiltersOpen(false);
    setEditingTab("");
    setDeletingTab("");
    filterToggle.focus({ preventScroll: true });
  };
  const saveTab = (id?: string, origin?: HTMLElement) => {
    const bounds = origin?.querySelector(".filter-save-mark")?.getBoundingClientRect();
    const saved = id ? props.onUpdateFilterTab(id) : props.onSaveFilterTab();
    if (!saved) return;
    setFeedback(t(`${saved.label}を保存しました`, `Saved "${saved.label}"`));
    if (filtersOpen()) closeFilters();
    queueMicrotask(() => {
      const activeTab = filterRibbon.querySelector<HTMLButtonElement>('[aria-selected="true"]');
      if (!activeTab) return;
      activeTab.focus({ preventScroll: true });
      const tabBounds = activeTab.getBoundingClientRect();
      const ribbonBounds = filterRibbon.getBoundingClientRect();
      if (tabBounds.right > ribbonBounds.right) filterRibbon.scrollLeft += tabBounds.right - ribbonBounds.right;
      if (tabBounds.left < ribbonBounds.left) filterRibbon.scrollLeft += tabBounds.left - ribbonBounds.left;
      if (bounds && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        const frame = section.getBoundingClientRect();
        const target = activeTab.getBoundingClientRect();
        saveFlight.style.setProperty("--flight-x", `${bounds.left + bounds.width / 2 - frame.left}px`);
        saveFlight.style.setProperty("--flight-y", `${bounds.top + bounds.height / 2 - frame.top}px`);
        saveFlight.style.setProperty("--flight-end-x", `${target.left + target.width / 2 - frame.left}px`);
        saveFlight.style.setProperty("--flight-end-y", `${target.bottom - frame.top - 3}px`);
        saveFlight.dataset.active = "";
      }
    });
  };
  const focusSavedAction = (id: string, action: "rename" | "remove") => {
    queueMicrotask(() => {
      const row = [...filterTray.querySelectorAll<HTMLElement>("[data-saved-id]")]
        .find(element => element.dataset.savedId === id);
      (row?.querySelector<HTMLButtonElement>(`[data-edit-action="${action}"]`) ?? manageSummary)?.focus();
    });
  };
  const focusRename = () => {
    queueMicrotask(() => {
      const form = filterTray.querySelector<HTMLFormElement>(".filter-tab-form");
      const input = form?.querySelector("input");
      if (!form || !input) return;
      const top = filterTray.getBoundingClientRect().top + filterTray.clientTop;
      const bottom = top + filterTray.clientHeight;
      const bounds = form.getBoundingClientRect();
      if (bounds.bottom > bottom) filterTray.scrollTop += bounds.bottom - bottom;
      else if (bounds.top < top) filterTray.scrollTop -= top - bounds.top;
      input.focus({ preventScroll: true });
      input.select();
    });
  };
  const FilterTabButton = (tab: { index: number; id: string | null; label: string; count: number }) => (
    <button type="button" role="tab" id={"session-filter-tab-" + tab.index} aria-controls="session-filter-results"
      aria-selected={selectedTabIndex() === tab.index ? "true" : "false"}
      tabindex={Math.max(0, selectedTabIndex()) === tab.index ? 0 : -1}
      class="filter-tab" title={tab.label}
      aria-label={t(`${tab.label}、${tab.count}件`, `${tab.label}, ${tab.count}`)}
      onClick={() => {
        resetScroll();
        setFeedback("");
        props.onApplyFilterTab(tab.id);
      }} onKeyDown={(event) => {
        const tabs = event.currentTarget.parentElement?.children;
        if (!tabs?.length) return;
        const next = event.key === "ArrowLeft" ? (tab.index + tabs.length - 1) % tabs.length
          : event.key === "ArrowRight" ? (tab.index + 1) % tabs.length
            : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : undefined;
        if (next === undefined) return;
        event.preventDefault();
        const button = tabs[next] as HTMLButtonElement;
        button.focus();
        button.click();
      }}>
      <span>{tab.label}</span><small class="mono" aria-hidden="true">{tab.count}</small>
    </button>
  );
  const FilterButton = (filter: { filterKey: FilterKey }) => {
    const label = () => filterKeyLabel(filter.filterKey);
    const mode = () => props.filters[filter.filterKey];
    const next = () => cycleTriFilter(mode());
    return (
      <button type="button" class="filter-tile" data-mode={mode()}
        aria-label={t(
          `${label()}、現在 ${filterModeLabel(mode())}、次は ${filterModeLabel(next())}`,
          `${label()}, currently ${filterModeLabel(mode())}, next ${filterModeLabel(next())}`,
        )}
        onClick={() => {
          setFeedback("");
          resetScroll();
          props.onFilters({ ...props.filters, [filter.filterKey]: next() });
        }}>
        <span>{label()}</span>
        <span class="filter-state" aria-hidden="true">
          <span class="session-search-icon state-empty" />
          <span class="session-search-icon state-only" />
          <span class="session-search-icon state-exclude" />
        </span>
      </button>
    );
  };
  const searchBody = () => {
    if (props.canSearchBody && query().trim() && !props.bodySearch.loading) props.onSearchBody();
  };

  return (
    <section class="session-list" ref={section} aria-labelledby="sessions-heading"
      data-filters-open={filtersOpen() ? "true" : undefined} data-filter-renaming={editingTab() ? "true" : undefined}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.isComposing) return;
        if (!filtersOpen()) {
          if (!props.searchActive) return;
          event.preventDefault();
          endSearch();
          return;
        }
        event.preventDefault();
        const id = editingTab();
        if (id) {
          setEditingTab("");
          focusSavedAction(id, "rename");
        } else closeFilters();
      }}>
      <span class="filter-save-flight" ref={saveFlight} aria-hidden="true"
        onAnimationEnd={() => delete saveFlight.dataset.active} />
      <h2 id="sessions-heading" class="visually-hidden">{t("会話", "Sessions")}</h2>
      <div class="filter-tab-ribbon" ref={filterRibbon}>
        <div class="filter-tablist" role="tablist" aria-label={t("会話の表示条件", "Session filters")}>
          <FilterTabButton index={0} id={null} label={t("すべて", "All")} count={props.items.length} />
          <For each={props.filterTabs}>{(tab, index) => (
            <FilterTabButton index={index() + 1} id={tab.id} label={tab.label} count={tabCounts()[index()] ?? 0} />
          )}</For>
        </div>
      </div>
      <div id="session-filter-results" class="session-filter-results" role="tabpanel"
        aria-labelledby={selectedTabIndex() < 0 ? undefined : "session-filter-tab-" + selectedTabIndex()}
        aria-label={selectedTabIndex() < 0 ? t("絞り込んだ会話", "Filtered sessions") : undefined}>
        <form class="session-search" role="search" onSubmit={(event) => {
          event.preventDefault();
          searchBody();
        }}>
          <label class="session-search-field" data-query={query() ? "" : undefined}>
            <span class="session-search-icon search-glass" aria-hidden="true"
              onPointerDown={() => { if (document.activeElement === queryInput) blinkSearchEye(); }}>
              <span class="search-eye" ref={searchEye} />
            </span>
            <input type="search" enterkeyhint="search" placeholder={t("会話を検索", "Search sessions")} aria-label={t("会話を検索", "Search sessions")}
              ref={queryInput} value={query()} onFocus={() => {
                props.onSearchActive(true);
                blinkSearchEye();
              }} onInput={(event) => queryChanged(event.currentTarget.value)} />
          </label>
          <Show when={props.searchActive || query()}>
            <button type="button" class="search-clear" aria-label={props.searchActive ? t("検索を終了", "Exit search") : t("検索語を消去", "Clear query")}
              onClick={endSearch}><span class="session-search-icon search-cross" aria-hidden="true" /></button>
          </Show>
          <button type="button" class="filter-toggle" ref={filterToggle} aria-expanded={filtersOpen() ? "true" : "false"}
            aria-label={(filtersOpen() ? t("絞り込みを閉じる", "Close filters") : t("絞り込みを開く", "Open filters"))
              + (activeCount() ? t(`、${activeCount()}件の条件`, `, ${activeCount()} active`) : "")}
            aria-controls="session-filter-tray" data-active={activeCount() > 0 ? "true" : undefined}
            onClick={() => filtersOpen() ? closeFilters() : setFiltersOpen(true)}>
            <span class="session-search-icon search-sliders" aria-hidden="true" />
            <Show when={!filtersOpen() && activeCount() > 0}><small aria-hidden="true">{activeCount()}</small></Show>
          </button>
        </form>
        <Show when={canSave() || (query().trim() && props.canSearchBody)}>
          <div class="filter-actions">
            <Show when={query().trim() && props.canSearchBody}>
              <button type="button" class="body-search-button" disabled={props.bodySearch.loading} onClick={searchBody}>
                {props.bodySearch.loading ? t("本文を検索中…", "Searching messages…") : t("本文も検索", "Search Messages")}
              </button>
            </Show>
            <Show when={canSave()}>
              <div class="filter-save-actions">
                <Show when={props.filterTabs.length < filterTabLimit} fallback={<small>{t(`保存の上限（${filterTabLimit}件）`, `Saved limit (${filterTabLimit})`)}</small>}>
                  <button type="button" class="filter-save" aria-label={t("条件を保存", "Save filter")} title={t("条件を保存", "Save filter")}
                    onClick={event => saveTab(undefined, event.currentTarget)}>
                    <span class="session-search-icon bookmark-plus filter-save-mark" aria-hidden="true" />{t("保存", "Save")}
                  </button>
                </Show>
                <Show when={updateTarget()}>{tab => (
                  <button type="button" class="filter-update" title={t(`${tab().label}を上書き`, `Overwrite ${tab().label}`)}
                    onClick={() => saveTab(tab().id)}>{t("", "Update ")}<span>{tab().label}</span>{t("を上書き", "")}</button>
                )}</Show>
              </div>
            </Show>
          </div>
        </Show>
        <span class="visually-hidden" role="status">{feedback()}</span>
        <div id="session-filter-tray" class="filter-tray" role="group" aria-label={t("会話を絞り込む", "Filter sessions")} ref={filterTray} hidden={!filtersOpen()}>
          <Show when={filtersOpen()}>
            <For each={filterGroups}>{(group, index) => (
              <div class="filter-group" role="group" aria-labelledby={`session-condition-group-${index()}`}>
                <div class="filter-group-heading">
                  <h3 id={`session-condition-group-${index()}`}>{filterGroupLabel(group.id)}</h3>
                  <Show when={index() === 0}>
                    <button type="button" class="filter-clear" disabled={!hasConditions()} onClick={clearFilters}>
                      {t("条件を解除", "Clear Filters")}
                    </button>
                  </Show>
                </div>
                <div class="filter-tiles" data-columns={group.keys.length}>
                  <For each={group.keys}>{(key) => <FilterButton filterKey={key} />}</For>
                </div>
              </div>
            )}</For>
            <fieldset class="filter-group">
              <legend aria-label={t("作業フォルダ", "Working folder")} title={t("作業フォルダ", "Working folder")}><span class="session-search-icon filter-folder-icon" aria-hidden="true" /></legend>
              <div class="filter-folders">
                <For each={["", ...folders()]}>{path => (
                  <button type="button" class="filter-folder" aria-pressed={folder() === path ? "true" : "false"}
                    title={path || t("すべてのフォルダ", "All folders")} aria-label={path || t("すべてのフォルダ", "All folders")} onClick={() => setFolder(path)}>
                    {path ? filterFolderName(path) : t("すべて", "All")}
                  </button>
                )}</For>
              </div>
            </fieldset>
            <details class="filter-tab-management">
              <summary ref={manageSummary}>{t("保存済みの条件", "Saved Filters")} <small>{props.filterTabs.length} / {filterTabLimit}</small></summary>
              <Show when={props.filterTabs.length} fallback={<p class="filter-help">{t("保存済みの条件がありません", "No saved filters")}</p>}>
                <ul class="filter-tab-saved">
                  <For each={props.filterTabs}>{tab => (
                    <li data-saved-id={tab.id} data-renaming={editingTab() === tab.id ? "" : undefined}>
                      <span title={tab.label}>{tab.label}</span>
                      <Show when={editingTab() === tab.id} fallback={
                        <Show when={deletingTab() === tab.id} fallback={
                          <div class="filter-manage-actions">
                            <button type="button" data-edit-action="rename" aria-label={t(`${tab.label}の名前を変更`, `Rename ${tab.label}`)} title={t("名前を変更", "Rename")}
                              onClick={() => {
                                setTabName(tab.label);
                                setEditingTab(tab.id);
                                focusRename();
                              }}><span class="session-search-icon filter-rename-icon" aria-hidden="true" /></button>
                            <button type="button" data-edit-action="remove" aria-label={t(`${tab.label}を削除`, `Delete ${tab.label}`)} title={t("削除", "Delete")}
                              onClick={() => {
                                setDeletingTab(tab.id);
                                queueMicrotask(() => filterTray.querySelector<HTMLButtonElement>(".filter-delete-cancel")?.focus());
                              }}><span class="session-search-icon filter-delete-icon" aria-hidden="true" /></button>
                          </div>
                        }>
                          <div class="filter-manage-actions">
                            <button type="button" class="filter-delete-cancel" aria-label={t("削除を取り消す", "Cancel delete")}
                              title={t("取り消す", "Cancel")} onClick={() => {
                              setDeletingTab("");
                              focusSavedAction(tab.id, "remove");
                            }}><span class="session-search-icon search-cross" aria-hidden="true" /></button>
                            <button type="button" class="filter-delete-confirm" onClick={() => {
                              if (!props.onRemoveFilterTab(tab.id)) return;
                              setDeletingTab("");
                              manageSummary?.focus();
                            }}>{t("削除する", "Delete")}</button>
                          </div>
                        </Show>
                      }>
                        <form class="filter-tab-form" onSubmit={(event) => {
                          event.preventDefault();
                          if (!props.onRenameFilterTab(tab.id, tabName())) return;
                          setEditingTab("");
                          focusSavedAction(tab.id, "rename");
                        }}>
                          <input type="text" aria-label={t("保存した条件の名前", "Saved filter name")} value={tabName()}
                            onInput={(event) => setTabName(event.currentTarget.value)} />
                          <button type="submit" aria-label={t("名前を変更", "Save name")} title={t("名前を変更", "Save name")} disabled={!tabName().trim()}>
                            <span class="session-search-icon state-only" aria-hidden="true" />
                          </button>
                          <button type="button" aria-label={t("名前変更を取り消す", "Cancel rename")} title={t("取り消す", "Cancel")} onClick={() => {
                            setEditingTab("");
                            focusSavedAction(tab.id, "rename");
                          }}><span class="session-search-icon search-cross" aria-hidden="true" /></button>
                        </form>
                      </Show>
                    </li>
                  )}</For>
                </ul>
              </Show>
            </details>
          </Show>
        </div>
          <Show when={listRows().length} fallback={<p class="empty-state">{query().trim() ? t("タイトルに一致する会話はありません", "No sessions match this title") : t("表示する会話はありません", "No sessions to display")}</p>}>
            <div class="session-results-fill" data-variable-rows={listRows().includes("body") ? "true" : undefined}>
              <VList class="session-results-list" data={listRows()} itemSize={56} ref={list}
                style={{ height: "var(--session-list-render-height, 100%)" }}>
                {(row) => row === "body" ? (
                  <div class="search-result-heading" role="status">
                    <strong>{t("本文に一致", "Message Matches")}</strong>
                    <Show when={props.bodySearch.loading}><p>{t("本文を検索しています…", "Searching messages…")}</p></Show>
                    <Show when={props.bodySearch.message}><p>{props.bodySearch.message}</p></Show>
                    <Show when={!props.bodySearch.loading && !props.bodySearch.message && !bodyRows().length}><p>{t("本文に一致する会話はありません", "No matching messages found")}</p></Show>
                  </div>
                ) : <SessionRow item={row} onOpen={props.onOpen} onTogglePin={props.onTogglePin} />}
              </VList>
            </div>
          </Show>
        </div>
    </section>
  );
}

export function sessionSpine(item: SessionListItem) {
  if (item.error) return "err";
  if (item.turn) return "you";
  if (item.busy) return "run";
  if (item.live || item.peerLive || item.peerBridged) return "idle";
  return "stopped";
}

function SessionRow(props: {
  item: SessionListItem;
  onOpen: (item: SessionListItem) => void;
  onTogglePin: (item: SessionListItem) => void;
}) {
  const status = () => sessionRecoveryText(sessionStatus(props.item), props.item.recovery);
  const snippet = () => props.item.snippet || props.item.lastMessage;
  const timestamp = () => {
    if (props.item.updatedAt === undefined) return;
    const date = new Date(props.item.updatedAt * 1000);
    if (Number.isFinite(date.getTime())) return date;
  };
  return (
    <div class="session-row" data-state={sessionSpine(props.item)}>
      <button class="session-open" aria-description={status()} onClick={() => props.onOpen(props.item)}>
        <SessionAgentMark agent={props.item.agent} />
        <span class="session-copy">
          <span class="session-title">
            <Show when={props.item.unread}><span class="unread-dot" role="img" aria-label={t("未読", "Unread")} /></Show>
            {props.item.title}
            <Show when={props.item.api}><small class="mono">API</small></Show>
          </span>
          <Show when={props.item.recovery || snippet()}>
            <span class="session-snippet" title={props.item.recovery ? snippet() : undefined}>
              <Show when={props.item.recovery}>
                <span class="session-recovery" aria-hidden="true">{status()}{snippet() && " · "}</span>
              </Show>
              {snippet()}
            </span>
          </Show>
        </span>
        <Show when={timestamp()}>
          {(date) => <time class="mono" datetime={date().toISOString()}>{formatLocaleTime(date(), { hour: "2-digit", minute: "2-digit", hour12: false })}</time>}
        </Show>
      </button>
      <button class="icon-button row-pin" aria-pressed={props.item.pinned ? "true" : "false"}
        aria-label={props.item.pinned
          ? t(`${props.item.title}のピン留めを解除`, `Unpin ${props.item.title}`)
          : t(`${props.item.title}をピン留め`, `Pin ${props.item.title}`)}
        onClick={() => props.onTogglePin(props.item)}>
        <span class="row-pin-mark" aria-hidden="true" />
      </button>
    </div>
  );
}
