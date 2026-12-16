import { For, Show } from "@solidjs/web";
import { createEffect, createMemo, createSignal, onCleanup, onSettled } from "solid-js";
import { VList, type VListHandle } from "virtua/solid";
import { filterFolderName, filterTabLimit, hasActiveFilters, type SavedFilterTab } from "../domain/filterTabs";
import { cycleTriFilter, filterSessions, type SessionFilterState, type SessionListItem, type TriFilterState } from "../domain/sessionFilters";
import { formatLocaleTime, t } from "../i18n/locale";
import { planListMotion, playListMotion } from "../motion/listFlip";
import { Ticker } from "../motion/Ticker";
import { ApiIcon } from "./ApiIcon";
import { sessionRecoveryText } from "./sessionRecovery";
import { Sheet } from "./Sheet";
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
  onMarkRead?: (item: SessionListItem) => void;
  onClearCache?: (item: SessionListItem) => void;
  onKillSession?: (item: SessionListItem) => Promise<boolean>;
  onDeleteSession?: (item: SessionListItem) => Promise<{ ok: boolean; error?: string }>;
  onRenameSession?: (item: SessionListItem, title: string) => Promise<boolean>;
}

const stateKeys = ["live", "turn", "unread", "worktree"] as const;
const providerKeys = ["claude", "codex", "agy", "api"] as const;
const filterGroups = [
  { id: "state", keys: stateKeys },
  { id: "provider", keys: providerKeys },
] as const;
type FilterKey = typeof stateKeys[number] | typeof providerKeys[number];

const RECENT_FOLDER_INITIAL_LIMIT = 5;
const sessionRowHeight = 56;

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
    case "agy": return "Antigravity";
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

function canRenameSession(item: SessionListItem): boolean {
  return item.agent === "codex" || (item.agent === "claude" && !!item.sessionName && item.live);
}

function canDeleteSession(item: SessionListItem): boolean {
  return item.agent === "claude" || item.agent === "codex";
}

interface FolderSummary {
  path: string;
  name: string;
  count: number;
  latestAt: number;
}

export function SessionListSection(props: SessionListSectionProps) {
  let list: VListHandle | undefined;
  let section!: HTMLElement;
  let saveFlight!: HTMLSpanElement;
  let filterToggle!: HTMLButtonElement;
  let filterTray!: HTMLDivElement;
  let filterRibbon!: HTMLDivElement;
  let filterTablist!: HTMLDivElement;
  let tabIndicator!: HTMLSpanElement;
  let queryInput!: HTMLInputElement;
  let searchEye!: HTMLSpanElement;
  let manageSummary: HTMLElement | undefined;
  const [filtersOpen, setFiltersOpen] = createSignal(false);
  const [folderPickerOpen, setFolderPickerOpen] = createSignal(false);
  const [folderQuery, setFolderQuery] = createSignal("");
  const [showAllFolders, setShowAllFolders] = createSignal(false);
  const [editingTab, setEditingTab] = createSignal("");
  const [deletingTab, setDeletingTab] = createSignal("");
  const [tabName, setTabName] = createSignal("");
  const [feedback, setFeedback] = createSignal("");
  const [swipedKey, setSwipedKey] = createSignal<string>();
  const [actionItemKey, setActionItemKey] = createSignal<string>();
  const actionItem = createMemo(() => {
    const key = actionItemKey();
    if (!key) return undefined;
    return props.items.find(i => i.key === key) ?? props.bodySearch.items.find(i => i.key === key);
  });
  const [confirmKillItem, setConfirmKillItem] = createSignal<SessionListItem>();
  const [killingKey, setKillingKey] = createSignal<string>();
  const [killError, setKillError] = createSignal<string>();
  const [confirmDeleteItem, setConfirmDeleteItem] = createSignal<SessionListItem>();
  const [deletingKey, setDeletingKey] = createSignal<string>();
  const [deleteError, setDeleteError] = createSignal<string>();
  const [renameItem, setRenameItem] = createSignal<SessionListItem>();
  const [renameValue, setRenameValue] = createSignal("");
  const [renaming, setRenaming] = createSignal(false);
  const [renameError, setRenameError] = createSignal<string>();
  const folder = () => props.filters.cwdScope ?? "";
  const query = () => props.filters.query;

  createEffect(() => props.filters, () => { setSwipedKey(undefined); });
  createEffect(swipedKey, (activeKey) => {
    if (!activeKey) return;
    const onOutsidePointer = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('.session-row-wrap[data-swiped="true"]')) return;
      setSwipedKey(undefined);
    };
    document.addEventListener("pointerdown", onOutsidePointer, true);
    return () => document.removeEventListener("pointerdown", onOutsidePointer, true);
  });

  // 最近のセッション順で作業フォルダを集計（iPhone クライアントの WorkingDirPickerView に合わせる）
  const folderSummaries = createMemo<FolderSummary[]>(() => {
    const map = new Map<string, FolderSummary>();
    for (const item of props.items) {
      if (!item.cwd) continue;
      const prev = map.get(item.cwd);
      const updatedAt = item.updatedAt ?? 0;
      if (prev) {
        prev.count += 1;
        if (updatedAt > prev.latestAt) prev.latestAt = updatedAt;
      } else {
        map.set(item.cwd, {
          path: item.cwd,
          name: filterFolderName(item.cwd),
          count: 1,
          latestAt: updatedAt,
        });
      }
    }
    return [...map.values()].sort((a, b) => b.latestAt - a.latestAt || b.count - a.count || a.name.localeCompare(b.name));
  });

  const filteredFolders = createMemo(() => {
    const needle = folderQuery().trim().toLowerCase();
    const all = folderSummaries().filter(entry => entry.path !== folder());
    if (!needle) return all;
    return all.filter(entry => entry.name.toLowerCase().includes(needle) || entry.path.toLowerCase().includes(needle));
  });

  const visibleFolders = createMemo(() => {
    const entries = filteredFolders();
    if (folderQuery().trim() || showAllFolders()) return entries;
    return entries.slice(0, RECENT_FOLDER_INITIAL_LIMIT);
  });

  const hiddenFolderCount = createMemo(() => {
    if (folderQuery().trim() || showAllFolders()) return 0;
    return Math.max(0, filteredFolders().length - RECENT_FOLDER_INITIAL_LIMIT);
  });

  const selectedFolderSummary = createMemo(() => folderSummaries().find(entry => entry.path === folder()));
  const selectedFolderMatchesQuery = createMemo(() => {
    const cur = folder();
    const needle = folderQuery().trim().toLowerCase();
    if (!cur || !needle) return false;
    return filterFolderName(cur).toLowerCase().includes(needle) || cur.toLowerCase().includes(needle);
  });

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
  const listItems = createMemo(() => {
    // 仮想一覧の行は会話の最新データの差し替えで作り直さない。
    const items = new Map<string, SessionListItem | undefined>();
    for (const item of props.filteredItems) items.set(`title:${item.key}`, item);
    if (activeBodyQuery()) {
      items.set("body", undefined);
      const occurrences = new Map<string, number>();
      for (const item of bodyRows()) {
        const occurrence = occurrences.get(item.key) ?? 0;
        items.set(`match:${occurrence}:${item.key}`, item);
        occurrences.set(item.key, occurrence + 1);
      }
    }
    return items;
  });
  const listRows = createMemo(() => [...listItems().keys()]);

  createEffect(
    activeBodyQuery,
    (query) => {
      if (!query) return;
      const frame = requestAnimationFrame(() => list?.scrollToIndex(props.filteredItems.length));
      return () => cancelAnimationFrame(frame);
    },
  );

  // 並びが変わったら、行を前の位置から今の位置へ動かす。消して出し直さない。
  let previousRowKeys: string[] = [];
  createEffect(
    () => listRows().map(row => listItems().get(row)?.key ?? ""),
    (keys) => {
      const before = previousRowKeys;
      previousRowKeys = keys;
      // 本文検索の見出しが挟まる間は行の高さがそろわないので動かさない。
      if (keys.includes("") || before.includes("")) return;
      const frame = section?.querySelector(".session-results-list");
      const plan = planListMotion(before, keys, sessionRowHeight, frame?.clientHeight || 480);
      // 共通の行が 1 つも無いときは別の一覧なので、切り替えるだけにする。
      if (![...plan.values()].some(motion => motion.kind === "move")
        && !before.some(key => keys.includes(key))) return;
      const rows: (readonly [string, HTMLElement])[] = [];
      for (const row of section.querySelectorAll<HTMLElement>(".session-row[data-session-key]")) {
        const wrap = row.closest<HTMLElement>(".session-row-wrap");
        if (wrap && row.dataset.sessionKey) rows.push([row.dataset.sessionKey, wrap]);
      }
      playListMotion(rows, plan);
    },
  );

  // 選んだタブの印は 1 つだけ持ち、タブからタブへ滑らせる。
  // どのタブも選んでいないとき（保存していない条件）は幅 0 に縮め、選び直したらそのタブの左端から伸ばす。
  let indicatorAt: { x: number; width: number } | undefined;
  const placeTabIndicator = (animate: boolean) => {
    if (!tabIndicator || !filterTablist) return;
    const index = selectedTabIndex();
    const tab = index < 0 ? undefined : filterTablist.querySelector<HTMLElement>("#session-filter-tab-" + index);
    const target = tab
      ? { x: tab.offsetLeft + 4, width: Math.max(0, tab.offsetWidth - 12) }
      : { x: indicatorAt?.x ?? 0, width: 0 };
    // 行き先が同じなら触らない。動いている途中の印を、幅の測り直しで止めないため。
    if (indicatorAt && indicatorAt.x === target.x && indicatorAt.width === target.width) return;
    const set = (x: number, width: number) => {
      tabIndicator.style.setProperty("--tab-x", `${x}px`);
      tabIndicator.style.setProperty("--tab-width", `${width}px`);
    };
    const jump = (x: number, width: number) => {
      tabIndicator.style.transition = "none";
      set(x, width);
      // 位置を確定させてから、次の変化で動くように戻す。
      void tabIndicator.offsetWidth;
      tabIndicator.style.transition = "";
    };
    if (!animate || !indicatorAt) {
      jump(target.x, target.width);
    } else if (indicatorAt.width === 0 && target.width > 0) {
      jump(target.x, 0);
      set(target.x, target.width);
    } else {
      set(target.x, target.width);
    }
    indicatorAt = target;
  };
  createEffect(
    () => [selectedTabIndex(), props.filterTabs.map(tab => tab.label).join("\n")] as const,
    () => placeTabIndicator(true),
  );
  onSettled(() => {
    placeTabIndicator(false);
    // 書体の読み込みや文字サイズの変更でタブの幅が変わったら、動かさずに合わせ直す。
    const observer = new ResizeObserver(() => placeTabIndicator(false));
    observer.observe(filterTablist);
    return () => observer.disconnect();
  });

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
    setFolderPickerOpen(false);
  };
  const openFolderPicker = () => {
    setFolderQuery("");
    setShowAllFolders(false);
    setFolderPickerOpen(true);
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
      <span>{tab.label}</span><small class="mono" aria-hidden="true"><Ticker value={tab.count} /></small>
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

  function triggerClearCache(item: SessionListItem): void {
    setSwipedKey(undefined);
    setActionItemKey(undefined);
    props.onClearCache?.(item);
    setFeedback(t(`${item.title}のキャッシュを削除しました`, `Cleared cache for ${item.title}`));
  }

  function requestKillSession(item: SessionListItem): void {
    setSwipedKey(undefined);
    setActionItemKey(undefined);
    setKillError(undefined);
    setConfirmKillItem(item);
  }

  async function executeKillSession(): Promise<void> {
    const target = confirmKillItem();
    if (!target || killingKey()) return;
    setKillingKey(target.key);
    setKillError(undefined);
    try {
      const ok = await props.onKillSession?.(target);
      if (ok) {
        setFeedback(t(`${target.title}のセッションを終了しました`, `Ended session for ${target.title}`));
        setConfirmKillItem(undefined);
      } else {
        setKillError(t("セッションを終了できませんでした。", "Could not end session."));
      }
    } finally {
      setKillingKey(undefined);
    }
  }

  function requestDeleteSession(item: SessionListItem): void {
    setSwipedKey(undefined);
    setActionItemKey(undefined);
    setDeleteError(undefined);
    setConfirmDeleteItem(item);
  }

  async function executeDeleteSession(): Promise<void> {
    const target = confirmDeleteItem();
    if (!target || deletingKey()) return;
    setDeletingKey(target.key);
    setDeleteError(undefined);
    try {
      const result = await props.onDeleteSession?.(target);
      if (result?.ok) {
        setFeedback(t(`${target.title}を削除しました`, `Deleted ${target.title}`));
        setConfirmDeleteItem(undefined);
      } else {
        setDeleteError(result?.error || t("会話を削除できませんでした。", "Could not delete conversation."));
      }
    } finally {
      setDeletingKey(undefined);
    }
  }

  function openRenameDialog(item: SessionListItem): void {
    setSwipedKey(undefined);
    setActionItemKey(undefined);
    setRenameError(undefined);
    setRenameValue(item.title);
    setRenameItem(item);
  }

  async function executeRename(): Promise<void> {
    const target = renameItem();
    const nextTitle = renameValue().trim();
    if (!target || !nextTitle || renaming()) return;
    setRenaming(true);
    setRenameError(undefined);
    try {
      const ok = await props.onRenameSession?.(target, nextTitle);
      if (ok) {
        setFeedback(t("タイトルを変更しました", "Renamed session"));
        setRenameItem(undefined);
      } else {
        setRenameError(t("タイトルを変更できませんでした。", "Could not rename session."));
      }
    } finally {
      setRenaming(false);
    }
  }

  return (
    <section class="session-list" ref={section} aria-labelledby="sessions-heading"
      data-filters-open={filtersOpen() ? "true" : undefined} data-filter-renaming={editingTab() ? "true" : undefined}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.isComposing) return;
        if (swipedKey()) {
          setSwipedKey(undefined);
          return;
        }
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
        <div class="filter-tablist" role="tablist" aria-label={t("会話の表示条件", "Session filters")} ref={filterTablist}>
          <span class="filter-tab-indicator" ref={tabIndicator} aria-hidden="true" />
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
            <div class="filter-group" role="group" aria-label={t("プロジェクト / 作業フォルダ", "Project / Working folder")}>
              <div class="filter-group-heading">
                <h3>{t("プロジェクト", "Project")}</h3>
                <Show when={folderSummaries().length > 0}>
                  <small class="muted mono">{folderSummaries().length}</small>
                </Show>
              </div>
              <div class="filter-folder-picker-row">
                <button type="button" class="filter-folder-selector" data-selected={folder() ? "true" : undefined}
                  onClick={openFolderPicker}>
                  <span class="session-search-icon filter-folder-icon" aria-hidden="true" />
                  <span class="filter-folder-selector-copy">
                    <strong>{folder() ? filterFolderName(folder()) : t("すべてのプロジェクト", "All projects")}</strong>
                    <Show when={folder()}><small class="mono">{folder()}</small></Show>
                  </span>
                  <ApiIcon name="chevron-right" size={14} class="filter-folder-chevron" />
                </button>
                <Show when={folder()}>
                  <button type="button" class="filter-folder-clear" aria-label={t("プロジェクトの絞り込みを解除", "Clear project filter")}
                    title={t("解除", "Clear")} onClick={() => setFolder("")}>
                    <span class="session-search-icon search-cross" aria-hidden="true" />
                  </button>
                </Show>
              </div>
            </div>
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
            <VList class="session-results-list" data={listRows()} itemSize={sessionRowHeight} ref={list}
              onScroll={() => { if (swipedKey()) setSwipedKey(undefined); }}
              style={{ height: "var(--session-list-render-height, 100%)" }}>
              {(row) => row === "body" ? (
                <div class="search-result-heading" role="status">
                  <strong>{t("本文に一致", "Message Matches")}</strong>
                  <Show when={props.bodySearch.loading}><p>{t("本文を検索しています…", "Searching messages…")}</p></Show>
                  <Show when={props.bodySearch.message}><p>{props.bodySearch.message}</p></Show>
                  <Show when={!props.bodySearch.loading && !props.bodySearch.message && !bodyRows().length}><p>{t("本文に一致する会話はありません", "No matching messages found")}</p></Show>
                </div>
              ) : <Show when={listItems().get(row)}>{(item) => (
                <SessionRow
                  item={item()}
                  current={props.openSessionKey === item().key}
                  swiped={swipedKey() === item().key}
                  onSwipeOpen={() => setSwipedKey(item().key)}
                  onSwipeClose={() => { if (swipedKey() === item().key) setSwipedKey(undefined); }}
                  onOpen={(item) => {
                    if (swipedKey()) {
                      setSwipedKey(undefined);
                      return;
                    }
                    props.onOpen(item);
                  }}
                  onTogglePin={props.onTogglePin}
                  onLongPress={(item) => {
                    setSwipedKey(undefined);
                    setActionItemKey(item.key);
                  }}
                  onClearCache={props.onClearCache ? triggerClearCache : undefined}
                  onKillSession={props.onKillSession ? requestKillSession : undefined}
                  onDeleteSession={props.onDeleteSession && canDeleteSession(item()) ? requestDeleteSession : undefined}
                />
              )}</Show>}
            </VList>
          </div>
        </Show>
      </div>

      {/* プロジェクト / 作業フォルダ選択シート（iPhone の WorkingDirPickerView 参考） */}
      <Show when={folderPickerOpen()}>
        <Sheet
          class="folder-filter-sheet"
          title={t("プロジェクトを選択", "Select Project")}
          swipeToDismiss
          swipeDownToDismiss="header"
          onClose={() => setFolderPickerOpen(false)}
        >
          <div class="folder-picker-body">
            <Show when={folderSummaries().length > 5}>
              <input
                type="search"
                class="folder-picker-search"
                placeholder={t("フォルダ名やパスで絞り込み", "Filter folders by name or path")}
                aria-label={t("フォルダ名やパスで絞り込み", "Filter folders by name or path")}
                value={folderQuery()}
                onInput={event => setFolderQuery(event.currentTarget.value)}
              />
            </Show>

            <div class="folder-picker-section">
              <button
                type="button"
                class="folder-picker-row"
                data-selected={!folder() ? "true" : undefined}
                onClick={() => setFolder("")}
              >
                <ApiIcon name="folder" size={16} />
                <span class="folder-picker-copy">
                  <strong>{t("すべてのプロジェクト（指定なし）", "All projects")}</strong>
                </span>
                <span class="folder-picker-count mono">{props.items.length}</span>
                <Show when={!folder()}><ApiIcon name="check" size={15} class="folder-picker-check" /></Show>
              </button>
            </div>

            <Show when={folder()}>
              <div class="folder-picker-section">
                <h4 class="folder-picker-heading">{t("現在のプロジェクト", "Current Project")}</h4>
                <button
                  type="button"
                  class="folder-picker-row"
                  data-selected="true"
                  onClick={() => setFolder(folder())}
                >
                  <ApiIcon name="folder" size={16} />
                  <span class="folder-picker-copy">
                    <strong>{filterFolderName(folder())}</strong>
                    <small class="mono">{folder()}</small>
                  </span>
                  <Show when={selectedFolderSummary()}>{s => <span class="folder-picker-count mono">{s().count}</span>}</Show>
                  <ApiIcon name="check" size={15} class="folder-picker-check" />
                </button>
              </div>
            </Show>

            <Show when={visibleFolders().length > 0} fallback={
              <Show when={folderQuery().trim() && !selectedFolderMatchesQuery()} fallback={
                <Show when={folderSummaries().length === 0}>
                  <p class="empty-state">{t("最近のプロジェクトはまだありません", "No recent projects yet")}</p>
                </Show>
              }>
                <p class="empty-state">{t("一致するフォルダはありません", "No matching folders")}</p>
              </Show>
            }>
              <div class="folder-picker-section">
                <h4 class="folder-picker-heading">{t("最近のプロジェクト", "Recent Projects")}</h4>
                <ul class="folder-picker-list">
                  <For each={visibleFolders()}>{entry => (
                    <li>
                      <button type="button" class="folder-picker-row" onClick={() => setFolder(entry.path)}>
                        <ApiIcon name="folder" size={16} />
                        <span class="folder-picker-copy">
                          <strong>{entry.name}</strong>
                          <small class="mono">{entry.path}</small>
                        </span>
                        <span class="folder-picker-count mono">{entry.count}</span>
                      </button>
                    </li>
                  )}</For>
                </ul>
                <Show when={hiddenFolderCount() > 0}>
                  <button type="button" class="folder-picker-more" onClick={() => setShowAllFolders(true)}>
                    {t(`ほか ${hiddenFolderCount()} 件を表示`, `Show ${hiddenFolderCount()} more`)}
                  </button>
                </Show>
              </div>
            </Show>
          </div>
        </Sheet>
      </Show>

      {/* 長押し / 右クリック時の会話アクションメニュー（iPhone の contextMenu 参考） */}
      <Show when={actionItem()}>{item => (
        <Sheet
          class="session-action-sheet"
          title={item().title}
          swipeToDismiss
          swipeDownToDismiss="when-body-fits"
          onClose={() => setActionItemKey(undefined)}
        >
          <div class="session-action-meta">
            <SessionAgentMark agent={item().agent} />
            <span>{agentLabel(item().agent)}</span>
            <span class="muted">· {sessionRecoveryText(sessionStatus(item()), item().recovery)}</span>
          </div>
          <Show when={item().cwd}><p class="mono muted session-action-cwd">{item().cwd}</p></Show>
          <div class="session-action-list" role="menu">
            <Show when={item().unread && props.onMarkRead}>
              <button type="button" role="menuitem" class="session-action-item" data-sheet-swipe-target="" onClick={() => {
                props.onMarkRead?.(item());
                setActionItemKey(undefined);
              }}>
                <ApiIcon name="circle-check" size={17} />
                <span>{t("既読にする", "Mark as Read")}</span>
              </button>
            </Show>
            <button type="button" role="menuitem" class="session-action-item" data-sheet-swipe-target="" onClick={() => {
              props.onTogglePin(item());
              setActionItemKey(undefined);
            }}>
              <span class="row-pin-mark" aria-hidden="true" />
              <span>{item().pinned ? t("ピン留めを解除", "Unpin") : t("ピン留め", "Pin")}</span>
            </button>
            <Show when={props.onRenameSession && canRenameSession(item())}>
              <button type="button" role="menuitem" class="session-action-item" data-sheet-swipe-target="" onClick={() => openRenameDialog(item())}>
                <span class="session-search-icon filter-rename-icon" aria-hidden="true" />
                <span>{t("タイトルを編集", "Rename Session")}</span>
              </button>
            </Show>
            <Show when={props.onClearCache}>
              <button type="button" role="menuitem" class="session-action-item" data-sheet-swipe-target="" onClick={() => triggerClearCache(item())}>
                <ApiIcon name="refresh" size={17} />
                <span>{t("キャッシュ消去", "Clear Cache")}</span>
              </button>
            </Show>
            <Show when={props.onKillSession && item().live && item().sessionName}>
              <button type="button" role="menuitem" class="session-action-item session-action-warn" data-sheet-swipe-target="" onClick={() => requestKillSession(item())}>
                <ApiIcon name="player-stop" size={17} />
                <span>{t("セッションを終了", "End Session")}</span>
              </button>
            </Show>
            <Show when={props.onDeleteSession && canDeleteSession(item())}>
              <button type="button" role="menuitem" class="session-action-item session-action-danger" data-sheet-swipe-target="" onClick={() => requestDeleteSession(item())}>
                <span class="session-search-icon filter-delete-icon" aria-hidden="true" />
                <span>{t("会話を削除", "Delete Conversation")}</span>
              </button>
            </Show>
          </div>
        </Sheet>
      )}</Show>

      {/* セッション終了の確認ダイアログ */}
      <Show when={confirmKillItem()} keyed>{item => (
        <Sheet
          class="session-action-sheet"
          title={t("セッションを終了しますか？", "End Live Session?")}
          preventClose={Boolean(killingKey())}
          swipeToDismiss
          swipeDownToDismiss="when-body-fits"
          onClose={() => { setKillError(undefined); setConfirmKillItem(undefined); }}
        >
          <p class="session-confirm-copy">
            <strong>{item.title}</strong>
            <span>{t("実行中のセッションを終了します。会話履歴はホストに残ります。", "This stops the running session. The conversation history stays on the host.")}</span>
          </p>
          <Show when={killError()}>{err => <p class="error-message" role="alert" style={{ "margin-bottom": "12px" }}>{err()}</p>}</Show>
          <div class="session-confirm-buttons">
            <button type="button" class="action-button" disabled={!!killingKey()} onClick={() => setConfirmKillItem(undefined)}>
              {t("キャンセル", "Cancel")}
            </button>
            <button type="button" class="action-button session-confirm-delete" disabled={!!killingKey()} onClick={() => void executeKillSession()}>
              {killingKey() ? t("終了中…", "Ending…") : t("終了する", "End")}
            </button>
          </div>
        </Sheet>
      )}</Show>

      {/* 会話削除の確認ダイアログ */}
      <Show when={confirmDeleteItem()} keyed>{item => (
        <Sheet
          class="session-action-sheet"
          title={t("会話を削除しますか？", "Delete Conversation?")}
          preventClose={Boolean(deletingKey())}
          swipeToDismiss
          swipeDownToDismiss="when-body-fits"
          onClose={() => { setDeleteError(undefined); setConfirmDeleteItem(undefined); }}
        >
          <p class="session-confirm-copy">
            <strong>{item.title}</strong>
            <span>{t("ホスト上の会話履歴と実行中のセッションを削除します。この操作は取り消せません。", "This deletes the conversation history and any running session on the host. This cannot be undone.")}</span>
          </p>
          <Show when={deleteError()}>{err => <p class="error-message" role="alert" style={{ "margin-bottom": "12px" }}>{err()}</p>}</Show>
          <div class="session-confirm-buttons">
            <button type="button" class="action-button" disabled={!!deletingKey()} onClick={() => setConfirmDeleteItem(undefined)}>
              {t("キャンセル", "Cancel")}
            </button>
            <button type="button" class="action-button session-confirm-delete" disabled={!!deletingKey()} onClick={() => void executeDeleteSession()}>
              {deletingKey() ? t("削除中…", "Deleting…") : t("削除する", "Delete")}
            </button>
          </div>
        </Sheet>
      )}</Show>

      {/* タイトル編集ダイアログ */}
      <Show when={renameItem()} keyed>{item => (
        <Sheet
          class="session-action-sheet"
          title={t("タイトルを編集", "Rename Session")}
          preventClose={renaming()}
          swipeToDismiss
          swipeDownToDismiss="header"
          onClose={() => { setRenameError(undefined); setRenameItem(undefined); }}
        >
          <form class="session-rename-form" onSubmit={(event) => { event.preventDefault(); void executeRename(); }}>
            <input
              type="text"
              value={renameValue()}
              disabled={renaming()}
              aria-label={t("新しいタイトル", "New title")}
              onInput={event => { setRenameValue(event.currentTarget.value); setRenameError(undefined); }}
            />
            <Show when={renameError()}>{err => <p class="error-message" role="alert">{err()}</p>}</Show>
            <p class="muted" style={{ "font-size": "12px" }}>
              {item.agent === "codex"
                ? t("Codex の正式な会話名にも反映されます。", "Also updates the Codex thread title on host.")
                : t("Claude のセッション名に反映されます。", "Also updates the Claude session title on host.")}
            </p>
            <div class="session-confirm-buttons">
              <button type="button" class="action-button" disabled={renaming()} onClick={() => setRenameItem(undefined)}>
                {t("キャンセル", "Cancel")}
              </button>
              <button type="submit" class="action-button action-primary" disabled={renaming() || !renameValue().trim()}>
                {renaming() ? t("保存中…", "Saving…") : t("保存", "Save")}
              </button>
            </div>
          </form>
        </Sheet>
      )}</Show>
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
  current: boolean;
  swiped: boolean;
  onSwipeOpen: () => void;
  onSwipeClose: () => void;
  onOpen: (item: SessionListItem) => void;
  onTogglePin: (item: SessionListItem) => void;
  onLongPress: (item: SessionListItem) => void;
  onClearCache?: (item: SessionListItem) => void;
  onKillSession?: (item: SessionListItem) => void;
  onDeleteSession?: (item: SessionListItem) => void;
}) {
  const [dragOffset, setDragOffset] = createSignal<number>();
  const status = () => sessionRecoveryText(sessionStatus(props.item), props.item.recovery);
  const snippet = () => props.item.snippet || props.item.lastMessage;
  const timestamp = () => {
    if (props.item.updatedAt === undefined) return;
    const date = new Date(props.item.updatedAt * 1000);
    if (Number.isFinite(date.getTime())) return date;
  };
  const showKill = () => !!props.onKillSession && props.item.live && !!props.item.sessionName;
  const showDelete = () => !!props.onDeleteSession;
  const showCache = () => !!props.onClearCache;
  const actionCount = () => Number(showCache()) + Number(showKill()) + Number(showDelete());
  const maxReveal = () => actionCount() * 68;

  let longPressTimer: ReturnType<typeof setTimeout> | undefined;
  let pointerState: {
    id: number;
    startX: number;
    startY: number;
    baseOffset: number;
    axis?: "x" | "y";
    longPressed: boolean;
    swiped: boolean;
  } | undefined;
  let suppressClick = false;
  let suppressTimer: ReturnType<typeof setTimeout> | undefined;
  let lastLongPressAt = 0;

  const markSuppressClick = () => {
    suppressClick = true;
    if (suppressTimer !== undefined) clearTimeout(suppressTimer);
    suppressTimer = setTimeout(() => { suppressClick = false; suppressTimer = undefined; }, 450);
  };

  const clearLongPress = () => {
    if (longPressTimer !== undefined) {
      clearTimeout(longPressTimer);
      longPressTimer = undefined;
    }
  };
  onCleanup(() => {
    clearLongPress();
    if (suppressTimer !== undefined) clearTimeout(suppressTimer);
  });

  const currentOffset = () => {
    const live = dragOffset();
    if (live !== undefined) return live;
    return props.swiped ? -maxReveal() : 0;
  };

  function onPointerDown(event: PointerEvent): void {
    if (!event.isPrimary || event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest(".row-pin, .session-swipe-actions")) return;
    suppressClick = false;
    pointerState = {
      id: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      baseOffset: props.swiped ? -maxReveal() : 0,
      longPressed: false,
      swiped: false,
    };
    clearLongPress();
    if (event.pointerType !== "mouse") {
      longPressTimer = setTimeout(() => {
        if (pointerState && !pointerState.axis) {
          pointerState = undefined;
          lastLongPressAt = Date.now();
          markSuppressClick();
          props.onLongPress(props.item);
        }
      }, 460);
    }
  }

  function onPointerMove(event: PointerEvent): void {
    if (!pointerState || pointerState.id !== event.pointerId) return;
    const dx = event.clientX - pointerState.startX;
    const dy = event.clientY - pointerState.startY;
    if (!pointerState.axis) {
      if (Math.hypot(dx, dy) < 9) return;
      clearLongPress();
      const canSwipe = actionCount() > 0 && (props.swiped || pointerState.startX >= 24);
      if (canSwipe && Math.abs(dx) > Math.abs(dy) * 1.25 && (dx < 0 || props.swiped)) {
        pointerState.axis = "x";
        pointerState.swiped = true;
        markSuppressClick();
        try { (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId); } catch {}
      } else {
        pointerState.axis = "y";
        return;
      }
    }
    if (pointerState.axis === "x") {
      const next = Math.max(-maxReveal() - 16, Math.min(0, pointerState.baseOffset + dx));
      setDragOffset(next);
    }
  }

  function finishPointer(event: PointerEvent, cancelled: boolean): void {
    clearLongPress();
    if (!pointerState || pointerState.id !== event.pointerId) return;
    const state = pointerState;
    pointerState = undefined;
    const offset = dragOffset();
    setDragOffset(undefined);
    if (cancelled || state.axis !== "x" || offset === undefined) return;
    if (offset <= -Math.min(54, maxReveal() * 0.42)) {
      props.onSwipeOpen();
    } else {
      props.onSwipeClose();
    }
  }

  return (
    <div
      class="session-row-wrap"
      data-swiped={props.swiped ? "true" : undefined}
      data-dragging={dragOffset() !== undefined ? "true" : undefined}
      onContextMenu={(event) => {
        const target = event.target as HTMLElement | null;
        if (target?.closest(".row-pin, .session-swipe-actions")) return;
        event.preventDefault();
        if (Date.now() - lastLongPressAt < 600) return;
        props.onLongPress(props.item);
      }}
    >
      <Show when={actionCount() > 0}>
        <div class="session-swipe-actions" aria-hidden={!props.swiped && dragOffset() === undefined ? "true" : undefined}>
          <Show when={showCache()}>
            <button type="button" class="session-swipe-btn session-swipe-cache" tabindex={props.swiped ? 0 : -1}
              onClick={() => props.onClearCache?.(props.item)}>
              <ApiIcon name="refresh" size={15} />
              <span>{t("キャッシュ", "Cache")}</span>
            </button>
          </Show>
          <Show when={showKill()}>
            <button type="button" class="session-swipe-btn session-swipe-kill" tabindex={props.swiped ? 0 : -1}
              onClick={() => props.onKillSession?.(props.item)}>
              <ApiIcon name="player-stop" size={15} />
              <span>{t("終了", "End")}</span>
            </button>
          </Show>
          <Show when={showDelete()}>
            <button type="button" class="session-swipe-btn session-swipe-delete" tabindex={props.swiped ? 0 : -1}
              onClick={() => props.onDeleteSession?.(props.item)}>
              <span class="session-search-icon filter-delete-icon" aria-hidden="true" />
              <span>{t("削除", "Delete")}</span>
            </button>
          </Show>
        </div>
      </Show>
      <div
        class="session-row"
        data-session-key={props.item.key}
        data-current={props.current ? "" : undefined}
        data-state={sessionSpine(props.item)}
        style={currentOffset() !== 0 ? { transform: `translate3d(${currentOffset()}px, 0, 0)` } : undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={e => finishPointer(e, false)}
        onPointerCancel={e => finishPointer(e, true)}
        onLostPointerCapture={e => {
          if (e.target !== e.currentTarget) return;
          finishPointer(e, true);
        }}
      >
        <button class="session-open" aria-description={status()} aria-current={props.current ? "true" : undefined}
          aria-controls={props.current ? "session-detail-pane" : undefined} onClick={(event) => {
          if (suppressClick && event.detail !== 0) {
            suppressClick = false;
            return;
          }
          suppressClick = false;
          props.onOpen(props.item);
        }}>
          <SessionAgentMark agent={props.item.agent} />
          <span class="session-copy">
            <span class="session-title">
              <Show when={props.item.unread}><span class="unread-dot" role="img" aria-label={t("未読", "Unread")} /></Show>
              <span class="session-title-text">{props.item.title}</span>
              <Show when={props.item.api}><small class="session-api-tag mono">API</small></Show>
              <Show when={props.item.running > 0}>
                <span class="session-agents-pill mono" title={t(`${props.item.running}体のエージェントが稼働中`, `${props.item.running} agents running`)}>
                  <i class="session-agents-dot" aria-hidden="true" />
                  {t(`エージェント ${props.item.running}`, `${props.item.running} agents`)}
                </span>
              </Show>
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
    </div>
  );
}
