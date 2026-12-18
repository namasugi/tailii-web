import { createSignal } from "solid-js";
import { t } from "../i18n/locale";
import { createDemoData, demoConfirmations } from "../protocol/demoData";
import { mergeAccountUsageResponse, type MergedAccountUsage } from "../domain/accountUsageDisplay";
import {
  FilterTabStore, filtersEqual, filterTabLimit, findMatchingFilterTab, hasActiveFilters, normalizeFilterState,
  type SavedFilterTab,
} from "../domain/filterTabs";
import { NoticeHistory, type NoticeCategory, type NoticeDisplay, type NoticeKind } from "../domain/notices";
import { createVersionReloader } from "../domain/webVersion";
import {
  defaultSessionFilters, deriveKyubiTailSlots, filterSessions, matchesSessionFilter, normalizeSearchResult,
  normalizeSessionList, PinTracker, readStored, SessionActivity, UnreadTracker, writeStored,
  type BrowserStorage, type SessionFilterKey, type SessionFilterState, type SessionListItem, type SessionRecovery,
} from "../domain/sessionFilters";
import type {
  AccountUsageScope, ChannelHello, ClaudeSessionInfo, CodexUpdateInfo, ControlMessage,
  MessageOf, RemotePendingSnapshotItem, SessionInfo, SessionSearchResult, WebUpdateStatus,
} from "../protocol/messages";
import {
  fetchAccountUsage, resolveDefaultWsUrl, WireRequestError, WsClient, type ConnectionStatus, type SocketLike,
} from "../protocol/wsClient";
import { createAuthStore } from "./authStore";
import { createChatStore } from "./chatStore";

type Agent = "claude" | "codex";
type PendingEntry = RemotePendingSnapshotItem & { kind: "approval" | "question" };
type BodySearch = { items: SessionListItem[]; loading: boolean; message?: string; query: string };
type StoreOptions = {
  storage?: BrowserStorage;
  location?: Pick<Location, "protocol" | "host">;
  createSocket?: (url: string) => SocketLike;
};

const urlKey = "tailii.web.wsUrl.v1";
const demoKey = "tailii.web.demo.v1";
const demoTimeKey = "tailii.web.demoTime.v1";
const filterKey = "sessionListSourceFilter";
const usageCacheKey = "tailii.web.accountUsage.v1.";
const searchLimit = 100;
const recoveryStaleAfter = 10_000;
const recoveryRetryDelay = 3_000;
const recoverySnapshotGrace = 1_000;
const demoEndpoint = "demo";
const filterKeys: SessionFilterKey[] = ["live", "turn", "unread", "worktree", "claude", "codex", "agy", "api"];

function browserStorage(): BrowserStorage | undefined {
  try { return globalThis.localStorage; } catch { return undefined; }
}

function savedFilters(storage?: BrowserStorage): SessionFilterState {
  const saved = readStored<Partial<Record<keyof SessionFilterState, unknown>> | null>(storage, filterKey, null);
  const result = { ...defaultSessionFilters };
  for (const key of filterKeys) {
    const value = saved?.[key];
    if (value === "only" || value === "include") result[key] = "only";
    if (value === "exclude") result[key] = "exclude";
  }
  if (typeof saved?.cwdScope === "string") result.cwdScope = saved.cwdScope;
  return normalizeFilterState(result);
}

function websocketUrl(value: string): string | undefined {
  try {
    const url = new URL(value.trim());
    if ((url.protocol === "ws:" || url.protocol === "wss:") && !url.username && !url.password && !url.hash) {
      return url.href;
    }
  } catch { /* 入力欄で修正できるようにする。 */ }
  return undefined;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function pendingKey(entry: Pick<PendingEntry, "session" | "id" | "kind">): string {
  return entry.kind + "\u0000" + entry.session + "\u0000" + entry.id;
}

export function createAppStore(options: StoreOptions = {}) {
  const storage = options.storage ?? browserStorage();
  const defaultWsUrl = resolveDefaultWsUrl(options.location ?? globalThis.location ?? { protocol: "http:", host: "localhost" });
  let targetUrl = websocketUrl(readStored(storage, urlKey, defaultWsUrl)) ?? defaultWsUrl;
  let demoMode = readStored<boolean>(storage, demoKey, false) === true;
  let demoConfirmation: keyof typeof demoConfirmations | "complete" = "approval";
  let currentFilters = savedFilters(storage);
  let endpoint = demoMode ? demoEndpoint : targetUrl;
  let noticeHistory = new NoticeHistory(endpoint, storage);
  const unread = new UnreadTracker(storage);
  const pins = new PinTracker(storage);
  const savedTabs = new FilterTabStore(storage);
  const activity = new SessionActivity();
  const currentPending = new Map<string, PendingEntry>();
  let client: WsClient | undefined;
  let channel: ChannelHello | undefined;
  let generation = 0;
  let listRequest = 0;
  let searchRequest = 0;
  let online = false;
  let started = false;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let updateTimer: ReturnType<typeof setInterval> | undefined;
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined;
  let recoveryPhase: SessionRecovery | undefined;
  let receivedAgentSnapshot = false;
  let expectAgentSnapshot = false;
  let recoveryListReady = false;
  let history: ClaudeSessionInfo[] = [];
  let runtimes: SessionInfo[] = [];
  let resolved = false;
  let currentItems: SessionListItem[] = [];
  const newlyCreated = new Map<string, { row: SessionListItem; epoch: number }>();
  const recoveringWork = new Map<string, Pick<SessionListItem, "sessionName" | "running" | "snippet">>();
  let selected: SessionListItem | undefined;
  let currentUsage: MergedAccountUsage | undefined;
  let loadingUsage = false;
  let showingNotices = false;
  const updateRequests = new Set<Agent>();
  const installing = new Map<Agent, CodexUpdateInfo>();
  const receivedStatus = new Map<string, boolean>();
  let searchResults: SessionSearchResult[] = [];
  let searchCoordinates = { query: "", loading: false, message: undefined as string | undefined };
  let searchHasRun = false;

  const [status, setStatus] = createSignal<ConnectionStatus>("disconnected");
  const [recovery, setRecoverySignal] = createSignal<SessionRecovery>();
  const [demo, setDemoSignal] = createSignal(demoMode);
  const [wsUrl, setWsUrl] = createSignal(targetUrl);
  const [connectionError, setConnectionError] = createSignal<string>();
  const [operationError, setOperationError] = createSignal<string>();
  const [hello, setHello] = createSignal<ChannelHello>();
  const [items, setItems] = createSignal<SessionListItem[]>([]);
  const [pending, setPending] = createSignal<PendingEntry[]>([]);
  const [filters, setFilterSignal] = createSignal(currentFilters);
  const [filterTabs, setFilterTabs] = createSignal(savedTabs.list());
  const [editingFilterTabId, setEditingFilterTabId] = createSignal<string>();
  const [detail, setDetail] = createSignal<SessionListItem>();
  const [detailToken, setDetailToken] = createSignal(0);
  let detailTokenSeq = 0;
  type TitleWatcher = {
    agent: SessionListItem["agent"];
    sessionName?: string;
    sessionId: string;
    remaining: number;
    timer?: ReturnType<typeof setTimeout>;
  };
  const titleWatchers = new Map<string, TitleWatcher>();
  const [usage, setUsage] = createSignal<MergedAccountUsage>();
  const [usageLoadingScopes, setLoadingScopes] = createSignal<ReadonlySet<AccountUsageScope>>(new Set<AccountUsageScope>());
  const [usageError, setUsageError] = createSignal<string>();
  const [cliUpdates, setCliUpdates] = createSignal<Partial<Record<Agent, CodexUpdateInfo>>>({});
  const [cliUpdatePending, setCliUpdatePending] = createSignal<ReadonlySet<Agent>>(new Set<Agent>());
  // Web サーバー自身の版と更新の状態（エンジンではなく Web サーバーが知らせる）。
  const [webUpdate, setWebUpdate] = createSignal<WebUpdateStatus | undefined>();
  const versionReloader = createVersionReloader();
  const [bodySearch, setBodySearch] = createSignal<BodySearch>({ items: [], loading: false, query: "" });
  const [noticeRevision, setNoticeRevision] = createSignal(0);
  const newSessionSocket = () => !demoMode && online ? client : undefined;
  const auth = createAuthStore({
    socket: newSessionSocket,
    version,
    demo: () => demoMode,
  });
  const chat = createChatStore(newSessionSocket, version, () => demoMode, registerNewSession, (item, id, kind) => {
    const waiting = [...currentPending.values()].find(entry => entry.id === id && entry.kind === kind
      && (entry.session === item.sessionName || entry.session === item.sessionId));
    if (!demoMode || !waiting || demoConfirmation !== kind) return;
    applyActivity({ type: "remote_pending_cleared", v: 2, id, kind, session: waiting.session });
    demoConfirmation = kind === "approval" ? "question" : "complete";
    showDemoConfirmation();
    publishList();
  }, {
    endpoint: () => endpoint,
    storage,
    hostSupports: () => hello()?.reviewCards === 1,
    livePreviewFor: (session) => activity.previewFor(session),
    processingStartedAtFor: (session) => activity.processingStartedAtFor(session),
    markProcessingStarted: (session, atMs) => activity.markProcessingStarted(session, atMs),
  }, status => {
    if (demoMode && applyActivity(status)) publishList();
  }, item => {
    // 新規会話の初回送信など、正式タイトルがまだ確定していない会話は一覧を自動更新して追う。
    if (!demoMode && (isPlaceholderTitle(item.title) || item.sessionId === item.sessionName || titleWatchers.has(item.key))) {
      watchMaterializedTitle(item);
    }
  });

  function isPlaceholderTitle(title: string | undefined): boolean {
    const trimmed = title?.trim() ?? "";
    return !trimmed || trimmed === "新しい会話" || trimmed === "New conversation" || trimmed === "新規";
  }

  function stopTitleWatcher(key: string): void {
    const watcher = titleWatchers.get(key);
    if (!watcher) return;
    if (watcher.timer !== undefined) clearTimeout(watcher.timer);
    titleWatchers.delete(key);
  }

  function stopAllTitleWatchers(): void {
    for (const watcher of titleWatchers.values()) {
      if (watcher.timer !== undefined) clearTimeout(watcher.timer);
    }
    titleWatchers.clear();
  }

  function matchesHistoryForWatcher(row: ClaudeSessionInfo, watcher: TitleWatcher): boolean {
    if ((row.agent ?? "claude") !== watcher.agent) return false;
    if (row.sessionId === watcher.sessionId) return true;
    return !!watcher.sessionName && row.liveSessionName === watcher.sessionName;
  }

  function isTitleResolved(row: ClaudeSessionInfo, watcher: TitleWatcher): boolean {
    if (row.hasProviderTitle === true) return true;
    // agy は hasProviderTitle を返さないことがあるため、仮名以外かつ実 ID が確定したら完了とみなす。
    if (watcher.agent === "agy") {
      return !isPlaceholderTitle(row.title) && (!watcher.sessionName || row.sessionId !== watcher.sessionName);
    }
    return false;
  }

  function scheduleWatcherPoll(key: string): void {
    const watcher = titleWatchers.get(key);
    if (!watcher || !online || !client || demoMode) return;
    if (watcher.timer !== undefined) clearTimeout(watcher.timer);
    if (watcher.remaining <= 0) {
      titleWatchers.delete(key);
      return;
    }
    const socket = client;
    const epoch = generation;
    const delay = watcher.agent === "codex" ? 4_000 : 2_500;
    watcher.timer = setTimeout(() => {
      const currentWatcher = titleWatchers.get(key);
      if (!currentWatcher || !currentChannel(socket, epoch)) return;
      currentWatcher.timer = undefined;
      currentWatcher.remaining -= 1;
      void fetchLists(socket, epoch);
    }, delay);
  }

  function watchMaterializedTitle(item: SessionListItem): void {
    if (demoMode || !online || !client) return;
    const existing = titleWatchers.get(item.key);
    const maxAttempts = item.agent === "codex" ? 15 : 12;
    if (existing) {
      existing.sessionName = item.sessionName ?? existing.sessionName;
      existing.sessionId = item.sessionId;
      existing.remaining = Math.max(existing.remaining, maxAttempts);
      if (existing.timer === undefined) scheduleWatcherPoll(item.key);
      return;
    }
    titleWatchers.set(item.key, {
      agent: item.agent,
      sessionName: item.sessionName,
      sessionId: item.sessionId,
      remaining: maxAttempts,
    });
    scheduleWatcherPoll(item.key);
  }

  function reconcileTitleWatchers(): void {
    if (!titleWatchers.size) return;
    for (const [key, watcher] of [...titleWatchers]) {
      const matched = history.find(row => matchesHistoryForWatcher(row, watcher));
      if (matched && isTitleResolved(matched, watcher)) {
        stopTitleWatcher(key);
        continue;
      }
      if (matched) watcher.sessionId = matched.sessionId;
      if (watcher.remaining <= 0) {
        stopTitleWatcher(key);
      } else if (watcher.timer === undefined) {
        scheduleWatcherPoll(key);
      }
    }
  }

  function showDemoConfirmation() {
    if (demoConfirmation !== "complete") applyActivity(demoConfirmations[demoConfirmation]);
  }

  function touchNotices(): void {
    setNoticeRevision(value => value + 1);
  }

  function noticeRows() {
    noticeRevision();
    return noticeHistory.visibleRows();
  }

  function filteredItems() {
    return filterSessions(items(), filters(), undefined, detail()?.key);
  }

  function activeFilterTabId(): string | undefined {
    if (!hasActiveFilters(filters())) return undefined;
    return findMatchingFilterTab(filterTabs(), filters(), editingFilterTabId())?.id;
  }

  function modifiedFilterTabId(): string | undefined {
    const tab = filterTabs().find(tab => tab.id === editingFilterTabId());
    return tab && !filtersEqual(tab.filters, filters()) ? tab.id : undefined;
  }

  function version(): number {
    return Math.max(1, Math.min(2, channel?.maxVersion ?? 1));
  }

  function reportError(error: unknown, code: string): void {
    const message = errorText(error);
    if (code !== "connection-unrecovered") setOperationError(message);
    noticeHistory.record({ kind: "operationError", title: message, errorCode: code });
    touchNotices();
  }

  function changeEndpoint(next: string): void {
    if (endpoint === next) return;
    endpoint = next;
    noticeHistory = new NoticeHistory(endpoint, storage);
    restoreUsage();
    if (showingNotices) noticeHistory.open();
    touchNotices();
  }

  function restoreUsage(): void {
    currentUsage = endpoint === demoEndpoint ? undefined : readStored<MergedAccountUsage | undefined>(
      storage, usageCacheKey + endpoint, undefined);
    setUsage(currentUsage);
  }

  function projectSearchResults(): void {
    const searchFilters = { ...currentFilters, query: "" };
    const knownItems = selected && !currentItems.some(item => item.key === selected?.key)
      ? [...currentItems, selected] : currentItems;
    const results = searchResults.map(result => normalizeSearchResult(result, knownItems));
    const projected = results.map(item => ({
      ...item, pinned: pins.isPinned(endpoint, item), unread: unread.isUnread(endpoint, item),
    })).filter(item => matchesSessionFilter(item, searchFilters, undefined, selected?.key));
    const hasStatusFilter = (["live", "turn", "unread", "worktree"] as const).some(key => currentFilters[key] !== "off");
    const message = searchCoordinates.message ?? (!searchCoordinates.loading && searchCoordinates.query && !projected.length
      ? hasStatusFilter && searchResults.length > 0
        ? t("見つかった会話に、この状態の条件に合うものはありません。", "None of the matching conversations meet the current status filter.")
        : t("本文に一致する会話はありません。", "No conversations match your search text.")
      : undefined);
    setBodySearch({ ...searchCoordinates, items: projected, message });
  }

  function withRecoveredWork(item: SessionListItem): SessionListItem {
    const previous = recoveringWork.get(item.key);
    if (!previous || previous.sessionName !== item.sessionName) return item;
    if (online && (item.turn || (item.sessionName && activity.hasProcessingState(item.sessionName)))) {
      recoveringWork.delete(item.key);
      return item;
    }
    return {
      ...item, busy: true, unread: false, recovery: recoveryPhase,
      running: online && receivedAgentSnapshot ? item.running : previous.running, snippet: previous.snippet,
    };
  }

  function publishList(fresh = false, resynced = false): void {
    const options = { endpoint, liveSessionsResolved: resolved, unread, pins };
    const visibleActivity = online || demoMode ? activity : undefined;
    currentItems = normalizeSessionList(history, runtimes, visibleActivity, options);
    if (fresh) {
      unread.noteFreshList(endpoint, currentItems);
      currentItems = normalizeSessionList(history, runtimes, visibleActivity, options);
    }
    for (const [key, { row, epoch }] of newlyCreated) {
      const index = currentItems.findIndex(item => item.key === key);
      const listed = currentItems[index];
      const byRuntime = row.sessionName
        ? currentItems.find(item => item.sessionName === row.sessionName && item.agent === row.agent)
        : undefined;
      if ((listed && ((resynced && epoch !== generation) || (listed.sessionName && listed.sessionName === row.sessionName)))
        || (byRuntime && byRuntime.key !== key)) {
        newlyCreated.delete(key);
      } else if (!byRuntime) {
        if (index !== -1) currentItems.splice(index, 1);
        currentItems.unshift({
          ...row, ...activity.status(visibleActivity ? row.sessionName : undefined), recovery: undefined,
          pinned: pins.isPinned(endpoint, row),
        });
      }
    }
    currentItems = currentItems.map(withRecoveredWork);
    const listedSelection = selected
      ? currentItems.find(row => row.key === selected!.key)
        ?? (selected.sessionName && selected.sessionId === selected.sessionName
          ? currentItems.find(row => row.sessionName === selected!.sessionName && row.agent === selected!.agent)
          : undefined)
      : undefined;
    if (selected) {
      const previousKey = selected.key;
      if (listedSelection && listedSelection.key !== previousKey) {
        chat.adoptSessionIdentity(previousKey, listedSelection);
        unread.setOpenConversation(endpoint, listedSelection.key, currentItems);
        const watcher = titleWatchers.get(previousKey);
        if (watcher) {
          if (watcher.timer !== undefined) {
            clearTimeout(watcher.timer);
            watcher.timer = undefined;
          }
          titleWatchers.delete(previousKey);
          stopTitleWatcher(listedSelection.key);
          watcher.sessionId = listedSelection.sessionId;
          titleWatchers.set(listedSelection.key, watcher);
          if (!fresh) scheduleWatcherPoll(listedSelection.key);
        }
      }
      selected = listedSelection ?? withRecoveredWork({
        ...selected, ...activity.status(visibleActivity ? selected.sessionName : undefined),
        recovery: undefined, pinned: pins.isPinned(endpoint, selected), unread: false,
      });
    }
    setItems(currentItems);
    setDetail(selected);
    projectSearchResults();
    if (fresh) {
      if (listedSelection) chat.syncRuntime(listedSelection);
      reconcileTitleWatchers();
    }
  }

  function setRecovery(phase?: SessionRecovery): void {
    recoveryPhase = phase;
    setRecoverySignal(phase);
  }

  function finishRecovery(): void {
    clearTimeout(recoveryTimer);
    recoveringWork.clear();
    expectAgentSnapshot = false;
    recoveryListReady = false;
    setRecovery(undefined);
  }

  function beginRecovery(): void {
    recoveringWork.clear();
    for (const { key, busy, turn, sessionName, running, snippet } of selected ? [...currentItems, selected] : currentItems) {
      if (busy && !turn) recoveringWork.set(key, { sessionName, running, snippet });
    }
    expectAgentSnapshot ||= receivedAgentSnapshot;
    recoveryListReady = false;
    clearTimeout(recoveryTimer);
    setRecovery("reconnecting");
    recoveryTimer = setTimeout(() => {
      setRecovery("stale");
      publishList();
    }, recoveryStaleAfter);
  }

  function clearActivity(): void {
    activity.clear();
    receivedAgentSnapshot = false;
    receivedStatus.clear();
    currentPending.clear();
    setPending([]);
  }

  function noteRecoveryList(): void {
    // 同じ Hub では初回の処理状態の通知に続いて、全会話のエージェント数が届く。旧ホストにも猶予の上限を設ける。
    if (!expectAgentSnapshot || receivedAgentSnapshot || !recoveringWork.size) {
      finishRecovery();
    } else if (!recoveryListReady) {
      recoveryListReady = true;
      recoveryTimer = setTimeout(() => {
        finishRecovery();
        publishList();
      }, recoverySnapshotGrace);
    }
  }

  function clearSearch(): void {
    searchRequest++;
    searchHasRun = false;
    searchResults = [];
    searchCoordinates = { query: "", loading: false, message: undefined };
    projectSearchResults();
  }

  function resetLiveData(): void {
    chat.resetEndpoint();
    auth.reset();
    clearTimeout(refreshTimer);
    clearInterval(updateTimer);
    stopAllTitleWatchers();
    online = false;
    channel = undefined;
    listRequest++;
    finishRecovery();
    clearActivity();
    unread.clearOpen();
    selected = undefined;
    setDetailToken(0);
    newlyCreated.clear();
    history = [];
    runtimes = [];
    resolved = false;
    clearSearch();
    publishList();
    restoreUsage();
    loadingUsage = false;
    updateRequests.clear();
    installing.clear();
    setHello(undefined);
    setOperationError(undefined);
    setUsageError(undefined);
    setLoadingScopes(new Set<AccountUsageScope>());
    setCliUpdates({});
    setCliUpdatePending(new Set<Agent>());
  }

  function stopClient(): void {
    generation++;
    const previous = client;
    client = undefined;
    previous?.disconnect();
    resetLiveData();
  }

  function currentChannel(socket: WsClient, epoch: number): boolean {
    return client === socket && generation === epoch && online;
  }

  async function fetchLists(socket: WsClient, epoch: number, close?: ReturnType<UnreadTracker["setOpenConversation"]>): Promise<void> {
    const ticket = ++listRequest;
    const timeout = close ? 10_000 : undefined;
    try {
      const historyReply = await socket.request(
        { type: "claude_session_list_request", v: version(), id: socket.makeId() }, timeout,
        { accept: message => message.type === "claude_session_list_response" });
      if (!currentChannel(socket, epoch) || historyReply.type !== "claude_session_list_response") return;
      // 閉じた会話の既読時刻は履歴の応答だけで確定できる。
      if (close) {
        unread.confirmClosed(close, normalizeSessionList(historyReply.claudeSessions, [], activity, {
          liveSessionsResolved: historyReply.liveSessionsResolved,
        }));
        publishList();
      }
      if (ticket !== listRequest) return;
      const firstPage = historyReply.liveSessionsResolved ? undefined : await socket.request(
        { type: "session_list_request", v: version(), id: socket.makeId() }, undefined,
        { accept: message => message.type === "session_list_response" }).catch(() => undefined);
      if (!currentChannel(socket, epoch) || ticket !== listRequest) return;
      let livePage = firstPage?.type === "session_list_response" ? firstPage : undefined;
      const sessions = [...(livePage?.sessions ?? [])];
      const cursors = new Set<string>();
      while (ticket === listRequest && livePage?.nextCursor && !cursors.has(livePage.nextCursor)) {
        const cursor = livePage.nextCursor;
        cursors.add(cursor);
        const reply = await socket.request({ type: "session_list_request", v: version(), id: socket.makeId(), cursor },
          undefined, { accept: message => message.type === "session_list_response" }).catch(() => undefined);
        if (!currentChannel(socket, epoch)) return;
        livePage = reply?.type === "session_list_response" ? reply : undefined;
        if (livePage) sessions.push(...livePage.sessions);
      }
      if (ticket !== listRequest) return;
      const resynced = recoveryPhase === "syncing";
      if (resynced && !historyReply.liveSessionsResolved && (!livePage || livePage.nextCursor)) {
        scheduleList(socket, epoch, recoveryRetryDelay);
        return;
      }
      if (resynced) noteRecoveryList();
      history = historyReply.claudeSessions;
      if (historyReply.liveSessionsResolved || firstPage?.type === "session_list_response") runtimes = sessions;
      resolved = historyReply.liveSessionsResolved === true;
      publishList(true, resynced);
    } catch (error) {
      if (currentChannel(socket, epoch) && ticket === listRequest) {
        if (recoveryPhase === "syncing") scheduleList(socket, epoch, recoveryRetryDelay);
        else reportError(error, "session-list");
      }
    } finally {
      if (close) {
        unread.confirmClosed(close);
        if (currentChannel(socket, epoch)) publishList();
      }
    }
  }

  function scheduleList(socket: WsClient, epoch: number, delay = 500): void {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      if (currentChannel(socket, epoch)) void fetchLists(socket, epoch);
    }, delay);
  }

  async function refreshUsage(): Promise<void> {
    if (demoMode || loadingUsage || !online || !client) return;
    const socket = client;
    const epoch = generation;
    loadingUsage = true;
    setUsageError(undefined);
    await fetchAccountUsage(socket, {
      v: version(),
      onResponse(response, scope) {
        if (!currentChannel(socket, epoch)) return;
        currentUsage = mergeAccountUsageResponse(currentUsage, response, scope);
        setUsage(currentUsage);
        const { pending: _, ...cached } = currentUsage;
        writeStored(storage, usageCacheKey + endpoint, cached);
      },
      onPending(scopes) {
        if (currentChannel(socket, epoch)) setLoadingScopes(scopes);
      },
    }).catch(error => {
      if (currentChannel(socket, epoch)) setUsageError(errorText(error));
    }).finally(() => {
      if (currentChannel(socket, epoch)) loadingUsage = false;
    });
  }

  function publishUpdate(agent: Agent, update: CodexUpdateInfo): void {
    const previous = installing.get(agent);
    if (previous && update.status === "unavailable" && !update.blockedByPolicy && !update.deferredByPolicyCheck) {
      update = { ...previous, status: "failed", error: update.error ?? t("更新結果を確認できませんでした。", "Could not verify the update result.") };
    }
    setCliUpdates(value => ({ ...value, [agent]: update }));
    noticeHistory.recordCliUpdate(agent, update);
    touchNotices();
  }

  /** Web クライアントを新しい版へ入れ替える（Web サーバーが終了し、見張り役が入れ替えて起動し直す）。 */
  function applyWebUpdate(): void {
    const status = webUpdate();
    if (!online || !client || !status?.supervised || status.state === "updating") return;
    noticeHistory.recordUpdate({ target: "web", state: "updating", version: status.latestVersion, start: "manual" });
    setWebUpdate({ ...status, state: "updating" });
    touchNotices();
    client.send({ type: "web_update_request", v: 1, action: "apply" });
  }

  function setWebAutoUpdate(autoUpdate: boolean): void {
    const status = webUpdate();
    if (!online || !client || !status?.supervised) return;
    setWebUpdate({ ...status, autoUpdate });
    client.send({ type: "web_update_request", v: 1, action: "set_auto", autoUpdate });
  }

  function requestUpdate(agent: Agent, action: "check" | "apply" = "apply"): void {
    if (demoMode) {
      if (action === "check") return;
      const previous = cliUpdates()[agent];
      if (previous?.canUpdate && previous.latestVersion) {
        noticeHistory.recordUpdate({ target: agent, state: "updating", start: "manual", version: previous.latestVersion });
        publishUpdate(agent, { status: "updated", currentVersion: previous.latestVersion, canUpdate: false });
      }
      return;
    }
    if (!online || !client || updateRequests.has(agent) || !(agent === "claude" ? channel?.claudeUpdate : channel?.codexUpdate)) return;
    const socket = client;
    const epoch = generation;
    const previous = cliUpdates()[agent];
    if (action === "apply" && (!previous?.canUpdate || previous.blockedByPolicy
      || (previous.status !== "available" && previous.status !== "failed"))) return;
    updateRequests.add(agent);
    setCliUpdatePending(new Set(updateRequests));
    const fields = {
      v: version(), id: socket.makeId(), action: action === "apply" ? "install" as const : "check" as const,
    };
    const request = agent === "claude"
      ? { ...fields, type: "claude_update_request" as const }
      : { ...fields, type: "codex_update_request" as const };
    if (action === "apply") {
      if (previous) installing.set(agent, previous);
      noticeHistory.recordUpdate({ target: agent, state: "updating", version: previous?.latestVersion, start: "manual" });
      setCliUpdates(value => ({ ...value, [agent]: { ...previous, status: "updating", canUpdate: false } }));
      touchNotices();
    }
    void socket.request(request, action === "apply" ? 60_000 : undefined, {
      accept: response => response.type === (agent === "claude" ? "claude_update_response" : "codex_update_response"),
    }).catch(error => {
      if (!currentChannel(socket, epoch)) return;
      if (action === "apply") publishUpdate(agent, {
        status: "failed", canUpdate: previous?.canUpdate ?? false,
        latestVersion: previous?.latestVersion, currentVersion: previous?.currentVersion, error: errorText(error),
      });
      else reportError(error, agent + "-update-check");
    }).finally(() => {
      if (!currentChannel(socket, epoch)) return;
      updateRequests.delete(agent);
      installing.delete(agent);
      setCliUpdatePending(new Set(updateRequests));
    });
  }

  function checkUpdates(): void {
    if (channel?.claudeUpdate) requestUpdate("claude", "check");
    if (channel?.codexUpdate) requestUpdate("codex", "check");
  }

  async function initialize(socket: WsClient, epoch: number): Promise<void> {
    try {
      socket.send({ type: "session_preview_watch", enabled: true, v: version() });
    } catch (error) {
      if (currentChannel(socket, epoch)) reportError(error, "preview-watch");
    }
    await fetchLists(socket, epoch);
    if (!currentChannel(socket, epoch)) return;
    await refreshUsage();
    if (!currentChannel(socket, epoch)) return;
    checkUpdates();
    clearInterval(updateTimer);
    updateTimer = setInterval(checkUpdates, 15 * 60_000);
    if (channel?.tailiiBots) {
      void socket.request({ type: "tailii_bot_request", action: "notices", v: version(), requestId: socket.makeId() },
        undefined, { accept: response => response.type === "tailii_bot_result" }).catch(() => undefined);
    }
  }

  function applyActivity(message: ControlMessage): boolean {
    switch (message.type) {
      case "remote_pending":
        for (const [key, entry] of currentPending) {
          if (entry.kind === message.kind && entry.session === message.session) currentPending.delete(key);
        }
        currentPending.set(pendingKey(message), message);
        break;
      case "remote_pending_cleared":
        currentPending.delete(pendingKey(message));
        break;
      case "remote_pending_snapshot":
        for (const [key, entry] of currentPending) {
          if (entry.kind === message.kind) currentPending.delete(key);
        }
        for (const item of message.items) {
          const entry = { ...item, kind: message.kind };
          currentPending.set(pendingKey(entry), entry);
        }
        break;
      case "question_dismiss":
        for (const [key, entry] of currentPending) {
          if (entry.kind === "question" && entry.id === message.id) currentPending.delete(key);
        }
        break;
      case "session_processing_state":
      case "pane_preview":
      case "api_agent_status":
      case "session_agent_counts":
        break;
      default:
        return false;
    }
    activity.apply(message);
    if (online || demoMode) setPending([...currentPending.values()]);
    return true;
  }

  function receive(socket: WsClient, message: ControlMessage): void {
    if (message.type === "channel_hello") {
      channel = message;
      setHello({ ...message, v: version() });
      if (!online) {
        online = true;
        if (recoveryPhase) {
          clearTimeout(recoveryTimer);
          setRecovery("syncing");
        }
        setPending([...currentPending.values()]);
        publishList();
        setStatus("connected");
        setConnectionError(undefined);
        noticeHistory.observeHostVersion(message.serverVersion, message.updateError);
        touchNotices();
        if (selected) void chat.attach();
        void initialize(socket, generation);
      }
      return;
    }
    chat.receive(message);
    if (applyActivity(message)) {
      if (message.type === "session_agent_counts" && message.replace) {
        receivedAgentSnapshot = true;
        if (recoveryListReady) finishRecovery();
      }
      if (!online) return;
      if (message.type === "session_processing_state" || message.type === "pane_preview" || message.type === "api_agent_status") {
        const before = receivedStatus.get(message.session);
        const after = activity.status(message.session).busy;
        receivedStatus.set(message.session, after);
        if (before !== after && (before !== undefined || after)) scheduleList(socket, generation);
      }
      publishList();
      return;
    }
    switch (message.type) {
      case "session_liveness_event":
        if (!message.alive) {
          activity.retireRuntime(message.session);
          receivedStatus.delete(message.session);
          for (const [key, entry] of currentPending) if (entry.session === message.session) currentPending.delete(key);
          setPending([...currentPending.values()]);
          for (const [key, { row }] of newlyCreated) if (row.sessionName === message.session) newlyCreated.delete(key);
        }
        if (online) scheduleList(socket, generation);
        break;
      case "error":
        if (!message.id) reportError(message.message, message.code);
        break;
      case "claude_update_response":
      case "codex_update_response":
        publishUpdate(message.type === "claude_update_response" ? "claude" : "codex", message.update);
        break;
      case "web_update_status":
        setWebUpdate(message);
        noticeHistory.observeWebUpdate(message);
        touchNotices();
        // サーバーが新しい版・ビルドへ入れ替わっていたら、開いたままの古い画面を読み込み直す。
        versionReloader.observe(message.version, message.buildId);
        break;
      case "auth_flow_event":
        auth.ingestEvent(message.flow);
        break;
      case "host_notices":
      case "task_notification":
      case "tailii_bot_result":
        noticeHistory.applyMessage(message);
        touchNotices();
        break;
    }
  }

  function connect(value = targetUrl): boolean {
    const url = websocketUrl(value);
    if (!url) {
      setConnectionError(t("ws:// または wss:// で始まる接続先を入力してください。", "Enter an endpoint starting with ws:// or wss://."));
      return false;
    }
    stopClient();
    targetUrl = url;
    demoMode = false;
    setDemoSignal(false);
    setWsUrl(url);
    setConnectionError(undefined);
    writeStored(storage, urlKey, url);
    writeStored(storage, demoKey, false);
    changeEndpoint(url);
    const socket = new WsClient({
      url,
      createSocket: options.createSocket,
      onStatus(next) {
        if (client !== socket) return;
        if (next !== "connected") setStatus(next);
        if (next !== "reconnecting") return;
        if (online) {
          beginRecovery();
          generation++;
          online = false;
          channel = undefined;
          chat.disconnected();
          clearTimeout(refreshTimer);
          clearInterval(updateTimer);
          stopAllTitleWatchers();
          loadingUsage = false;
          updateRequests.clear();
          installing.clear();
          setLoadingScopes(new Set<AccountUsageScope>());
          setCliUpdatePending(new Set<Agent>());
          if (searchCoordinates.loading) {
            searchCoordinates = { ...searchCoordinates, loading: false, message: t("接続が切れたため検索が止まりました。", "Search stopped because the connection was lost.") };
          }
        }
        clearActivity();
        publishList();
      },
      onMessage(message) { if (client === socket) receive(socket, message); },
      onUnrecoveredError(message) {
        if (client !== socket) return;
        setConnectionError(message);
        reportError(message, "connection-unrecovered");
      },
    });
    client = socket;
    setStatus("connecting");
    socket.connect();
    return true;
  }

  function loadDemo(): void {
    stopClient();
    changeEndpoint(demoEndpoint);
    const storedTime = readStored<number | undefined>(storage, demoTimeKey, undefined);
    const demoTime = typeof storedTime === "number" && Number.isFinite(storedTime) ? storedTime : Date.now();
    const data = createDemoData(demoTime);
    if (storedTime !== demoTime) {
      writeStored(storage, demoTimeKey, demoTime);
      const sample = normalizeSessionList(data.claudeSessions, [], undefined).find(item => item.sessionId === "demo-test");
      if (sample?.updatedAt !== undefined) unread.markRead(endpoint, { ...sample, updatedAt: sample.updatedAt - 1 });
    }
    channel = data.hello;
    setHello(data.hello);
    history = data.claudeSessions;
    runtimes = data.sessions;
    resolved = true;
    const demos = normalizeSessionList(history, runtimes);
    for (const event of data.activity) {
      applyActivity(event);
      if (event.type === "api_agent_status") {
        const item = demos.find(row => row.sessionName === event.session);
        if (item) chat.seedDemoApiStatus(item, event);
      }
    }
    demoConfirmation = "approval";
    showDemoConfirmation();
    currentUsage = mergeAccountUsageResponse(undefined, data.usage);
    setUsage(currentUsage);
    for (const agent of ["claude", "codex"] as const) {
      const update = data.updates[agent];
      if (update) publishUpdate(agent, update);
    }
    noticeHistory.recordHostNotices(data.notices);
    noticeHistory.applyMessage({ type: "tailii_bot_result", v: data.hello.v, requestId: "demo-bot", ok: true,
      notices: data.appNotices });
    touchNotices();
    setStatus("disconnected");
    setConnectionError(undefined);
    publishList(true);
  }

  function setDemo(enabled: boolean): void {
    if (demoMode === enabled) return;
    demoMode = enabled;
    setDemoSignal(enabled);
    writeStored(storage, demoKey, enabled);
    if (enabled) loadDemo();
    else connect(targetUrl);
  }

  function disconnect(): void {
    stopClient();
    if (demoMode) {
      demoMode = false;
      setDemoSignal(false);
      writeStored(storage, demoKey, false);
      changeEndpoint(targetUrl);
    }
    setStatus("disconnected");
    setConnectionError(undefined);
  }

  function start(): void {
    if (started) return;
    started = true;
    if (demoMode) loadDemo();
    else connect(targetUrl);
  }

  function dispose(): void {
    started = false;
    stopClient();
  }

  function resetUrl(): string {
    targetUrl = defaultWsUrl;
    setWsUrl(targetUrl);
    writeStored(storage, urlKey, targetUrl);
    return targetUrl;
  }

  function replaceFilters(next: SessionFilterState): void {
    const sameQuery = currentFilters.query.trim() === next.query.trim();
    const searchWasRun = searchHasRun;
    currentFilters = normalizeFilterState(next);
    setFilterSignal(currentFilters);
    const persisted = { ...currentFilters, query: "" };
    writeStored(storage, filterKey, persisted);
    if (!sameQuery) clearSearch();
    else if (searchWasRun) searchBody();
  }

  function setFilters(next: SessionFilterState): void {
    if (!editingFilterTabId()) setEditingFilterTabId(activeFilterTabId());
    replaceFilters(next);
  }

  function setQuery(query: string): void {
    if (query === currentFilters.query) return;
    if (!editingFilterTabId()) setEditingFilterTabId(activeFilterTabId());
    currentFilters = { ...currentFilters, query };
    setFilterSignal(currentFilters);
    clearSearch();
  }

  function applyFilterTab(id: string | null): void {
    if (id === null) {
      setEditingFilterTabId(undefined);
      replaceFilters(defaultSessionFilters);
      return;
    }
    const tab = filterTabs().find(tab => tab.id === id);
    if (!tab) return;
    setEditingFilterTabId(tab.id);
    replaceFilters(tab.filters);
  }

  function saveFilterTab(label?: string) {
    if (!hasActiveFilters(currentFilters)) return undefined;
    const existing = findMatchingFilterTab(filterTabs(), currentFilters, editingFilterTabId());
    if (existing) return selectSavedFilterTab(existing);
    if (filterTabs().length >= filterTabLimit) return undefined;
    return selectSavedFilterTab(savedTabs.add(currentFilters, label));
  }

  function updateFilterTab(id: string, label?: string) {
    const tab = savedTabs.update(id, currentFilters, label);
    if (tab) return selectSavedFilterTab(tab);
  }

  function selectSavedFilterTab(tab: SavedFilterTab): SavedFilterTab {
    // 保存時に検索語の前後の空白だけを取り除く。実行済みの本文検索はそのまま使う。
    if (tab.filters.query !== currentFilters.query) {
      currentFilters = { ...tab.filters };
      setFilterSignal(currentFilters);
    }
    setEditingFilterTabId(tab.id);
    setFilterTabs(savedTabs.list());
    return tab;
  }

  function renameFilterTab(id: string, label: string): boolean {
    const current = filterTabs().find(tab => tab.id === id);
    const name = label.trim();
    if (!current || !name || !savedTabs.update(id, current.filters, name)) return false;
    setFilterTabs(savedTabs.list());
    return true;
  }

  function removeFilterTab(id: string): boolean {
    if (!savedTabs.remove(id)) return false;
    if (editingFilterTabId() === id) setEditingFilterTabId(undefined);
    setFilterTabs(savedTabs.list());
    return true;
  }

  function searchBody(): void {
    const query = currentFilters.query.trim();
    if (!query) return;
    const ticket = ++searchRequest;
    searchHasRun = true;
    searchResults = [];
    searchCoordinates = { query, loading: true, message: undefined };
    projectSearchResults();
    const providerOnly = currentFilters.claude === "only" || currentFilters.codex === "only" || currentFilters.agy === "only";
    const agents = (["claude", "codex"] as const).filter(agent => {
      if (currentFilters.api === "only" && agent === "codex") return false;
      return providerOnly ? currentFilters[agent] === "only" : currentFilters[agent] !== "exclude";
    });
    const executionRoute = currentFilters.api === "only" ? "api"
      : currentFilters.api === "exclude" ? "terminal" : undefined;
    if (demoMode) {
      const needle = query.toLowerCase();
      searchResults = currentItems.filter(item => (item.lastMessage || "").toLowerCase().includes(needle))
        .map(item => ({ ...item, snippet: item.lastMessage ?? "" }));
      searchCoordinates = { ...searchCoordinates, loading: false };
      projectSearchResults();
      return;
    }
    if (!agents.length || !online || !client) {
      searchCoordinates = { ...searchCoordinates, loading: false, message: !agents.length
        ? t("この絞り込み条件でホストの本文検索は行われません。", "Host full-text search is unavailable with the current filter settings.")
        : t("ホストに接続すると本文を検索できます。", "Connect to the host to search conversation bodies.") };
      projectSearchResults();
      return;
    }
    const socket = client;
    const epoch = generation;
    const cwd = currentFilters.cwdScope || undefined;
    const filterRequired = agents.length !== 2 || !!cwd;
    function apply(response: MessageOf<"session_search_response">): void {
      if (!currentChannel(socket, epoch) || ticket !== searchRequest) return;
      if ((filterRequired && !response.supportsFilters) || (executionRoute && !response.supportsExecutionRouteFilter)) {
        searchResults = [];
        searchCoordinates = { ...searchCoordinates, loading: false,
          message: t("この条件で本文を検索するにはホストを更新してください。", "Please update the host to search conversation bodies with these filters.") };
      } else {
        searchResults = response.results.map(result => ({
          ...result,
          executionRoute: response.supportsExecutionRouteFilter ? result.executionRoute ?? "terminal" : result.executionRoute,
        }));
        searchCoordinates = { ...searchCoordinates, loading: response.complete === false, message: undefined };
      }
      projectSearchResults();
    }
    void socket.request({
      type: "session_search_request", v: version(), id: socket.makeId(), query, limit: searchLimit,
      ...(agents.length !== 2 ? { agents } : {}), ...(cwd ? { cwd } : {}), ...(executionRoute ? { executionRoute } : {}),
    }, 60_000, {
      onResponse: response => { if (response.type === "session_search_response") apply(response); },
      accept: response => response.type === "session_search_response" && (response.complete !== false
        || (filterRequired && !response.supportsFilters) || (!!executionRoute && !response.supportsExecutionRouteFilter)),
    }).catch(error => {
      if (!currentChannel(socket, epoch) || ticket !== searchRequest) return;
      searchCoordinates = { ...searchCoordinates, loading: false, message: errorText(error) };
      projectSearchResults();
    });
  }

  function openDetail(item: SessionListItem): void {
    const switching = selected?.key !== item.key;
    selected = item;
    if (switching || detailToken() === 0) setDetailToken(++detailTokenSeq);
    unread.markRead(endpoint, item);
    const closed = unread.setOpenConversation(endpoint, item.key, currentItems);
    publishList();
    const waiting = [...currentPending.values()].filter(entry => entry.session === item.sessionName || entry.session === item.sessionId);
    chat.open(item, waiting.find(entry => entry.kind === "approval") ?? waiting.find(entry => entry.kind === "question"),
      demoMode ? activity.previewFor(item.sessionName) : undefined);
    if (closed && online && client) void fetchLists(client, generation, closed);
    else if (closed) unread.confirmClosed(closed);
  }

  function closeDetail(): void {
    chat.leave();
    selected = undefined;
    setDetailToken(0);
    const closed = unread.setOpenConversation(endpoint, undefined, currentItems);
    if (closed && online && client) void fetchLists(client, generation, closed);
    else if (closed) unread.confirmClosed(closed);
    publishList();
  }

  function togglePin(item: SessionListItem): boolean {
    const pinned = pins.toggle(endpoint, item);
    publishList();
    return pinned;
  }

  function markRead(item: SessionListItem): void {
    unread.markRead(endpoint, item);
    publishList();
  }

  function clearSessionCache(item: SessionListItem): void {
    chat.clearCache(item.key);
    unread.markRead(endpoint, item);
    publishList();
  }

  function dropPendingForSession(name?: string, sessionId?: string): void {
    let changed = false;
    for (const [key, entry] of currentPending) {
      if ((name && entry.session === name) || (sessionId && entry.session === sessionId)) {
        currentPending.delete(key);
        changed = true;
      }
    }
    if (changed) setPending([...currentPending.values()]);
  }

  function removeNewlyCreatedFor(item: SessionListItem): void {
    newlyCreated.delete(item.key);
    stopTitleWatcher(item.key);
    if (item.sessionName) {
      for (const [key, entry] of newlyCreated) {
        if (entry.row.sessionName === item.sessionName) newlyCreated.delete(key);
      }
      for (const [key, watcher] of titleWatchers) {
        if (watcher.sessionName === item.sessionName) stopTitleWatcher(key);
      }
    }
  }

  async function killSession(item: SessionListItem): Promise<boolean> {
    const name = item.sessionName;
    if (!name || !item.live) return false;
    if (!demoMode && (!online || !client)) return false;

    if (demoMode) {
      unread.markRead(endpoint, item);
      activity.retireRuntime(name);
      receivedStatus.delete(name);
      dropPendingForSession(name, item.sessionId);
      removeNewlyCreatedFor(item);
      runtimes = runtimes.map(rt => rt.name === name ? { ...rt, alive: false } : rt);
      history = history.map(row => row.liveSessionName === name ? { ...row, liveSessionName: undefined } : row);
      publishList();
      if (selected?.key === item.key && selected) {
        chat.syncRuntime(selected);
      }
      return true;
    }

    const socket = client!;
    const epoch = generation;

    removeNewlyCreatedFor(item);
    runtimes = runtimes.filter(rt => rt.name !== name);
    history = history.map(row => row.liveSessionName === name ? { ...row, liveSessionName: undefined } : row);
    publishList();
    try {
      const reply = await socket.request(
        { type: "session_kill", v: version(), id: socket.makeId(), name },
        20_000,
        { accept: msg => msg.type === "session_list_response" },
      );
      if (!currentChannel(socket, epoch)) return false;
      unread.markRead(endpoint, item);
      activity.retireRuntime(name);
      receivedStatus.delete(name);
      dropPendingForSession(name, item.sessionId);
      if (reply.type === "session_list_response") {
        runtimes = reply.sessions;
        publishList(true);
      }
      scheduleList(socket, epoch, 250);
      return true;
    } catch (error) {
      if (currentChannel(socket, epoch)) {
        reportError(error, "session-kill");
        scheduleList(socket, epoch, 0);
      }
      return false;
    }
  }

  async function deleteConversation(item: SessionListItem): Promise<{ ok: boolean; error?: string }> {
    if (item.agent !== "claude" && item.agent !== "codex") {
      return { ok: false, error: t("このエージェントの会話削除は未対応です。", "Deleting conversations is not supported for this agent.") };
    }
    const finalizeLocalDelete = () => {
      chat.clearCache(item.key);
      if (item.sessionName) {
        activity.retireRuntime(item.sessionName);
        receivedStatus.delete(item.sessionName);
        runtimes = runtimes.filter(rt => rt.name !== item.sessionName);
      }
      dropPendingForSession(item.sessionName, item.sessionId);
      history = history.filter(row => !(row.sessionId === item.sessionId && (row.agent ?? "claude") === item.agent));
      removeNewlyCreatedFor(item);
      if (searchResults.length > 0) {
        searchResults = searchResults.filter(row => !(row.sessionId === item.sessionId && (row.agent ?? "claude") === item.agent));
        projectSearchResults();
      }
      if (selected?.key === item.key) closeDetail();
      publishList();
    };

    if (demoMode) {
      finalizeLocalDelete();
      return { ok: true };
    }
    if (!online || !client) {
      return { ok: false, error: t("ホストに接続していません。", "Not connected to host.") };
    }
    const socket = client;
    const epoch = generation;
    try {
      let archiveDeleteToken: string | undefined;
      if (item.agent === "codex") {
        try {
          const prep = await socket.request(
            { type: "conversation_delete_prepare", v: version(), id: socket.makeId(), sessionId: item.sessionId, agent: "codex" },
            15_000,
            { accept: msg => msg.type === "conversation_delete_prepare_result" },
          );
          if (!currentChannel(socket, epoch)) return { ok: false, error: t("接続が切れました。", "Connection lost.") };
          if (prep.type === "conversation_delete_prepare_result") {
            if (!prep.ok) {
              const message = prep.error || t("削除の準備に失敗しました。", "Failed to prepare deletion.");
              reportError(message, "conversation-delete");
              return { ok: false, error: message };
            }
            archiveDeleteToken = prep.archiveDeleteToken ?? undefined;
          }
        } catch (prepError) {
          if (!currentChannel(socket, epoch)) return { ok: false, error: t("接続が切れました。", "Connection lost.") };
          // 旧ホスト等で prepare 未対応の場合のみ本削除へフォールバックする
          const unsupported = prepError instanceof WireRequestError
            && (prepError.code === "unknown_message" || prepError.code === "unsupported" || prepError.code === "unknown_type");
          if (!unsupported) throw prepError;
        }
      }
      const reply = await socket.request(
        {
          type: "conversation_delete",
          v: version(),
          id: socket.makeId(),
          sessionId: item.sessionId,
          agent: item.agent,
          ...(archiveDeleteToken ? { archiveDeleteToken } : {}),
        },
        30_000,
        { accept: msg => msg.type === "conversation_delete_result" },
      );
      if (!currentChannel(socket, epoch)) return { ok: false, error: t("接続が切れました。", "Connection lost.") };
      if (reply.type !== "conversation_delete_result" || !reply.ok) {
        const message = (reply.type === "conversation_delete_result" && reply.error)
          || t("会話を削除できませんでした。", "Could not delete conversation.");
        reportError(message, "conversation-delete");
        return { ok: false, error: message };
      }
      finalizeLocalDelete();
      scheduleList(socket, epoch, 250);
      return { ok: true };
    } catch (error) {
      const message = errorText(error);
      if (currentChannel(socket, epoch)) reportError(error, "conversation-delete");
      return { ok: false, error: message };
    }
  }

  async function renameSession(item: SessionListItem, nextTitle: string): Promise<boolean> {
    const trimmed = nextTitle.trim();
    if (!trimmed) return false;
    const applyLocalRename = () => {
      history = history.map(row => row.sessionId === item.sessionId && (row.agent ?? "claude") === item.agent
        ? { ...row, title: trimmed } : row);
      if (item.sessionName) {
        runtimes = runtimes.map(rt => rt.name === item.sessionName ? { ...rt, displayTitle: trimmed } : rt);
      }
      const created = newlyCreated.get(item.key);
      if (created) newlyCreated.set(item.key, { ...created, row: { ...created.row, title: trimmed } });
      stopTitleWatcher(item.key);
      if (searchResults.length > 0) {
        searchResults = searchResults.map(row => row.sessionId === item.sessionId && (row.agent ?? "claude") === item.agent
          ? { ...row, title: trimmed } : row);
        projectSearchResults();
      }
      publishList();
    };
    if (demoMode) {
      applyLocalRename();
      return true;
    }
    if (!online || !client) return false;
    const socket = client;
    const epoch = generation;
    try {
      if (item.agent === "codex") {
        const reply = await socket.request(
          { type: "codex_thread_title_set", v: version(), id: socket.makeId(), threadId: item.sessionId, title: trimmed },
          15_000,
          { accept: msg => msg.type === "codex_thread_title_set_result" },
        );
        if (!currentChannel(socket, epoch)) return false;
        if (reply.type !== "codex_thread_title_set_result" || !reply.ok) {
          reportError((reply.type === "codex_thread_title_set_result" && reply.error) || t("タイトルを変更できませんでした。", "Could not rename session."), "session-rename");
          return false;
        }
      } else if (item.agent === "claude" && item.sessionName) {
        const reply = await socket.request(
          { type: "session_title_set", v: version(), id: socket.makeId(), session: item.sessionName, title: trimmed },
          15_000,
          { accept: msg => msg.type === "session_title_set_result" },
        );
        if (!currentChannel(socket, epoch)) return false;
        if (reply.type !== "session_title_set_result" || !reply.ok) {
          reportError((reply.type === "session_title_set_result" && reply.error) || t("タイトルを変更できませんでした。", "Could not rename session."), "session-rename");
          return false;
        }
      } else {
        reportError(t("停止中の Claude 会話のタイトル変更は未対応です。", "Renaming stopped Claude conversations is not supported."), "session-rename");
        return false;
      }
      applyLocalRename();
      scheduleList(socket, epoch, 300);
      return true;
    } catch (error) {
      if (currentChannel(socket, epoch)) reportError(error, "session-rename");
      return false;
    }
  }

  function registerNewSession(item: SessionListItem): void {
    if (selected?.key === item.key) {
      const previousName = selected.sessionName;
      history = history.map(row => row.sessionId === item.sessionId && (row.agent ?? "claude") === item.agent
        ? { ...row, executionRoute: item.executionRoute, liveSessionName: item.sessionName, cwd: item.cwd }
        : row);
      if (previousName && (previousName !== item.sessionName || selected.api !== item.api)) {
        runtimes = runtimes.filter(row => row.name !== previousName);
      }
      selected = item;
    }
    newlyCreated.set(item.key, { row: item, epoch: generation });
    publishList();
    if (!demoMode && (isPlaceholderTitle(item.title) || item.sessionId === item.sessionName)) {
      watchMaterializedTitle(item);
    }
  }

  return {
    status, recovery, demo, wsUrl, defaultWsUrl, connectionError, operationError,
    clearOperationError: () => setOperationError(undefined),
    hello, items, filteredItems,
    tailSlots: () => deriveKyubiTailSlots(items()),
    pending, filters, filterTabs, activeFilterTabId, modifiedFilterTabId, detail, detailToken, usage,
    usageLoading: () => usageLoadingScopes().size > 0, usageLoadingScopes, usageError,
    cliUpdates, cliUpdatePending, notices: noticeRows, noticeRows, bodySearch,
    unreadBell: () => { noticeRevision(); return noticeHistory.hasUnread(); },
    noticePreference: (kind: NoticeKind | NoticeCategory) => { noticeRevision(); return noticeHistory.preference(kind); },
    openedNoticeIds: () => { noticeRevision(); return noticeHistory.unreadAtOpen(); },
    setNoticePreference(kind: NoticeKind | NoticeCategory, display: NoticeDisplay) {
      noticeHistory.setPreference(kind, display);
      touchNotices();
    },
    openNotices() {
      showingNotices = true;
      noticeHistory.open();
      touchNotices();
    },
    closeNotices() {
      showingNotices = false;
      noticeHistory.close();
      touchNotices();
    },
    start, dispose, setDemo, connect, disconnect, resetUrl, setFilters, setQuery,
    observeWebBuild: (serverVersion?: string, serverBuildId?: string) => versionReloader.observe(serverVersion, serverBuildId),
    applyFilterTab, saveFilterTab, updateFilterTab, renameFilterTab, removeFilterTab,
    searchBody, openDetail, closeDetail, togglePin, markRead, clearSessionCache, killSession, deleteConversation, renameSession,
    refreshUsage, requestUpdate, webUpdate, applyWebUpdate, setWebAutoUpdate, auth, chat, newSessionSocket, registerNewSession,
  };
}

export type AppStore = ReturnType<typeof createAppStore>;
