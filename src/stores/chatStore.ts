import { createSignal } from "solid-js";
import { t } from "../i18n/locale";
import { uploadChatFile, type ChatInlineImage, type ChatUploadResult } from "../domain/chatAttachments";
import {
  INITIAL_HISTORY_PAGE_SIZE,
  OLDER_HISTORY_PAGE_SIZE,
  type ChatReadingPosition,
} from "../domain/chatHistoryWindow";
import { ChatTimeline, type ChatRow } from "../domain/chatTimeline";
import { apiAgentError, initialApiAgentConfig, matchesApiAgentStatus } from "../domain/apiAgent";
import type { ApiAgentRouteSwitchResult, ApiAgentRouteSwitchWork } from "../domain/apiAgentHandoff";
import { isHandoffConversationId } from "../protocol/apiAgentHandoff";
import { newSessionName, startNewSession } from "../domain/newSession";
import type { SessionListItem } from "../domain/sessionFilters";
import { validApiAgentConfig, type ApiAgentConfig, type ApiAgentStatus } from "../protocol/apiAgentWire";
import type { ControlMessage, Decision, MessageOf, QuestionAnswer, SessionInfo } from "../protocol/messages";
import { WireRequestError, type WsClient } from "../protocol/wsClient";
import { createDemoWorkflow } from "../protocol/demoData";
import { createReviewStore, visibleChatText, type ReviewOptions } from "./reviewStore";
import { chatLogPersistSignature, getSharedPwaDataCache, type PwaDataCache } from "./pwaDataCache";
import { createSessionSettingsStore } from "./sessionSettingsStore";
import { createWorkflowProgressStore } from "./workflowProgressStore";

type Approval = MessageOf<"approval_request">;
type Prompt = MessageOf<"question_prompt">;
type ChatLink = "offline" | "connecting" | "ready" | "stopped" | "failed";
type Anchor = Pick<MessageOf<"history_page_request">, "beforeStreamId" | "beforeToolId">;

export interface ChatLiveActivity {
  active: boolean;
  phase: "thinking" | "tool" | "responding";
  startedAt?: number;
  lastEventAt?: number;
  lastToolLabel?: string;
  toolCount: number;
}

const idleLiveActivity: ChatLiveActivity = { active: false, phase: "thinking", toolCount: 0 };
type Conversation = {
  item: SessionListItem;
  timeline: ChatTimeline;
  session?: string;
  resumeName?: string;
  anchor?: Anchor;
  unresolvableAnchors: Set<string>;
  hasMoreHost: boolean;
  checkpoint?: number;
  expectedId?: string;
  attached: boolean;
  demoPage: number;
  endpoint?: string;
  hydratePromise?: Promise<void>;
  lastPersistedSignature?: string;
};

export interface ChatStoreOptions extends ReviewOptions {
  dataCache?: PwaDataCache;
  livePreviewFor?: (session: string) => MessageOf<"pane_preview"> | undefined;
  processingStartedAtFor?: (session: string) => number | undefined;
  markProcessingStarted?: (session: string, atMs?: number) => void;
}

const replayOverlapMs = 5_000;
const maxUnresolvableAnchors = 16;
const maxCachedConversations = 20;
const replaySafetyTimeoutMs = 15_000;
const persistDebounceMs = 500;

function anchorKey(anchor: Anchor): string {
  return anchor.beforeStreamId !== undefined ? `s:${anchor.beforeStreamId}` : `t:${anchor.beforeToolId ?? ""}`;
}

export function createChatStore(socket: () => WsClient | undefined, version: () => number,
  isDemo: () => boolean, register: (item: SessionListItem) => void,
  demoClearPending: (item: SessionListItem, id: string, kind: "approval" | "question") => void,
  reviewOptions: ChatStoreOptions = {}, onDemoApiStatus?: (status: ApiAgentStatus) => void,
  onLocalSend?: (item: SessionListItem) => void) {
  const dataCache = reviewOptions.dataCache ?? getSharedPwaDataCache();
  const cacheEndpoint = () => reviewOptions.endpoint?.() ?? "";
  const persistTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let current: Conversation | undefined;
  let heldEvents: ControlMessage[] | undefined;
  let attaching = false;
  let generation = 0;
  let resolvingReview: Conversation | undefined;
  const inFlightSends = new Map<string, symbol>();
  let inFlightApiAction: { conversation: Conversation } | undefined;
  let previewSequence = -1;
  let cliProcessing: boolean | undefined;
  let latestApiStatus: ApiAgentStatus | undefined;
  let pendingApiConfig: { config: ApiAgentConfig; confirm: (ok: boolean) => void } | undefined;
  let restoredToken = 0;
  const clearedPendingIds = new Set<string>();
  let routeSwitch: { conversation: Conversation; lostRuntime: boolean } | undefined;
  const demoConversations = new Map<string, Conversation>();
  const demoApiStatuses = new Map<string, ApiAgentStatus>();
  const cachedConversations = new Map<string, Conversation>();
  const scrollPositions = new Map<string, ChatReadingPosition>();
  let replayingInitialHistory = false;
  let replaySafetyTimer: ReturnType<typeof setTimeout> | undefined;
  type CodexTurnSnapshot = ReturnType<typeof settings.codexTurn>;
  type QueuedInitialMessage = { text: string; clientId: string; uncertain?: boolean; error?: string; codexTurn?: CodexTurnSnapshot; wireText?: string };
  const pendingInitialMessages = new Map<string, QueuedInitialMessage>();
  let pendingRetryMeta: { conversationKey: string; text: string; clientId: string; explicitRetry: boolean; codexTurn?: CodexTurnSnapshot; wireText?: string } | undefined;
  let linkValue: ChatLink = "offline";
  let apiStatusFreshValue = false;
  const [rows, setRows] = createSignal<ChatRow[]>([]);
  const [link, setLinkSignal] = createSignal<ChatLink>("offline");
  const setLink = (next: ChatLink) => { linkValue = next; setLinkSignal(next); };
  const [hasMore, setHasMore] = createSignal(false);
  const [loadingMore, setLoadingMore] = createSignal(false);
  const [historyLoading, setHistoryLoading] = createSignal(false);
  const [localSendSeq, setLocalSendSeq] = createSignal(0);
  const [sending, setSending] = createSignal(false);
  const [answering, setAnswering] = createSignal<string>();
  const [deciding, setDeciding] = createSignal<string>();
  const [approvals, setApprovals] = createSignal<Approval[]>([]);
  const [question, setQuestion] = createSignal<Prompt>();
  const [preview, setPreview] = createSignal<MessageOf<"pane_preview">>();
  const [previewFresh, setPreviewFresh] = createSignal(false);
  const [liveActivity, setLiveActivity] = createSignal<ChatLiveActivity>(idleLiveActivity);
  const turnToolIds = new Set<string>();
  const liveActivities = new Map<string, { activity: ChatLiveActivity; toolIds: Set<string> }>();

  function updateLiveActivity(
    session: string | undefined,
    updater: (prev: ChatLiveActivity) => ChatLiveActivity,
  ): void {
    setLiveActivity(prev => {
      const next = updater(prev);
      if (session) {
        if (next.active) {
          liveActivities.set(session, { activity: next, toolIds: new Set(turnToolIds) });
        } else {
          liveActivities.delete(session);
        }
      }
      return next;
    });
  }
  const [apiStatus, setApiStatus] = createSignal<ApiAgentStatus>();
  const [apiStatusFresh, setApiStatusFreshSignal] = createSignal(false);
  const setApiStatusFresh = (next: boolean) => { apiStatusFreshValue = next; setApiStatusFreshSignal(next); };
  const [apiPreparation, setApiPreparation] = createSignal<string>();
  const [apiConfiguring, setApiConfiguring] = createSignal(false);
  const [apiAction, setApiAction] = createSignal<"interrupt" | "sendNow">();
  const [apiRestore, setApiRestore] = createSignal<{ token: number; texts: string[] }>();
  const [switchingRoute, setSwitchingRoute] = createSignal(false);
  const [error, setError] = createSignal<string>();
  const [outcome, setOutcome] = createSignal<string>();
  const settings = createSessionSettingsStore(socket, version, () => linkValue === "ready", send, reviewOptions);
  const workflow = createWorkflowProgressStore({
    socket,
    version,
    isDemo,
    sessionAgent: () => current?.item.agent,
    sessionName: () => current?.session,
    sendToConversation: (text) => send(text),
  });
  const review = createReviewStore(socket, version, isDemo, () => linkValue === "ready", send, (_text, deck) => {
    if (!current || !deck.result) return;
    current.timeline.recordReview({
      deckId: deck.deckId, cards: deck.cards.map(({ id, title }) => ({ id, title })), result: deck.result,
    });
    publish(current);
  }, reviewOptions);

  let publishRaf: number | undefined;
  let pendingPublishConversation: Conversation | undefined;
  let batchingTimeline = false;
  let batchDirty = false;

  function cancelPersist(key: string): void {
    const timer = persistTimers.get(key);
    if (timer !== undefined) {
      clearTimeout(timer);
      persistTimers.delete(key);
    }
  }

  function persistNow(conversation: Conversation): void {
    const key = conversation.item.key;
    cancelPersist(key);
    if (isDemo() || !dataCache.enabled) return;
    const ep = conversation.endpoint ?? cacheEndpoint();
    if (!ep || ep === "demo") return;
    if (!conversation.attached && conversation.checkpoint === undefined) return;
    const list = conversation.timeline.list();
    const signature = chatLogPersistSignature(list, conversation.checkpoint, conversation.hasMoreHost);
    if (!signature || signature === conversation.lastPersistedSignature) return;
    conversation.lastPersistedSignature = signature;
    void dataCache.saveChatLog(ep, key, {
      rows: list,
      checkpoint: conversation.checkpoint,
      hasMoreHost: conversation.hasMoreHost,
    });
  }

  function schedulePersist(conversation: Conversation): void {
    if (isDemo() || !dataCache.enabled) return;
    const ep = conversation.endpoint ?? cacheEndpoint();
    if (!ep || ep === "demo") return;
    if (!conversation.attached && conversation.checkpoint === undefined) return;
    const key = conversation.item.key;
    cancelPersist(key);
    persistTimers.set(key, setTimeout(() => {
      persistTimers.delete(key);
      persistNow(conversation);
    }, persistDebounceMs));
  }

  function publishNow(conversation: Conversation, persist = true): void {
    if (publishRaf !== undefined) {
      cancelAnimationFrame(publishRaf);
      publishRaf = undefined;
    }
    pendingPublishConversation = undefined;
    setRows(conversation.timeline.list().map(row => {
      if (row.kind !== "text" || row.role !== "user" || row.peer) return row;
      const text = visibleChatText(row.text);
      return text === row.text ? row : { ...row, text };
    }));
    if (persist) schedulePersist(conversation);
  }

  function publish(conversation: Conversation, defer = false): void {
    if (!defer || typeof requestAnimationFrame !== "function") {
      publishNow(conversation);
      return;
    }
    pendingPublishConversation = conversation;
    if (publishRaf !== undefined) return;
    publishRaf = requestAnimationFrame(() => {
      publishRaf = undefined;
      const target = pendingPublishConversation;
      pendingPublishConversation = undefined;
      if (target && target === current) publishNow(target);
    });
  }

  function clearLiveEvidence(): void {
    previewSequence = -1;
    cliProcessing = undefined;
    turnToolIds.clear();
    setLiveActivity(idleLiveActivity);
    setPreviewFresh(false);
    setApiStatusFresh(false);
    setApiPreparation(undefined);
    setApiAction(undefined);
    inFlightApiAction = undefined;
    pendingApiConfig?.confirm(false);
    pendingApiConfig = undefined;
    setApiConfiguring(false);
    clearedPendingIds.clear();
  }

  function clearReplayGate(): void {
    if (replaySafetyTimer !== undefined) {
      clearTimeout(replaySafetyTimer);
      replaySafetyTimer = undefined;
    }
    replayingInitialHistory = false;
    setHistoryLoading(false);
  }

  function cacheConversation(conversation: Conversation): void {
    if (isDemo() || (!conversation.attached && conversation.checkpoint === undefined)) return;
    cachedConversations.delete(conversation.item.key);
    cachedConversations.set(conversation.item.key, conversation);
    while (cachedConversations.size > maxCachedConversations) {
      const oldest = cachedConversations.keys().next().value;
      if (oldest === undefined) break;
      cachedConversations.delete(oldest);
      scrollPositions.delete(oldest);
    }
  }

  function scrollPosition(key: string): ChatReadingPosition | undefined {
    return scrollPositions.get(key);
  }

  function rememberScrollPosition(key: string, position: ChatReadingPosition | undefined): void {
    if (position) scrollPositions.set(key, position);
    else scrollPositions.delete(key);
  }

  /** 新規会話の仮キー（sessionId === sessionName）が正式な会話 ID へ確定したとき、状態とキャッシュを移す。 */
  function adoptSessionIdentity(oldKey: string, nextItem: SessionListItem): void {
    if (!oldKey || oldKey === nextItem.key) return;
    const cached = cachedConversations.get(oldKey);
    if (cached) {
      cachedConversations.delete(oldKey);
      cached.item = nextItem;
      if (nextItem.sessionId !== nextItem.sessionName) cached.expectedId = nextItem.sessionId;
      cachedConversations.set(nextItem.key, cached);
    }
    const savedScroll = scrollPositions.get(oldKey);
    if (savedScroll) {
      scrollPositions.delete(oldKey);
      scrollPositions.set(nextItem.key, savedScroll);
    }
    const sendToken = inFlightSends.get(oldKey);
    if (sendToken) {
      inFlightSends.delete(oldKey);
      inFlightSends.set(nextItem.key, sendToken);
    }
    const initialMsg = pendingInitialMessages.get(oldKey);
    if (initialMsg) {
      pendingInitialMessages.delete(oldKey);
      pendingInitialMessages.set(nextItem.key, initialMsg);
    }
    if (pendingRetryMeta?.conversationKey === oldKey) {
      pendingRetryMeta = { ...pendingRetryMeta, conversationKey: nextItem.key };
    }
    if (current && (current.item.key === oldKey || (current.session && current.session === nextItem.sessionName && current.item.agent === nextItem.agent))) {
      current.item = nextItem;
      if (nextItem.sessionId !== nextItem.sessionName) current.expectedId = nextItem.sessionId;
      settings.select(nextItem, isDemo());
    }
    cancelPersist(oldKey);
    const ep = cacheEndpoint();
    if (!isDemo() && dataCache.enabled && ep && ep !== "demo") {
      void dataCache.deleteChatLog(ep, oldKey);
      if (current?.item.key === nextItem.key) {
        current.lastPersistedSignature = undefined;
        schedulePersist(current);
      } else if (cached) {
        cached.lastPersistedSignature = undefined;
        schedulePersist(cached);
      }
    }
  }

  function leave(): void {
    if (publishRaf !== undefined) {
      cancelAnimationFrame(publishRaf);
      publishRaf = undefined;
    }
    pendingPublishConversation = undefined;
    const conversation = current;
    const client = socket();
    if (conversation) {
      conversation.timeline.resetPartialStreams();
      persistNow(conversation);
      conversation.attached = false;
      cacheConversation(conversation);
    }
    current = undefined;
    routeSwitch = undefined;
    setSwitchingRoute(false);
    heldEvents = undefined;
    attaching = false;
    clearReplayGate();
    generation++;
    if (conversation?.session && client) idle(client, conversation.session);
    review.reset();
    settings.leave();
    workflow.reset();
    setLink("offline");
    setRows([]);
    setHasMore(false);
    setLoadingMore(false);
    setPreview(undefined);
    clearLiveEvidence();
    latestApiStatus = undefined;
    setApiStatus(undefined);
    setApiRestore(undefined);
    setApprovals([]);
    setQuestion(undefined);
    setSending(false);
    setAnswering(undefined);
    setDeciding(undefined);
    setError(undefined);
    setOutcome(undefined);
  }

  function idle(client: WsClient, name: string): void {
    try { client.send({ type: "session_idle_hint", v: version(), id: client.makeId(), name }); }
    catch { /* 切断時はホストが購読を回収する。 */ }
  }

  function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  function disconnected(persist = true): void {
    review.disconnected();
    settings.disconnected();
    workflow.reset();
    generation++;
    heldEvents = undefined;
    attaching = false;
    clearReplayGate();
    if (current) {
      current.timeline.resetPartialStreams();
      if (persist) persistNow(current);
      current.attached = false;
      if (persist) publish(current);
      else publishNow(current, false);
    }
    setLink("offline");
    setLoadingMore(false);
    clearLiveEvidence();
    setApprovals([]);
    setQuestion(undefined);
    setAnswering(undefined);
    setDeciding(undefined);
  }

  function syncRuntime(item: SessionListItem): void {
    const conversation = current;
    if (!conversation || routeSwitch || conversation.item.key !== item.key
      || (conversation.session === item.sessionName && conversation.item.api === item.api)) return;
    const client = socket();
    if (conversation.session && client) idle(client, conversation.session);
    disconnected();
    if (conversation.item.api !== item.api) {
      latestApiStatus = undefined;
      setApiStatus(undefined);
      setApiRestore(undefined);
      setPreview(undefined);
    }
    conversation.session = item.sessionName;
    conversation.resumeName = undefined;
    conversation.item = item;
    settings.select(item, isDemo());
    void attach();
  }

  async function findRuntime(client: WsClient, name: string, attachId: string | undefined, valid: () => boolean): Promise<SessionInfo | undefined> {
    let cursor: string | undefined;
    const seen = new Set<string>();
    do {
      const reply = await client.request({ type: "session_list_request", v: version(), id: client.makeId(),
        ...(attachId ? { webAttachId: attachId } : {}), limit: 256, ...(cursor ? { cursor } : {}) }, undefined,
      { accept: value => value.type === "session_list_response" });
      if (!valid() || reply.type !== "session_list_response") return;
      const runtime = reply.sessions.find(row => row.name === name);
      if (runtime) return runtime;
      cursor = reply.nextCursor;
      if (cursor) {
        if (seen.has(cursor)) return;
        seen.add(cursor);
      }
    } while (cursor);
    return undefined;
  }

  async function attach(explicit = false, resumeApiConfig?: ApiAgentConfig): Promise<true | undefined> {
    const conversation = current;
    const client = socket();
    if (!conversation || !client || attaching) return;
    if (!conversation.session && !explicit) {
      void review.refresh();
      setLink("stopped");
      return;
    }
    const epoch = ++generation;
    const valid = () => current === conversation && generation === epoch && socket() === client;
    attaching = true;
    setError(undefined);
    setLink("connecting");
    if (conversation.timeline.list().length === 0) setHistoryLoading(true);
    try {
      if (conversation.item.api && explicit && resumeApiConfig) {
        conversation.resumeName ??= conversation.session ?? newSessionName();
        const item = await startNewSession({ socket: client, version: version() }, {
          cwd: conversation.item.cwd, agent: "claude", apiAgent: resumeApiConfig,
        }, conversation.resumeName, {
          resumeSessionId: conversation.item.sessionId, current: valid,
          reportPreparation: text => { if (valid()) setApiPreparation(text); },
        });
        if (!valid()) return;
        conversation.session = item.sessionName;
        conversation.item = { ...conversation.item, sessionName: item.sessionName, cwd: item.cwd, live: true };
        register(conversation.item);
        setApiPreparation(undefined);
      } else if (!conversation.session) {
        if (conversation.item.api || conversation.item.peerLive) {
          setLink("stopped");
          return;
        }
        conversation.resumeName ??= newSessionName();
        const reply = await client.request({ type: "session_start", v: version(), id: client.makeId(),
          cwd: conversation.item.cwd, name: conversation.resumeName, resumeSessionId: conversation.item.sessionId,
          agentType: conversation.item.agent, peerCheck: true, deferSubscribe: true }, 60_000, {
          accept: value => value.type === "session_list_response" || value.type === "session_peer_conflict",
        });
        if (!valid()) return;
        if (reply.type === "session_peer_conflict") {
          throw new Error(reply.reason || t("この会話は別の場所で開いています。", "This conversation is open in another location."));
        }
        if (reply.type !== "session_list_response") return;
        const runtime = reply.sessions.find(row => row.alive && row.name === (reply.adoptedName ?? conversation.resumeName));
        const identity = runtime && (runtime.providerSessionId ?? runtime.claudeSessionId);
        if (!runtime || runtime.executionRoute === "api" || identity !== conversation.item.sessionId
          || (runtime.agent ?? "claude") !== conversation.item.agent) {
          throw new Error(t("再開した会話の識別子を確認できませんでした。", "Could not verify the resumed conversation identifier."));
        }
        conversation.session = runtime.name;
        conversation.item = { ...conversation.item, sessionName: runtime.name, cwd: runtime.cwd, live: true };
        register(conversation.item);
      } else if (!explicit || conversation.item.api) {
        const reply = await client.request({ type: "session_alive_query", v: version(), id: client.makeId(),
          name: conversation.session }, undefined, { accept: value => value.type === "session_alive_query_result" });
        if (!valid()) return;
        if (reply.type !== "session_alive_query_result" || reply.name !== conversation.session || reply.alive !== true) {
          setLink(reply.type === "session_alive_query_result" && reply.alive === false ? "stopped" : "failed");
          if (reply.type !== "session_alive_query_result" || reply.alive !== false) {
            setError(t("ホストで会話の稼働を確認できませんでした。", "Could not verify whether the conversation is running on the host."));
          }
          return;
        }
      }

      const name = conversation.session;
      if (!name) throw new Error(t("接続した会話の識別子を確認できませんでした。", "Could not verify the connected conversation identifier."));
      if (conversation.hydratePromise) {
        await conversation.hydratePromise;
        if (!valid()) return;
      }
      const previousCheckpoint = conversation.checkpoint;
      let newest: MessageOf<"history_page_response"> | undefined;
      if (conversation.item.agent !== "agy" && previousCheckpoint === undefined) {
        const reply = await client.request({ type: "history_page_request", v: version(), id: client.makeId(), name, limit: INITIAL_HISTORY_PAGE_SIZE },
          undefined, { accept: value => value.type === "history_page_response" }).catch(() => undefined);
        if (!valid()) return;
        if (reply?.type === "history_page_response") newest = reply;
      }

      const cutoff = previousCheckpoint ?? newest?.hostNowMs;
      const expectIdentity = conversation.expectedId ?? (conversation.item.sessionId === name ? undefined : conversation.item.sessionId);
      const attachId = client.makeId();
      const reply = await client.request({ type: "session_reattach", v: version(), id: attachId, name,
        webAgent: conversation.item.agent, ...(expectIdentity ? { webConversationId: expectIdentity } : {}),
        ...(conversation.item.api ? { webExecutionRoute: "api" } : {}),
        ...(cutoff === undefined ? {} : { newerThanMs: Math.max(0, cutoff - replayOverlapMs) }),
      }, 60_000, {
        accept: value => value.type === "session_list_response",
        onResponse(value) {
          if (!valid() || value.type !== "session_list_response") return;
          const runtime = value.sessions.find(row => row.name === name && row.alive);
          if (runtime) heldEvents = [];
        },
      });
      if (!valid()) return;
      const attached = reply.type === "session_list_response" ? reply.sessions.find(row => row.name === name && row.alive) : undefined;
      const wrongRuntime = () => new Error(t("接続した会話の識別子を確認できませんでした。", "Could not verify the connected conversation identifier."));
      const attachedId = attached?.providerSessionId ?? attached?.claudeSessionId;
      if (!attached || (expectIdentity && attachedId !== undefined && attachedId !== expectIdentity)
          || (attached.executionRoute === "api" && !conversation.item.api)
          || (attached.agent !== undefined && attached.agent !== conversation.item.agent)) throw wrongRuntime();
      // tmux / herdr の生存中 reattach は名前・cwd・alive・backend だけを返す。
      // 省略時は識別子つきの一覧を読み、ACK 後のライブ行も確認するまで表示しない。
      const needsProof = attachedId === undefined && (expectIdentity !== undefined || attached.agent === undefined)
        || attached.agent === undefined && conversation.item.agent !== "claude"
        || conversation.item.api && attached.executionRoute !== "api";
      const runtime = needsProof ? await findRuntime(client, name, attachId, valid) : attached;
      if (!valid()) return;
      const verifiedId = runtime?.providerSessionId ?? runtime?.claudeSessionId;
      if (!runtime?.alive || (runtime.executionRoute === "api") !== conversation.item.api
        || (runtime.agent ?? "claude") !== conversation.item.agent || (expectIdentity && verifiedId !== expectIdentity)) {
        throw wrongRuntime();
      }
      conversation.expectedId = verifiedId;
      if (newest) {
        conversation.anchor = conversation.timeline.addPage(newest.lines, "recent");
        conversation.checkpoint = newest.hostNowMs;
        conversation.hasMoreHost = newest.hasMore && !!(conversation.timeline.oldestAnchor(conversation.unresolvableAnchors) ?? conversation.anchor);
        setHasMore(conversation.hasMoreHost);
        clearReplayGate();
        publish(conversation);
      } else if (previousCheckpoint !== undefined) {
        clearReplayGate();
      }
      conversation.attached = true;
      setLink("ready");
      settings.attached(name);
      void review.refresh(name, verifiedId);
      const events = heldEvents;
      heldEvents = undefined;
      batchingTimeline = true;
      batchDirty = false;
      try {
        for (const event of events ?? []) receive(event);
      } finally {
        batchingTimeline = false;
      }
      if (!replayingInitialHistory) {
        setHistoryLoading(false);
        if (batchDirty) {
          batchDirty = false;
          publish(conversation);
        }
      } else {
        batchDirty = false;
      }
      flushInitialMessage();
      return true;
    } catch (error) {
      if (!valid()) return;
      heldEvents = undefined;
      conversation.attached = false;
      clearReplayGate();
      if (conversation.session) idle(client, conversation.session);
      const stopped = resumeApiConfig !== undefined || error instanceof WireRequestError && error.code === "api_agent_stopped";
      setLink(stopped ? "stopped" : "failed");
      setError(message(error));
    } finally {
      if (valid()) { attaching = false; setApiPreparation(undefined); if (!replayingInitialHistory) setHistoryLoading(false); }
    }
  }

  function demoOutput(conversation: Conversation, id: string, role: "user" | "assistant" | "system", text: string): void {
    conversation.timeline.receive({ type: "chat_output", v: 2, streamId: id, role, text, eof: true });
  }

  function rememberDemoApiConfig(item: SessionListItem, config: ApiAgentConfig): void {
    const { model, permissionMode, budget, effort } = config;
    demoApiStatuses.set(item.key, {
      type: "api_agent_status", v: 2, session: item.sessionName ?? item.sessionId,
      state: "idle", model, permissionMode, budget, effort, usage: { totalUsd: 0, turns: 0, unconfirmedTurns: 0 }, queued: 0,
    });
  }

  function seedDemoApiStatus(item: SessionListItem, status: ApiAgentStatus): void {
    demoApiStatuses.set(item.key, status);
  }

  function open(item: SessionListItem, waiting?: { id: string; kind: "approval" | "question"; tool?: string; summary: string },
    demoFrame?: MessageOf<"pane_preview">): void {
    if (current?.item.key === item.key) return;
    leave();
    const cachedLive = !isDemo() ? cachedConversations.get(item.key) : undefined;
    if (cachedLive) {
      cachedLive.item = item;
      cachedLive.session = item.sessionName;
      cachedLive.attached = false;
      current = cachedLive;
    } else {
      current = {
        item,
        session: item.sessionName,
        timeline: new ChatTimeline(),
        unresolvableAnchors: new Set(),
        hasMoreHost: false,
        attached: false,
        demoPage: 0,
        endpoint: !isDemo() ? cacheEndpoint() : undefined,
      };
    }
    setSending(inFlightSends.has(item.key));
    settings.select(item, isDemo());
    review.select(item);
    if (!isDemo()) {
      if (item.sessionName && !item.api) {
        const seededPreview = reviewOptions.livePreviewFor?.(item.sessionName);
        if (seededPreview && (seededPreview.active || !item.busy)) {
          previewSequence = seededPreview.seq;
          setPreview(seededPreview);
          setPreviewFresh(true);
        }
        const saved = liveActivities.get(item.sessionName);
        const trackedStart = reviewOptions.processingStartedAtFor?.(item.sessionName);
        if (!item.busy) {
          if (saved) liveActivities.delete(item.sessionName);
        } else if (saved) {
          turnToolIds.clear();
          for (const id of saved.toolIds) turnToolIds.add(id);
          const startedAt = trackedStart ?? saved.activity.startedAt;
          const restored: ChatLiveActivity = {
            ...saved.activity,
            ...(startedAt !== undefined ? { startedAt } : {}),
          };
          liveActivities.set(item.sessionName, { activity: restored, toolIds: new Set(turnToolIds) });
          setLiveActivity(restored);
        } else {
          const initial: ChatLiveActivity = {
            active: true,
            phase: "thinking",
            ...(trackedStart !== undefined ? { startedAt: trackedStart } : {}),
            toolCount: 0,
          };
          liveActivities.set(item.sessionName, { activity: initial, toolIds: new Set() });
          setLiveActivity(initial);
        }
      }
      if (cachedLive) {
        setHasMore(cachedLive.hasMoreHost);
        publishNow(cachedLive, false);
        // 開いた会話を最近使ったものにする（止まっている会話は内容が変わらず保存し直されないため）
        const ep = cachedLive.endpoint ?? cacheEndpoint();
        if (dataCache.enabled && ep && ep !== "demo") void dataCache.touchChatLog(ep, item.key);
      } else if (dataCache.enabled) {
        const ep = cacheEndpoint();
        if (ep && ep !== "demo") {
          const target = current;
          const promise = dataCache.loadChatLog(ep, item.key).then(cached => {
            if (target.hydratePromise !== promise) return;
            target.hydratePromise = undefined;
            if (cached) void dataCache.touchChatLog(ep, item.key);
            if (!cached || cached.rows.length === 0 || current !== target) return;
            if (target.timeline.list().length > 0) return;
            target.timeline.restoreRows(cached.rows);
            if (cached.checkpoint !== undefined) target.checkpoint = cached.checkpoint;
            target.hasMoreHost = cached.hasMoreHost;
            target.anchor = target.timeline.oldestAnchor(target.unresolvableAnchors);
            target.lastPersistedSignature = chatLogPersistSignature(
              target.timeline.list(),
              target.checkpoint,
              target.hasMoreHost,
            );
            setHasMore(target.hasMoreHost);
            setHistoryLoading(false);
            publishNow(target, false);
          }).catch(() => {
            if (target.hydratePromise === promise) target.hydratePromise = undefined;
          });
          target.hydratePromise = promise;
        }
      }
      if (socket()) void attach();
      return;
    }
    const cached = demoConversations.get(item.key);
    if (cached) current = cached;
    else {
      demoConversations.set(item.key, current);
      if (item.lastMessage) {
        demoOutput(current, "demo-user", "user", item.title);
        demoOutput(current, "demo-reply", "assistant", item.lastMessage);
        current.demoPage = 1;
      }
    }
    if (item.api) {
      if (!demoApiStatuses.has(item.key)) rememberDemoApiConfig(item, initialApiAgentConfig);
      const state = demoApiStatuses.get(item.key);
      if (state) updateApiStatus(state);
    } else if (demoFrame) {
      setPreview(demoFrame);
      setPreviewFresh(true);
    }
    if (waiting?.kind === "approval") setApprovals([{ type: "approval_request", v: 2, id: waiting.id,
      session: item.sessionName ?? item.sessionId, tool: waiting.tool ?? t("ツール", "Tool"), summary: waiting.summary, cwd: item.cwd }]);
    if (waiting?.kind === "question") setQuestion({ type: "question_prompt", v: 2, id: waiting.id,
      questions: [{ header: t("確認", "Confirm"), question: waiting.summary, multiSelect: false,
        options: [{ label: t("作成順", "Created"), description: "" }, { label: t("名前順", "Name"), description: "" }] }] });
    setHasMore(current.demoPage === 1);
    setLink("ready");
    publish(current);
    const demoWorkflow = createDemoWorkflow(item.sessionId);
    if (demoWorkflow) workflow.seedDemo(demoWorkflow.nodes, demoWorkflow.transcripts);
    flushInitialMessage();
  }

  async function older(): Promise<void> {
    const conversation = current;
    if (!conversation || loadingMore() || !hasMore()) return;
    if (isDemo()) {
      const lines: ControlMessage[] = [
        { type: "chat_output", v: 2, streamId: "demo-earlier-user", role: "user",
          text: t("ここまでの作業を確認して。", "Please review the work so far."), eof: true },
        { type: "chat_output", v: 2, streamId: "demo-earlier-reply", role: "assistant",
          text: t("作業の記録を確認しました。続きの判断を待っています。", "I reviewed the work log and am waiting for your next decision."), eof: true },
      ];
      conversation.timeline.addPage(lines.map(line => JSON.stringify(line)), "older");
      conversation.demoPage = 2;
      setHasMore(false);
      publish(conversation);
      return;
    }
    const name = conversation.session;
    const client = socket();
    let targetAnchor = conversation.timeline.oldestAnchor(conversation.unresolvableAnchors) ?? conversation.anchor;
    if (!client || !name || !targetAnchor) return;
    const epoch = generation;
    setLoadingMore(true);
    setError(undefined);
    try {
      while (targetAnchor) {
        const reply = await client.request({ type: "history_page_request", v: version(), id: client.makeId(), name,
          limit: OLDER_HISTORY_PAGE_SIZE, ...targetAnchor }, 25_000, { accept: value => value.type === "history_page_response" });
        if (current !== conversation || generation !== epoch || reply.type !== "history_page_response") return;
        if (reply.anchorMissing) {
          conversation.unresolvableAnchors.add(anchorKey(targetAnchor));
          if (conversation.unresolvableAnchors.size > maxUnresolvableAnchors) {
            conversation.hasMoreHost = false;
            setHasMore(false);
            return;
          }
          const nextAnchor = conversation.timeline.oldestAnchor(conversation.unresolvableAnchors);
          if (!nextAnchor || anchorKey(nextAnchor) === anchorKey(targetAnchor)) {
            conversation.hasMoreHost = false;
            setHasMore(false);
            return;
          }
          targetAnchor = nextAnchor;
          continue;
        }
        const pageAnchor = conversation.timeline.addPage(reply.lines, "older");
        const nextOldest = conversation.timeline.oldestAnchor(conversation.unresolvableAnchors) ?? pageAnchor;
        const advanced = !!nextOldest && anchorKey(nextOldest) !== anchorKey(targetAnchor);
        conversation.anchor = nextOldest;
        conversation.hasMoreHost = reply.hasMore && advanced;
        setHasMore(conversation.hasMoreHost);
        publish(conversation);
        return;
      }
    } catch (error) {
      if (current === conversation && generation === epoch) setError(message(error));
    } finally {
      if (current === conversation && generation === epoch) setLoadingMore(false);
    }
  }

  async function receiveReviewChange(event: MessageOf<"review_cards_changed">): Promise<void> {
    const conversation = current;
    if (!conversation || !review.supported()) return;
    review.changed(event);
    // Codex の新規会話では最初の発話まで runtime 名しかない。登録通知を機に
    // ホストの生存一覧で会話IDを確かめ、確定後の組を取り直す。
    if (conversation.expectedId || conversation.item.sessionId !== conversation.session
      || event.conversation !== conversation.session || resolvingReview === conversation) return;
    const client = socket();
    if (!client) return;
    const epoch = generation;
    const valid = () => current === conversation && generation === epoch && socket() === client;
    resolvingReview = conversation;
    try {
      const runtime = await findRuntime(client, event.conversation, undefined, valid);
      const providerId = runtime?.providerSessionId ?? runtime?.claudeSessionId;
      if (!valid() || !runtime?.alive || (runtime.agent ?? "claude") !== conversation.item.agent
        || providerId !== event.conversationId) return;
      conversation.expectedId = providerId;
      await review.refresh(runtime.name, providerId);
    } catch { /* 未確定なら次の登録通知や再接続で取り直す。 */ }
    finally {
      if (resolvingReview === conversation) resolvingReview = undefined;
    }
  }

  function receive(event: ControlMessage): void {
    if (event.type === "review_cards_changed") {
      void receiveReviewChange(event);
      return;
    }
    if (event.type === "session_processing_state") {
      if (!event.active) {
        liveActivities.delete(event.session);
      } else if (event.startedAtMs !== undefined) {
        const saved = liveActivities.get(event.session);
        if (saved) {
          const startedAt = Math.min(event.startedAtMs, Date.now());
          liveActivities.set(event.session, { ...saved, activity: { ...saved.activity, startedAt } });
        }
      }
    } else if (event.type === "session_liveness_event" && !event.alive) {
      liveActivities.delete(event.session);
    }
    const conversation = current;
    if (!conversation) return;
    const session = conversation.session;
    if ("session" in event && event.session !== session) return;
    if (event.type === "session_processing_state" && !conversation.item.api) {
      const wasCliProcessing = cliProcessing;
      cliProcessing = event.active;
      if (!event.active) {
        setPreview(undefined);
        setPreviewFresh(false);
        turnToolIds.clear();
        if (session) liveActivities.delete(session);
        setLiveActivity(idleLiveActivity);
      } else {
        const now = Date.now();
        const trackedStart = session ? reviewOptions.processingStartedAtFor?.(session) : undefined;
        const resolvedStart = event.startedAtMs !== undefined
          ? Math.min(event.startedAtMs, now)
          : undefined;
        if (session && resolvedStart === undefined && trackedStart === undefined && wasCliProcessing === false) {
          reviewOptions.markProcessingStarted?.(session, now);
        }
        updateLiveActivity(session, prev => {
          const startedAt = resolvedStart ?? prev.startedAt ?? trackedStart
            ?? (wasCliProcessing === false ? now : undefined);
          if (prev.active) {
            return {
              ...prev,
              ...(startedAt !== undefined ? { startedAt } : {}),
            };
          }
          return {
            active: true,
            phase: "thinking",
            ...(startedAt !== undefined ? { startedAt } : {}),
            ...(prev.lastEventAt !== undefined ? { lastEventAt: prev.lastEventAt } : {}),
            toolCount: turnToolIds.size,
          };
        });
      }
      return;
    }
    if (!conversation.attached) {
      switch (event.type) {
        case "chat_output": case "chat_stream_alias": case "tool_activity": case "image_available": case "pane_preview": case "api_agent_status":
        case "session_liveness_event": case "question_prompt": case "question_dismiss": case "remote_pending_cleared":
        case "approval_request": case "web_approval_closed":
        case "codex_confirmed_permissions":
        case "subagent_node":
          heldEvents?.push(event);
      }
      return;
    }
    settings.receive(event);
    if (workflow.ingest(event)) {
      if (!replayingInitialHistory && !batchingTimeline) {
        const now = Date.now();
        updateLiveActivity(session, prev => prev.active ? { ...prev, lastEventAt: now } : prev);
      }
      return;
    }
    switch (event.type) {
      case "pane_preview":
        if (!conversation.item.api && event.seq >= previewSequence) {
          previewSequence = event.seq;
          if (event.active && cliProcessing === false) break;
          setPreview(event);
          setPreviewFresh(true);
        }
        break;
      case "api_agent_status":
        if (conversation.item.api) updateApiStatus(event);
        break;
      case "session_liveness_event":
        if (!event.alive) {
          if (routeSwitch?.conversation === conversation) {
            routeSwitch.lostRuntime = true;
            return;
          }
          disconnected();
          setLink("stopped");
          const client = socket();
          if (client && session) idle(client, session);
        }
        break;
      case "approval_request":
        if (!clearedPendingIds.has(event.id)) setApprovals(items => items.some(item => item.id === event.id) ? items : [...items, event]);
        break;
      case "web_approval_closed":
        setApprovals([]);
        break;
      case "question_prompt":
        if (!clearedPendingIds.has(event.id) && question()?.id !== event.id) setQuestion(event);
        break;
      case "question_dismiss":
        notePendingClear(event.id);
        if (question()?.id === event.id) setQuestion(undefined);
        break;
      case "remote_pending_cleared":
        notePendingClear(event.id);
        if (event.kind === "question" && question()?.id === event.id) setQuestion(undefined);
        if (event.kind === "approval") setApprovals(items => items.filter(item => item.id !== event.id));
        break;
      default:
        if (event.type === "chat_output" && event.streamId === "pc:history-begin") {
          if (conversation.checkpoint === undefined && conversation.timeline.list().length === 0) {
            replayingInitialHistory = true;
            setHistoryLoading(true);
            if (replaySafetyTimer !== undefined) clearTimeout(replaySafetyTimer);
            const safetyEpoch = generation;
            replaySafetyTimer = setTimeout(() => {
              if (current !== conversation || generation !== safetyEpoch || !replayingInitialHistory) return;
              clearReplayGate();
              publish(conversation);
            }, replaySafetyTimeoutMs);
          }
          break;
        }
        if (event.type === "chat_output" && (event.streamId === "pc:history-done" || event.streamId === "pc:history-cancelled")) {
          let checkpointUpdated = false;
          if (event.streamId === "pc:history-done") {
            const parsedHostMs = Number(event.text.trim());
            if (Number.isSafeInteger(parsedHostMs) && parsedHostMs > 0 && conversation.checkpoint !== parsedHostMs) {
              conversation.checkpoint = parsedHostMs;
              checkpointUpdated = true;
            }
          }
          if (replayingInitialHistory) {
            clearReplayGate();
            if (event.streamId === "pc:history-done") {
              conversation.hasMoreHost = false;
              setHasMore(false);
            }
            if (batchingTimeline) batchDirty = true;
            else publish(conversation);
          } else if (checkpointUpdated) {
            schedulePersist(conversation);
          }
          break;
        }
        if (conversation.timeline.receive(event)) {
          if (replayingInitialHistory) break;
          if (!batchingTimeline) {
            const now = Date.now();
            const trackedStart = session ? reviewOptions.processingStartedAtFor?.(session) : undefined;
            if (event.type === "tool_activity") {
              turnToolIds.add(event.activity.id);
              const label = event.activity.label || event.activity.name;
              updateLiveActivity(session, prev => {
                const startedAt = prev.startedAt ?? trackedStart;
                return {
                  active: prev.active || cliProcessing === true,
                  phase: "tool",
                  ...(startedAt !== undefined ? { startedAt } : {}),
                  lastEventAt: now,
                  lastToolLabel: label,
                  toolCount: turnToolIds.size,
                };
              });
            } else if (event.type === "chat_output" && event.role === "assistant" && !event.streamId.startsWith("pc:")) {
              updateLiveActivity(session, prev => {
                const startedAt = prev.startedAt ?? trackedStart;
                return {
                  ...prev,
                  active: prev.active || cliProcessing === true || !event.eof,
                  phase: event.eof ? "thinking" : "responding",
                  ...(startedAt !== undefined ? { startedAt } : {}),
                  lastEventAt: now,
                };
              });
            }
          }
          if (historyLoading()) setHistoryLoading(false);
          if (batchingTimeline) batchDirty = true;
          else publish(conversation, event.type === "chat_output" && !event.eof);
        }
    }
  }

  function notePendingClear(id: string): void {
    clearedPendingIds.add(id);
    if (clearedPendingIds.size > 256) clearedPendingIds.delete(clearedPendingIds.values().next().value!);
  }

  function updateApiStatus(status: ApiAgentStatus): void {
    if (status.state === "idle" && latestApiStatus?.state !== "idle") {
      setApprovals([]);
      setQuestion(undefined);
    }
    latestApiStatus = status;
    setApiStatus(status);
    setApiStatusFresh(true);
    if (status.restoredTexts?.length) setApiRestore({ token: ++restoredToken, texts: status.restoredTexts });
    if (pendingApiConfig && matchesApiAgentStatus(pendingApiConfig.config, status)) pendingApiConfig.confirm(true);
    if (isDemo()) onDemoApiStatus?.(status);
    flushInitialMessage();
  }

  function flushInitialMessage(): void {
    const conversation = current;
    if (!conversation || linkValue !== "ready") return;
    if (conversation.item.api && (!apiStatusFreshValue || !latestApiStatus || latestApiStatus.state === "stopping")) return;
    const matchKey = pendingInitialMessages.has(conversation.item.key)
      ? conversation.item.key
      : (conversation.session && pendingInitialMessages.has(`session:${conversation.session}`)
        ? `session:${conversation.session}` : undefined);
    if (!matchKey) return;
    const queued = pendingInitialMessages.get(matchKey);
    if (!queued) return;
    pendingInitialMessages.delete(conversation.item.key);
    if (conversation.session) pendingInitialMessages.delete(`session:${conversation.session}`);
    if (queued.uncertain) {
      // タイムアウトやホスト側 failed（Codex 配信不明含む）の初回発言は自動再送せず、
      // タイムライン未反映なら入力欄へ戻し、手動再送時に元の clientId + explicitRetry を再利用する。
      const alreadyInTimeline = conversation.timeline.list().some(
        row => row.kind === "text" && row.role === "user" && !row.peer && visibleChatText(row.text).trim() === queued.text,
      );
      if (!alreadyInTimeline) {
        pendingRetryMeta = {
          conversationKey: conversation.item.key,
          text: queued.text,
          clientId: queued.clientId,
          explicitRetry: true,
          ...(queued.codexTurn ? { codexTurn: queued.codexTurn } : {}),
          ...(queued.wireText ? { wireText: queued.wireText } : {}),
        };
        setError(queued.error
          ? t(
              `初回発言の送信が完了しませんでした（${queued.error}）。会話を確認し、必要なら再送してください。`,
              `Initial message did not complete (${queued.error}). Check the conversation and resend if needed.`,
            )
          : t(
              "初回発言の送信結果を確認できませんでした。会話を確認し、必要なら再送してください。",
              "Could not confirm delivery of the initial message. Check the conversation and resend if needed.",
            ));
        setApiRestore({ token: ++restoredToken, texts: [queued.text] });
      }
      return;
    }
    const sentCodexTurn = conversation.item.agent === "codex" ? { ...settings.codexTurn() } : undefined;
    const sentWireText = review.wireText(queued.text);
    void send(queued.text, undefined, {
      clientId: queued.clientId,
      wireText: sentWireText,
      ...(sentCodexTurn ? { codexTurn: sentCodexTurn } : {}),
    }).then(sent => {
      if (sent) return;
      if (current === conversation) {
        pendingRetryMeta = {
          conversationKey: conversation.item.key,
          text: queued.text,
          clientId: queued.clientId,
          explicitRetry: true,
          wireText: sentWireText,
          ...(sentCodexTurn ? { codexTurn: sentCodexTurn } : {}),
        };
        setApiRestore({ token: ++restoredToken, texts: [queued.text] });
      } else {
        // 送信中に会話を閉じて失敗した場合も文章・clientId・wireText・Codex設定を保持し、
        // 既に再オープン済みなら即座に復元する（NEW-M-1）
        const retryEntry: QueuedInitialMessage = {
          text: queued.text,
          clientId: queued.clientId,
          uncertain: true,
          wireText: sentWireText,
          ...(sentCodexTurn ? { codexTurn: sentCodexTurn } : {}),
        };
        pendingInitialMessages.set(conversation.item.key, retryEntry);
        if (conversation.session) pendingInitialMessages.set(`session:${conversation.session}`, retryEntry);
        if (current?.item.key === conversation.item.key || (conversation.session && current?.session === conversation.session)) {
          flushInitialMessage();
        }
      }
    });
  }

  function queueInitialMessage(
    key: string,
    text: string,
    options?: { sessionName?: string; item?: SessionListItem; sendInBackground?: boolean },
  ): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    const clientId = newSessionName();
    if (options?.sendInBackground && options.item) {
      const item = options.item;
      if (isDemo()) {
        const demoConv: Conversation = demoConversations.get(item.key)
          ?? { item, session: item.sessionName, timeline: new ChatTimeline(), unresolvableAnchors: new Set(), hasMoreHost: false, attached: false, demoPage: 0 };
        demoOutput(demoConv, `demo-user-${Date.now()}`, "user", trimmed);
        demoOutput(demoConv, `demo-reply-${Date.now()}`, "assistant", t("受け取りました。", "Received."));
        demoConversations.set(item.key, demoConv);
        return;
      }
      const client = socket();
      const session = item.sessionName;
      if (client && session) {
        const v = version();
        const fields = { id: client.makeId(), v, session, text: trimmed };
        const expectedRoute = item.agent === "claude" && !item.peerLive && isHandoffConversationId(item.sessionId)
          ? { expectedConversationId: item.sessionId, expectedExecutionRoute: item.api ? "api" as const : "terminal" as const } : {};
        const bgCodexTurn: CodexTurnSnapshot | undefined = item.agent === "codex" ? {} : undefined;
        const request = item.agent === "codex"
          ? { ...fields, type: "codex_turn_start" as const, clientUserMessageId: clientId }
          : item.agent === "agy"
            ? { ...fields, type: "agy_turn_start" as const, clientUserMessageId: clientId }
            : { ...fields, ...expectedRoute, type: "chat_send" as const, clientMessageId: clientId, background: true };
        void client.request(request, 95_000, { accept: value => value.type === `${request.type}_result`
          && (value.type !== "agy_turn_start_result" || value.session === session) }).then(reply => {
          if (socket() !== client) return;
          if ((reply.type === "chat_send_result" || reply.type === "codex_turn_start_result" || reply.type === "agy_turn_start_result")
            && reply.status === "failed") {
            // ホスト側の配信不明（RPC タイムアウト・uncertainCodexMessages 等）も failed で返るため、
            // 自動再送せず uncertain 扱いで次回オープン時に利用者判断＋同一 clientId 再送へ回す（H-3）
            const entry: QueuedInitialMessage = {
              text: trimmed, clientId, uncertain: true, error: reply.error, wireText: trimmed,
              ...(bgCodexTurn ? { codexTurn: bgCodexTurn } : {}),
            };
            pendingInitialMessages.set(key, entry);
            pendingInitialMessages.set(`session:${session}`, entry);
            if (current?.item.key === key || current?.session === session) flushInitialMessage();
          }
        }).catch(() => {
          if (socket() !== client) return;
          const entry: QueuedInitialMessage = {
            text: trimmed, clientId, uncertain: true, wireText: trimmed,
            ...(bgCodexTurn ? { codexTurn: bgCodexTurn } : {}),
          };
          pendingInitialMessages.set(key, entry);
          pendingInitialMessages.set(`session:${session}`, entry);
          if (current?.item.key === key || current?.session === session) flushInitialMessage();
        });
        return;
      }
    }
    const entry: QueuedInitialMessage = { text: trimmed, clientId };
    pendingInitialMessages.set(key, entry);
    if (options?.sessionName) pendingInitialMessages.set(`session:${options.sessionName}`, entry);
    if (current?.item.key === key || (options?.sessionName && current?.session === options.sessionName)) {
      flushInitialMessage();
    }
  }

  function resetEndpoint(): void {
    for (const timer of persistTimers.values()) clearTimeout(timer);
    persistTimers.clear();
    leave();
    liveActivities.clear();
    cachedConversations.clear();
    scrollPositions.clear();
    inFlightSends.clear();
    pendingInitialMessages.clear();
    pendingRetryMeta = undefined;
  }

  function clearCache(key: string): void {
    cancelPersist(key);
    const ep = cacheEndpoint();
    if (!isDemo() && dataCache.enabled && ep && ep !== "demo") {
      void dataCache.deleteChatLog(ep, key);
    }
    demoConversations.delete(key);
    demoApiStatuses.delete(key);
    cachedConversations.delete(key);
    scrollPositions.delete(key);
    pendingInitialMessages.delete(key);
    if (current?.item.key === key) {
      current.hydratePromise = undefined;
      current.lastPersistedSignature = undefined;
      const target = current.item;
      const sessionName = current.session;
      if (sessionName) pendingInitialMessages.delete(`session:${sessionName}`);
      if (isDemo()) {
        leave();
        open(target);
        return;
      }
      const client = socket();
      if (sessionName && client) idle(client, sessionName);
      disconnected(false);
      if (current?.item.key === key) {
        workflow.reset();
        current.timeline = new ChatTimeline();
        current.anchor = undefined;
        current.unresolvableAnchors.clear();
        current.hasMoreHost = false;
        current.checkpoint = undefined;
        current.demoPage = 0;
        setHasMore(false);
        setError(undefined);
        setOutcome(undefined);
        publish(current);
        if (client) void attach();
      }
    }
  }

  async function uploadAttachment(
    file: File, isImage: boolean, signal: AbortSignal, onProgress?: (ratio: number) => void,
  ): Promise<ChatUploadResult> {
    if (isDemo()) {
      onProgress?.(1);
      const safe = (file.name || (isImage ? "image.jpg" : "file")).replace(/[^A-Za-z0-9._-]/g, "_") || "file";
      const token = newSessionName().slice(-8);
      return {
        path: isImage ? `/Users/demo/.tailii/uploads/img-${token}.jpg` : `/Users/demo/.tailii/uploads/up-${token}-${safe}`,
      };
    }
    const client = socket();
    if (!client) throw new Error(t("ホストに接続していません。", "Not connected to host."));
    return uploadChatFile(client, version(), file, isImage, signal, onProgress);
  }

  async function send(
    text: string,
    forReview?: "manual",
    options?: { images?: ChatInlineImage[]; clientId?: string; codexTurn?: CodexTurnSnapshot; wireText?: string },
  ): Promise<boolean> {
    const conversation = current;
    const images = options?.images?.length ? options.images : undefined;
    if (!conversation || (!text.trim() && !images) || inFlightSends.has(conversation.item.key)
      || linkValue !== "ready" || pendingApiConfig || routeSwitch) return false;
    if (conversation.item.api && (!apiStatusFreshValue || !latestApiStatus || latestApiStatus.state === "stopping")) return false;
    setError(undefined);
    setOutcome(undefined);
    setLocalSendSeq(seq => seq + 1);
    onLocalSend?.(conversation.item);
    if (isDemo()) {
      const id = newSessionName();
      if (conversation.item.api && latestApiStatus) {
        const state = latestApiStatus;
        const done: ApiAgentStatus = { ...state, state: "idle", outcome: "success", progress: undefined,
          usage: { ...state.usage, turns: state.usage.turns + 1 } };
        demoApiStatuses.set(conversation.item.key, done);
        updateApiStatus(done);
      }
      demoOutput(conversation, `demo-user-${id}`, "user", text);
      demoOutput(conversation, `demo-reply-${id}`, "assistant", t("受け取りました。デモモードの返信です。", "Received. This is a demo mode reply."));
      review.completeDemoTurn(forReview);
      publish(conversation);
      return true;
    }
    const client = socket();
    const session = conversation.session;
    if (!client || !session || !conversation.attached) return false;
    const key = conversation.item.key;
    const operation = Symbol();
    inFlightSends.set(key, operation);
    setSending(true);
    const showingConversation = () => current?.item.key === key && inFlightSends.get(key) === operation;
    const v = version();
    const matchedRetry = !forReview && !options?.clientId && pendingRetryMeta
      && pendingRetryMeta.conversationKey === conversation.item.key
      && pendingRetryMeta.text === text.trim()
      ? pendingRetryMeta
      : undefined;
    if (matchedRetry) pendingRetryMeta = undefined;
    const wireText = options?.wireText ?? matchedRetry?.wireText ?? review.wireText(text, forReview);
    const fields = { id: client.makeId(), v, session, text: wireText };
    const clientId = options?.clientId ?? matchedRetry?.clientId ?? newSessionName();
    const explicitRetry = matchedRetry?.explicitRetry === true;
    const agent = conversation.item.agent;
    const expectedRoute = agent === "claude" && !conversation.item.peerLive && isHandoffConversationId(conversation.item.sessionId)
      ? { expectedConversationId: conversation.item.sessionId, expectedExecutionRoute: conversation.item.api ? "api" as const : "terminal" as const } : {};
    const codexTurnFields = options?.codexTurn ?? matchedRetry?.codexTurn ?? settings.codexTurn();
    const request = agent === "codex"
      ? { ...fields, type: "codex_turn_start" as const, clientUserMessageId: clientId, ...codexTurnFields, ...(explicitRetry ? { explicitRetry: true } : {}) }
      : agent === "agy" ? { ...fields, type: "agy_turn_start" as const, clientUserMessageId: clientId, ...(images ? { images } : {}) }
        : { ...fields, ...expectedRoute, type: "chat_send" as const, clientMessageId: clientId, ...(explicitRetry ? { explicitRetry: true } : {}) };
    try {
      const reply = await client.request(request, 95_000, { accept: value => value.type === `${request.type}_result`
        && (value.type !== "agy_turn_start_result" || value.session === session) });
      if (reply.type !== "chat_send_result" && reply.type !== "codex_turn_start_result" && reply.type !== "agy_turn_start_result") return false;
      if (reply.status === "failed") {
        if (showingConversation()) {
          setError(reply.error === "execution_route_changed" || reply.error === "execution_route_changing"
            ? t("会話の実行経路が変わりました。会話を開き直してください。", "The conversation execution route changed. Please reopen the conversation.")
            : reply.error || t("送信できませんでした。", "Could not send message."));
        }
        return false;
      }
      if (!conversation.item.api) {
        const now = Date.now();
        reviewOptions.markProcessingStarted?.(session, now);
        if (showingConversation()) {
          const trackedStart = reviewOptions.processingStartedAtFor?.(session);
          updateLiveActivity(session, prev => {
            const startedAt = prev.startedAt ?? trackedStart ?? now;
            return prev.active
              ? { ...prev, startedAt, lastEventAt: now }
              : { active: true, phase: "thinking", startedAt, lastEventAt: now, toolCount: turnToolIds.size };
          });
        }
      }
      return true;
    } catch (error) {
      if (showingConversation()) {
        setError(t(
          `${message(error)} 送信結果を確認できません。会話の発言を確認してください。`,
          `${message(error)} Could not confirm delivery. Check the conversation messages.`,
        ));
      }
      return false;
    } finally {
      if (inFlightSends.get(key) === operation) {
        const visible = showingConversation();
        inFlightSends.delete(key);
        if (visible) setSending(false);
      }
    }
  }

  async function configureApi(config: ApiAgentConfig): Promise<boolean> {
    const conversation = current;
    if (!conversation?.item.api || !validApiAgentConfig(config) || !latestApiStatus || !apiStatusFresh() || pendingApiConfig || routeSwitch) return false;
    if (isDemo()) {
      const { model, permissionMode, budget, effort } = config;
      const demoStatus = { ...latestApiStatus, model, permissionMode, budget, effort };
      demoApiStatuses.set(conversation.item.key, demoStatus);
      updateApiStatus(demoStatus);
      return true;
    }
    const client = socket();
    const session = conversation.session;
    if (!client || !session || !conversation.attached || link() !== "ready") return false;
    const epoch = generation;
    const valid = () => current === conversation && generation === epoch;
    const deadline = 15_000;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let confirmState!: (ok: boolean) => void;
    const confirmed = new Promise<boolean>(resolve => {
      confirmState = resolve;
      timeout = setTimeout(() => resolve(false), deadline);
    });
    const waiter = { config, confirm: confirmState };
    pendingApiConfig = waiter;
    setApiConfiguring(true);
    setError(undefined);
    setOutcome(undefined);
    try {
      const reply = await client.request({ type: "api_agent_configure", v: version(), id: client.makeId(), session, config,
        expectedApiConversationId: conversation.expectedId ?? conversation.item.sessionId }, deadline,
        { accept: value => value.type === "api_agent_configure_result" && value.session === session });
      if (!valid() || reply.type !== "api_agent_configure_result") return false;
      if (!reply.ok) throw new Error(apiAgentError(reply.error) ?? t("API 作業の設定を保存できませんでした。", "Could not save API agent settings."));
      // キーの取得元は status に載らない。結果の受領と、公開される項目の現在値を確認する。
      if (latestApiStatus && matchesApiAgentStatus(config, latestApiStatus)) confirmState(true);
      if (await confirmed && valid()) { setOutcome(t("API 作業の設定を保存しました。", "Saved API agent settings.")); return true; }
      if (valid()) throw new Error(t("API 作業の設定の反映を確認できませんでした。", "Could not confirm that API agent settings were applied."));
      return false;
    } catch (error) {
      if (valid()) setError(message(error));
      return false;
    } finally {
      clearTimeout(timeout);
      if (pendingApiConfig === waiter) pendingApiConfig = undefined;
      if (valid()) setApiConfiguring(false);
    }
  }

  async function runApiAction(action: "interrupt" | "sendNow"): Promise<void> {
    const conversation = current;
    const state = latestApiStatus;
    if (!conversation?.item.api || state?.state !== "running" || !apiStatusFresh() || inFlightApiAction
      || link() !== "ready" || routeSwitch) return;
    if (action === "sendNow" && (state.sendNowAvailable !== true || !state.queued || approvals().length || question())) return;
    setError(undefined);
    setOutcome(undefined);
    setLocalSendSeq(seq => seq + 1);
    onLocalSend?.(conversation.item);
    if (isDemo()) {
      const result: ApiAgentStatus = { ...state, state: "idle", queued: 0, progress: undefined,
        outcome: action === "interrupt" ? "interrupted" : "success" };
      demoApiStatuses.set(conversation.item.key, result);
      updateApiStatus(result);
      return;
    }
    const client = socket();
    const session = conversation.session;
    if (!client || !session || !conversation.attached) return;
    const epoch = generation;
    const valid = () => current === conversation && generation === epoch;
    const envelope = { v: version(), id: client.makeId(), session, expectedApiConversationId: conversation.expectedId ?? conversation.item.sessionId };
    const operation = { conversation };
    inFlightApiAction = operation;
    setApiAction(action);
    try {
      const reply = action === "interrupt"
        ? await client.request({ type: "pane_key_send", ...envelope, key: "C-c" }, 25_000,
          { accept: value => value.type === "pane_key_send_result" })
        : await client.request({ type: "chat_send_now", ...envelope }, 35_000,
          { accept: value => value.type === "chat_send_now_result" });
      if (!valid()) return;
      if (reply.type === "pane_key_send_result" && !reply.ok) {
        throw new Error(reply.error || t("中断を確認できませんでした。", "Could not confirm interruption."));
      }
      if (reply.type === "chat_send_now_result" && reply.status !== "sent") {
        throw new Error(reply.error ?? (reply.status === "nothing_queued"
          ? t("送信待ちの発言はありません。", "There are no queued messages to send.")
          : t("今すぐ送信できませんでした。", "Could not send immediately.")));
      }
    } catch (error) {
      if (valid()) setError(message(error));
    } finally {
      if (inFlightApiAction === operation) inFlightApiAction = undefined;
      if (valid()) setApiAction(undefined);
    }
  }

  async function switchApiRoute(item: SessionListItem, work: ApiAgentRouteSwitchWork): Promise<ApiAgentRouteSwitchResult> {
    const conversation = current;
    const client = socket();
    const refused = (): ApiAgentRouteSwitchResult => ({
      state: "rejected",
      message: t("会話が入力待ちになってからもう一度お試しください。", "Wait until the conversation is idle and try again."),
    });
    const occupied = () => inFlightSends.has(item.key) || pendingApiConfig !== undefined || !!inFlightApiAction
      || approvals().length > 0 || !!question() || cliProcessing === true
      || (item.api && conversation?.attached && (!apiStatusFresh() || !latestApiStatus
        || latestApiStatus.state !== "idle" || latestApiStatus.queued > 0));
    if (!conversation || !client || item.agent !== "claude" || conversation.item.key !== item.key
      || conversation.item.api !== item.api || item.peerLive || item.busy || item.turn || item.recovery
      || attaching || routeSwitch || occupied()) return refused();
    const operation = { conversation, lostRuntime: false };
    const epoch = generation;
    const valid = () => routeSwitch === operation && current === conversation && generation === epoch && socket() === client;
    const unknown = (): ApiAgentRouteSwitchResult => ({
      state: "unknown",
      message: t("切り替えの結果を確認できませんでした。会話一覧を確認してください。", "Could not confirm the route switch result. Please check the session list."),
    });
    routeSwitch = operation;
    setSwitchingRoute(true);
    let next: SessionListItem | undefined;
    let result: ApiAgentRouteSwitchResult = unknown();
    try {
      result = await work({ socket: client, version: version() }, () => valid() && !occupied());
      if (!valid()) return unknown();
      const nextName = result.state === "changed" && result.route === "api" ? result.session : undefined;
      if (nextName) {
        const runtime = await findRuntime(client, nextName, undefined, valid);
        if (runtime?.alive && runtime.executionRoute === "api" && (runtime.agent ?? "claude") === "claude"
          && (runtime.providerSessionId ?? runtime.claudeSessionId) === item.sessionId) {
          next = { ...item, api: true, executionRoute: "api", live: true, sessionName: runtime.name, cwd: runtime.cwd };
        }
      } else {
        // 返却や不明な応答のあとに、永続記録を取り直す。会話の再起動は利用者が選ぶ。
        const reply = await client.request({ type: "claude_session_list_request", v: version(), id: client.makeId() }, undefined,
          { accept: value => value.type === "claude_session_list_response" });
        if (!valid()) return unknown();
        const record = reply.type === "claude_session_list_response"
          ? reply.claudeSessions.find(row => row.sessionId === item.sessionId && (row.agent ?? "claude") === item.agent) : undefined;
        if (record) {
          const api = record.executionRoute === "api";
          next = { ...item, api, executionRoute: record.executionRoute, cwd: record.cwd, title: record.title,
            live: !!record.liveSessionName || !!record.peerSessionName, sessionName: record.liveSessionName,
            peerLive: !record.liveSessionName && !!record.peerSessionName, peerBridged: record.peerBridged === true };
          if (result.state === "changed" && result.route === "terminal" && api) result = unknown();
        } else if (result.state === "changed" && result.route === "terminal" && (operation.lostRuntime || !item.sessionName)) {
          // 会話を作った直後はまだ履歴ファイルがない。終了通知と成功応答の両方で表示だけを切り替える。
          next = { ...item, api: false, executionRoute: undefined, live: false, sessionName: undefined };
        }
      }
      if (!valid()) return unknown();
      if (result.state === "changed" && !next) result = unknown();
    } catch {
      result = unknown();
    } finally {
      if (routeSwitch === operation) { routeSwitch = undefined; setSwitchingRoute(false); }
    }
    if (current !== conversation || generation !== epoch || socket() !== client) return unknown();
    if (next && (next.api !== item.api || next.sessionName !== item.sessionName || operation.lostRuntime)) {
      if (conversation.session) idle(client, conversation.session);
      disconnected();
      latestApiStatus = undefined;
      setApiStatus(undefined);
      setApiRestore(undefined);
      setPreview(undefined);
      conversation.item = next;
      conversation.session = next.sessionName;
      conversation.resumeName = undefined;
      settings.select(next, false);
      register(next);
      if (!next.peerLive) void attach();
      else setLink("stopped");
    } else if (operation.lostRuntime) {
      disconnected();
      setLink("stopped");
    }
    return result;
  }

  async function decide(id: string, decision: Decision): Promise<void> {
    const conversation = current;
    const approval = approvals().find(item => item.id === id);
    if (!conversation || !approval || deciding() || link() !== "ready" || routeSwitch) return;
    setError(undefined);
    setOutcome(undefined);
    setLocalSendSeq(seq => seq + 1);
    onLocalSend?.(conversation.item);
    if (isDemo()) {
      setApprovals(items => items.filter(item => item.id !== id));
      demoClearPending(conversation.item, id, "approval");
      setOutcome(decision === "allow" ? t("許可しました。", "Allowed.") : t("拒否しました。", "Denied."));
      return;
    }
    const client = socket();
    const session = conversation.session;
    if (!client || !conversation.attached || !session || approval.session !== session) return;
    const epoch = generation;
    setDeciding(id);
    try {
      const reply = await client.request({ type: "approval_decision", v: version(), id, session, decision }, 6_000,
        { accept: value => value.type === "approval_decision_result" && value.session === session });
      if (current !== conversation || generation !== epoch || reply.type !== "approval_decision_result") return;
      notePendingClear(id);
      setApprovals(items => items.filter(item => item.id !== id));
      if (reply.status === "stale") setError(t("この承認はすでに終了しています。", "This approval request is no longer active."));
      else setOutcome(decision === "allow" ? t("許可しました。", "Allowed.") : t("拒否しました。", "Denied."));
    } catch (error) {
      if (current === conversation && generation === epoch) setError(message(error));
    } finally {
      if (current === conversation && generation === epoch) setDeciding(undefined);
    }
  }

  async function answer(id: string, answers: QuestionAnswer[]): Promise<void> {
    const conversation = current;
    if (!conversation || question()?.id !== id || answering() || link() !== "ready" || routeSwitch) return;
    setError(undefined);
    setOutcome(undefined);
    setLocalSendSeq(seq => seq + 1);
    onLocalSend?.(conversation.item);
    if (isDemo()) {
      setQuestion(undefined);
      demoClearPending(conversation.item, id, "question");
      setOutcome(t("回答しました。", "Answered."));
      return;
    }
    const client = socket();
    const session = conversation.session;
    if (!client || !conversation.attached || !session) return;
    const epoch = generation;
    setAnswering(id);
    try {
      await client.request({ type: "question_answer", v: version(), id, session, answers }, 25_000,
        { accept: value => value.type === "remote_pending_cleared" && value.kind === "question" && value.session === session });
      if (current === conversation && generation === epoch) setOutcome(t("回答しました。", "Answered."));
    } catch (error) {
      if (current === conversation && generation === epoch) {
        if (error instanceof WireRequestError && (error.code === "question_stale" || error.code === "question_already_answered")) {
          if (question()?.id === id) setQuestion(undefined);
        }
        setError(message(error));
      }
    } finally {
      if (current === conversation && generation === epoch) setAnswering(undefined);
    }
  }

  return { rows, link, hasMore, loadingMore, historyLoading, localSendSeq, liveActivity,
    scrollPosition, rememberScrollPosition, adoptSessionIdentity,
    preview, previewFresh, approvals, question, sending, answering, deciding, error, outcome, review, settings, workflow,
    apiStatus, apiStatusFresh, apiConfiguring, apiAction, apiPreparation, apiRestore, configureApi, runApiAction, rememberDemoApiConfig, seedDemoApiStatus,
    switchApiRoute, switchingRoute, uploadAttachment, queueInitialMessage, resetEndpoint, clearCache,
    open, leave, receive, attach, disconnected, syncRuntime, older, send, decide, answer };
}
