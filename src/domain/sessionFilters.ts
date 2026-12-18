import type { ControlMessage } from "../protocol/messages";
import { apiAgentError, apiAgentProgressDisplay } from "./apiAgent";
import { paneSnippet, stripTerminalControls } from "./panePreview";

export type TriFilterState = "off" | "only" | "exclude";
export type SessionFilterKey = "live" | "turn" | "unread" | "worktree" | "claude" | "codex" | "agy" | "api";
export type SessionFilterState = Record<SessionFilterKey, TriFilterState> & { cwdScope: string | null; query: string };
export type SessionRecovery = "reconnecting" | "stale" | "syncing";

export const defaultSessionFilters: SessionFilterState = {
  live: "off", turn: "off", unread: "off", worktree: "off",
  claude: "off", codex: "off", agy: "off", api: "off", cwdScope: null, query: "",
};

export function cycleTriFilter(state: TriFilterState): TriFilterState {
  return state === "off" ? "only" : state === "only" ? "exclude" : "off";
}

export interface SessionListItem {
  key: string;
  sessionId: string;
  sessionName?: string;
  agent: "claude" | "codex" | "agy";
  cwd: string;
  title: string;
  updatedAt?: number;
  lastMessage?: string;
  executionRoute?: "api";
  taskId?: string;
  live: boolean;
  peerLive: boolean;
  peerBridged: boolean;
  busy: boolean;
  recovery?: SessionRecovery;
  turn: boolean;
  pendingKind?: PendingKind;
  worktree: boolean;
  api: boolean;
  unread: boolean;
  pinned: boolean;
  running: number;
  snippet?: string;
  error?: string;
}

type LiveSession = Extract<ControlMessage, { type: "session_list_response" }>["sessions"][number];
type HistorySession = Extract<ControlMessage, { type: "claude_session_list_response" }>["claudeSessions"][number];
type SearchResult = {
  sessionId: string; cwd: string; title: string; snippet: string;
  agent?: string; updatedAt?: number; executionRoute?: "api" | "terminal";
};
type PanePreview = Extract<ControlMessage, { type: "pane_preview" }>;
type ApiActivity = Pick<Extract<ControlMessage, { type: "api_agent_status" }>, "state" | "progress" | "error">;
type PendingKind = "approval" | "question";
type ItemKey = Pick<SessionListItem, "agent" | "sessionId">;

export function sessionKey(agent: SessionListItem["agent"], sessionId: string): string {
  return agent + ":" + sessionId;
}

export class SessionActivity {
  private readonly pending = {
    approval: new Map<string, string>(),
    question: new Map<string, string>(),
  };
  private readonly processing = new Map<string, boolean>();
  private readonly processingStartedAt = new Map<string, number>();
  private readonly previews = new Map<string, { frame: PanePreview; snippet?: string }>();
  private readonly apiStatuses = new Map<string, ApiActivity>();
  private readonly counts = new Map<string, number>();
  private readonly errors = new Map<string, string>();

  apply(message: ControlMessage): void {
    switch (message.type) {
      case "remote_pending":
        this.pending[message.kind].set(message.session, message.id);
        break;
      case "remote_pending_cleared":
        if (this.pending[message.kind].get(message.session) === message.id) {
          this.pending[message.kind].delete(message.session);
        }
        break;
      case "remote_pending_snapshot":
        this.replacePending(message.kind, message.items);
        break;
      case "question_dismiss":
        for (const [session, id] of this.pending.question) {
          if (id === message.id) this.pending.question.delete(session);
        }
        break;
      case "session_processing_state": {
        const wasProcessing = this.processing.get(message.session);
        this.processing.set(message.session, message.active);
        if (message.active) {
          this.errors.delete(message.session);
          if (message.startedAtMs !== undefined) {
            this.processingStartedAt.set(message.session, Math.min(message.startedAtMs, Date.now()));
          } else if (wasProcessing === false && !this.processingStartedAt.has(message.session)) {
            this.processingStartedAt.set(message.session, Date.now());
          }
        } else {
          this.processingStartedAt.delete(message.session);
          if (this.previews.get(message.session)?.frame.active) this.previews.delete(message.session);
        }
        break;
      }
      case "pane_preview": {
        const existing = this.previews.get(message.session);
        if (message.active && this.processing.get(message.session) === false) break;
        if (!existing || message.seq > existing.frame.seq) {
          const short = message.active && !message.text.includes("\n") ? stripTerminalControls(message.text).trim().slice(0, 160) : "";
          this.previews.set(message.session, { frame: message, snippet: paneSnippet(message) ?? (short || undefined) });
        }
        break;
      }
      case "api_agent_status":
        this.apiStatuses.set(message.session, { state: message.state, progress: message.progress, error: message.error });
        break;
      case "session_agent_counts":
        if (message.replace) this.counts.clear();
        for (const item of message.items) this.counts.set(item.session, item.running);
        break;
    }
  }

  private replacePending(kind: PendingKind, items: readonly { session: string; id: string }[]): void {
    this.pending[kind] = new Map(items.map(item => [item.session, item.id]));
  }

  setError(session: string, error?: string): void {
    if (error) this.errors.set(session, error);
    else this.errors.delete(session);
  }

  hasProcessingState(session: string): boolean {
    return this.processing.has(session) || this.previews.has(session) || this.apiStatuses.has(session);
  }

  previewFor(session?: string): PanePreview | undefined { return session ? this.previews.get(session)?.frame : undefined; }

  processingStartedAtFor(session?: string): number | undefined {
    return session ? this.processingStartedAt.get(session) : undefined;
  }

  markProcessingStarted(session: string, atMs = Date.now()): void {
    if (!this.processingStartedAt.has(session)) this.processingStartedAt.set(session, atMs);
  }

  status(session?: string): Pick<SessionListItem, "busy" | "turn" | "pendingKind" | "running" | "snippet" | "error"> {
    const preview = session ? this.previews.get(session) : undefined;
    const api = session ? this.apiStatuses.get(session) : undefined;
    const phase = api?.state === "running" ? api.progress?.phase : undefined;
    const pendingKind = session && this.pending.approval.has(session) ? "approval"
      : session && this.pending.question.has(session) ? "question"
        : phase === "approval" || phase === "question" ? phase : undefined;
    const progress = api && api.state !== "idle" ? apiAgentProgressDisplay(api, pendingKind) : undefined;
    return {
      busy: api ? api.state !== "idle" : session ? this.processing.get(session) ?? preview?.frame.active ?? false : false,
      turn: !!pendingKind,
      pendingKind,
      running: session ? this.counts.get(session) ?? 0 : 0,
      snippet: progress ? [progress.label, progress.toolName].filter(Boolean).join(" · ")
        : preview?.snippet,
      error: apiAgentError(api?.error) ?? (session ? this.errors.get(session) : undefined),
    };
  }

  retireRuntime(session: string): void {
    this.processing.delete(session);
    this.processingStartedAt.delete(session);
    this.previews.delete(session);
    this.apiStatuses.delete(session);
    this.counts.delete(session);
    this.errors.delete(session);
    this.pending.approval.delete(session);
    this.pending.question.delete(session);
  }

  clear(): void {
    this.pending.approval.clear();
    this.pending.question.clear();
    this.processing.clear();
    this.processingStartedAt.clear();
    this.previews.clear();
    this.apiStatuses.clear();
    this.counts.clear();
    this.errors.clear();
  }
}

interface NormalizeOptions {
  liveSessionsResolved?: boolean;
  endpoint?: string;
  unread?: UnreadTracker;
  pins?: PinTracker;
}

function makeItem(info: HistorySession, sessionName?: string, activity?: SessionActivity): SessionListItem {
  const agent = info.agent ?? "claude";
  return {
    key: sessionKey(agent, info.sessionId),
    agent,
    sessionId: info.sessionId,
    sessionName,
    cwd: info.cwd,
    title: info.title,
    updatedAt: info.updatedAt,
    lastMessage: info.lastMessage,
    executionRoute: info.executionRoute,
    taskId: info.taskId,
    live: !!(sessionName || info.peerSessionName),
    peerLive: !sessionName && !!info.peerSessionName,
    peerBridged: !sessionName && !!info.peerBridged,
    worktree: isWorktreePath(info.cwd),
    api: info.executionRoute === "api",
    unread: false,
    pinned: false,
    busy: false,
    turn: false,
    running: 0,
    ...activity?.status(sessionName),
  };
}

export function normalizeSessionList(
  history: readonly HistorySession[],
  runtimes: readonly LiveSession[],
  activity?: SessionActivity,
  options: NormalizeOptions = {},
): SessionListItem[] {
  const byKey = new Map<string, LiveSession>();
  const byName = new Map<string, LiveSession>();
  for (const runtime of runtimes) {
    if (!runtime.alive) continue;
    const agent = runtime.agent ?? "claude";
    const id = runtime.providerSessionId ?? runtime.claudeSessionId;
    if (id) {
      const key = sessionKey(agent, id);
      const previous = byKey.get(key);
      if (!previous || (runtime.updatedAt ?? 0) > (previous.updatedAt ?? 0)) byKey.set(key, runtime);
    }
    byName.set(runtime.name, runtime);
  }
  const items = new Map<string, SessionListItem>();
  for (const info of history) {
    const key = sessionKey(info.agent ?? "claude", info.sessionId);
    const runtime = info.liveSessionName
      ? byName.get(info.liveSessionName)
      : options.liveSessionsResolved ? undefined : byKey.get(key);
    const sessionName = info.liveSessionName ?? runtime?.name;
    items.set(key, makeItem(runtime ? {
      ...info,
      cwd: runtime.cwd || info.cwd,
      executionRoute: runtime.executionRoute,
      taskId: runtime.taskId ?? info.taskId,
    } : info, sessionName, activity));
  }
  for (const runtime of byName.values()) {
    const agent = runtime.agent ?? "claude";
    const id = runtime.providerSessionId ?? runtime.claudeSessionId;
    if (id && items.has(sessionKey(agent, id))) continue;
    // 永続 ID が届く前でも稼働中の端末は開ける。
    const sessionId = id ?? runtime.name;
    const item = makeItem({
      agent, sessionId, cwd: runtime.cwd,
      title: runtime.displayTitle || runtime.name,
      executionRoute: runtime.executionRoute,
      taskId: runtime.taskId,
    }, runtime.name, activity);
    items.set(item.key, item);
  }
  const endpoint = options.endpoint ?? "";
  return sortSessions(Array.from(items.values(), item => ({
    ...item,
    pinned: options.pins?.isPinned(endpoint, item) ?? false,
    unread: options.unread?.isUnread(endpoint, item) ?? false,
  })));
}

export function normalizeSearchResult(result: SearchResult, knownItems: readonly SessionListItem[]): SessionListItem {
  const agent = result.agent === "codex" || result.agent === "agy" ? result.agent : "claude";
  const key = sessionKey(agent, result.sessionId);
  const known = knownItems.find(item => item.key === key);
  const executionRoute = (known?.live && !known.peerLive) || result.executionRoute === undefined
    ? known?.executionRoute
    : result.executionRoute === "api" ? "api" : undefined;
  const item = known ?? makeItem({ ...result, agent, executionRoute });
  return {
    ...item, executionRoute, api: executionRoute === "api",
    snippet: result.snippet,
  };
}

function matchesState(state: TriFilterState, value: boolean): boolean {
  return state === "off" || (state === "only" ? value : !value);
}

export function isWorktreePath(cwd: string): boolean {
  return cwd.includes("/.claude/worktrees/");
}

function matchesScope(cwd: string, scope: string | null): boolean {
  if (!scope) return true;
  const trim = (path: string) => path === "/" ? path : path.replace(/\/+$/, "");
  const root = cwd.split("/.claude/worktrees/", 1)[0];
  return trim(cwd) === trim(scope) || (isWorktreePath(cwd) && trim(root || "/") === trim(scope));
}

export function matchesSessionFilter(
  item: SessionListItem,
  filters: SessionFilterState,
  unreadSet?: ReadonlySet<string>,
  openKey?: string,
): boolean {
  const provider = filters[item.agent];
  const providerOnly = filters.claude === "only" || filters.codex === "only" || filters.agy === "only";
  const query = filters.query.trim().toLowerCase();
  return (providerOnly ? provider === "only" : provider !== "exclude")
    && matchesState(filters.api, item.api)
    && matchesState(filters.live, item.live)
    && matchesState(filters.turn, item.turn)
    && ((filters.unread === "only" && item.key === openKey)
      || matchesState(filters.unread, !item.busy && (unreadSet?.has(item.key) ?? item.unread)))
    && matchesState(filters.worktree, item.worktree)
    && matchesScope(item.cwd, filters.cwdScope)
    && (!query || item.title.toLowerCase().includes(query));
}

export function sortSessions(items: readonly SessionListItem[]): SessionListItem[] {
  return [...items].sort((a, b) =>
    Number(b.pinned) - Number(a.pinned) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

export function filterSessions(
  items: readonly SessionListItem[], filters: SessionFilterState, unreadSet?: ReadonlySet<string>, openKey?: string,
): SessionListItem[] {
  return sortSessions(items.filter(item => matchesSessionFilter(item, filters, unreadSet, openKey)));
}

export type BrowserStorage = Pick<Storage, "getItem" | "setItem">;

export function readStored<T>(storage: BrowserStorage | undefined, key: string, fallback: T): T {
  try {
    const value = storage?.getItem(key);
    if (value) return JSON.parse(value) as T;
  } catch { /* 保存を読めない環境でも一覧は使える。 */ }
  return fallback;
}

export function writeStored(storage: BrowserStorage | undefined, key: string, value: unknown): void {
  try {
    storage?.setItem(key, JSON.stringify(value));
  } catch { /* 保存できなくても、このタブの状態は維持する。 */ }
}

function storageForBrowser(): BrowserStorage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

const unreadStorageKey = "conversationUnreadState.v1";
const pinStorageKey = "conversationPins.v1";
const unreadLimit = 4000;
type UnreadData = { seen: Record<string, number>; baselines: Record<string, number> };
type ClosedConversation = { endpoint: string; key: string; token: number };

function ownerKey(endpoint: string, key: string): string {
  return JSON.stringify([endpoint, key]);
}

export class UnreadTracker {
  private readonly data: UnreadData;
  private open?: { endpoint: string; key: string };
  private readonly closing = new Map<string, number>();
  private token = 0;

  constructor(private readonly storage: BrowserStorage | undefined = storageForBrowser()) {
    const data = readStored<Partial<UnreadData> | null>(storage, unreadStorageKey, null);
    this.data = { seen: { ...data?.seen }, baselines: { ...data?.baselines } };
  }

  noteFreshList(endpoint: string, items: readonly SessionListItem[], openKey?: string): void {
    if (!Object.hasOwn(this.data.baselines, endpoint)) {
      const latest = items.reduce((time, item) => Math.max(time, item.updatedAt ?? 0), 0);
      this.data.baselines = { ...this.data.baselines, [endpoint]: latest };
      this.save();
    }
    const key = openKey ?? (this.open?.endpoint === endpoint ? this.open.key : undefined);
    const openItem = key && items.find(item => item.key === key);
    if (openItem) this.markRead(endpoint, openItem);
  }

  setOpenConversation(endpoint: string, key: string | undefined, items: readonly SessionListItem[]): ClosedConversation | undefined {
    if (this.open?.key === key && this.open?.endpoint === endpoint) return;
    let closed: ClosedConversation | undefined;
    if (this.open?.endpoint === endpoint) {
      closed = { ...this.open, token: ++this.token };
      this.closing.set(ownerKey(endpoint, closed.key), closed.token);
    }
    this.open = key ? { endpoint, key } : undefined;
    if (key) {
      this.closing.delete(ownerKey(endpoint, key));
      const item = items.find(row => row.key === key);
      if (item) this.markRead(endpoint, item);
    }
    return closed;
  }

  confirmClosed(closed: ClosedConversation, items?: readonly SessionListItem[]): void {
    const key = ownerKey(closed.endpoint, closed.key);
    if (this.closing.get(key) !== closed.token) return;
    this.closing.delete(key);
    const item = items?.find(row => row.key === closed.key);
    if (item) this.markRead(closed.endpoint, item);
  }

  clearOpen(): void {
    this.open = undefined;
    this.closing.clear();
  }

  markRead(endpoint: string, item: SessionListItem): void {
    const key = ownerKey(endpoint, item.key);
    if (item.updatedAt === undefined || item.updatedAt <= (this.data.seen[key] ?? -Infinity)) return;
    this.data.seen[key] = item.updatedAt;
    this.save();
  }

  isUnread(endpoint: string, item: SessionListItem, openKey?: string): boolean {
    const key = ownerKey(endpoint, item.key);
    if (item.updatedAt === undefined || item.busy || item.key === openKey || this.closing.has(key)
      || (this.open?.endpoint === endpoint && this.open.key === item.key)) return false;
    const seen = this.data.seen[key]
      ?? (Object.hasOwn(this.data.baselines, endpoint) ? this.data.baselines[endpoint] : undefined);
    return typeof seen === "number" && item.updatedAt > seen;
  }

  private save(): void {
    const entries = Object.entries(this.data.seen);
    if (entries.length > unreadLimit) {
      this.data.seen = Object.fromEntries(entries.sort((a, b) => b[1] - a[1]).slice(0, unreadLimit));
    }
    writeStored(this.storage, unreadStorageKey, this.data);
  }
}

export class PinTracker {
  private readonly pins: Map<string, Set<string>>;

  constructor(private readonly storage: BrowserStorage | undefined = storageForBrowser()) {
    const data = readStored<Record<string, string[]> | null>(storage, pinStorageKey, null);
    this.pins = new Map(Object.entries(data ?? {}).flatMap(([endpoint, pins]) =>
      Array.isArray(pins) ? [[endpoint, new Set(pins.filter(pin => typeof pin === "string"))]] : []));
  }

  isPinned(endpoint: string, item: ItemKey): boolean {
    return this.pins.get(endpoint)?.has(sessionKey(item.agent, item.sessionId)) ?? false;
  }

  toggle(endpoint: string, item: ItemKey): boolean {
    const key = sessionKey(item.agent, item.sessionId);
    const pins = this.pins.get(endpoint) ?? new Set<string>();
    const pinned = !pins.delete(key);
    if (pinned) pins.add(key);
    this.pins.set(endpoint, pins);
    this.save();
    return pinned;
  }

  remove(endpoint: string, item: ItemKey): void {
    if (this.pins.get(endpoint)?.delete(sessionKey(item.agent, item.sessionId))) this.save();
  }

  removeEndpoint(endpoint: string): void {
    if (this.pins.delete(endpoint)) this.save();
  }

  private save(): void {
    writeStored(this.storage, pinStorageKey, Object.fromEntries(
      Array.from(this.pins, ([endpoint, pins]) => [endpoint, [...pins]])));
  }
}

export interface KyubiTailSlot {
  number: number;
  state: "err" | "you" | "run" | "idle";
  snippet: string;
  item: SessionListItem;
}

export function deriveKyubiTailSlots(items: readonly SessionListItem[], maxTails = 9): KyubiTailSlot[] {
  const priority = { err: 0, you: 1, run: 2, idle: 3 };
  const slots = items.filter(item => item.live).map((item): Omit<KyubiTailSlot, "number"> => ({
    state: item.error ? "err" : item.turn ? "you" : item.busy ? "run" : "idle",
    snippet: (item.error || item.snippet || item.lastMessage || item.title).replace(/\s+/g, " ").trim(),
    item,
  }));
  return slots.sort((a, b) => priority[a.state] - priority[b.state])
    .slice(0, Math.max(0, Math.min(9, maxTails)))
    .map((slot, index) => ({ ...slot, number: index + 1 }));
}
