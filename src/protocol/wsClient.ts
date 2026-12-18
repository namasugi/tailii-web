import { t } from "../i18n/locale";
import {
  ACCOUNT_USAGE_SCOPES,
  type AccountUsageResponse,
  type AccountUsageScope,
  type ApiUsageCredentials,
  type ChannelHello,
  type ChatTool,
  type ChatToolTodo,
  type ControlMessage,
  type ControlMessageType,
  type MessageOf,
} from "./messages";
import { isReviewCardsWireMessage } from "./reviewCardsWire";
import { apiAgentWireTypes, isApiAgentWireMessage, isApiAgentWireType, validApiAgentConfig } from "./apiAgentWire";
import { apiAgentHandoffTypes, isApiAgentHandoffMessage, isApiAgentHandoffType } from "./apiAgentHandoff";
import { directApiWireTypes, isDirectApiWireMessage, isDirectApiWireType } from "./directApiWire";
import { chatAttachmentWireTypes, isChatAttachmentWireMessage, isChatAttachmentWireType } from "./chatAttachmentWire";
import { isSessionSettingsWireMessage, isSessionSettingsWireType, sessionSettingsWireTypes } from "./sessionSettingsWire";
import { isWorkspaceWireMessage, isWorkspaceWireType, workspaceWireTypes } from "./workspaceWire";

export type ConnectionStatus = "connecting" | "connected" | "disconnected" | "reconnecting";

export interface SocketLike {
  readonly readyState: number;
  onopen: ((event: Event) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  send(data: string): void;
  close(): void;
}

export interface WsClientOptions {
  url: string;
  createSocket?: (url: string) => SocketLike;
  onStatus?: (status: ConnectionStatus) => void;
  onMessage?: (message: ControlMessage) => void;
  onUnrecoveredError?: (message: string) => void;
}

export interface RequestOptions {
  accept?: (message: ControlMessage) => boolean;
  onResponse?: (message: ControlMessage) => void;
}

export class WireRequestError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

type CorrelatedMessage = ControlMessage & ({ id: string } | { requestId: string });

interface PendingRequest {
  resolve: (message: ControlMessage) => void;
  reject: (error: Error) => void;
  options: RequestOptions;
  timer: ReturnType<typeof setTimeout>;
}

const HELLO = {
  type: "channel_hello", v: 2, maxVersion: 2, hostNotices: true,
  workdirChange: 1, modelFallback: 1, codexConfirmedPermissions: 1, autoCompactWindow: 1,
  reviewCards: 1,
} satisfies ChannelHello;

const MESSAGE_TYPES = new Set<ControlMessageType>([
  "channel_hello", "host_notices", "codex_update_request", "codex_update_response",
  "claude_update_request", "claude_update_response", "host_update_request", "host_update_response",
  "web_update_status", "web_update_request",
  "remote_pending", "remote_pending_cleared", "remote_pending_snapshot", "session_list_request",
  "session_list_response", "session_processing_state", "session_liveness_event", "pane_preview", "session_preview_watch",
  "account_usage_request", "account_usage_response", "claude_session_list_request",
  "claude_session_list_response", "session_search_request", "session_search_response",
  "session_agent_counts", "subagent_node", "subagent_transcript_request", "subagent_transcript_response",
  "subagent_control_request", "subagent_control_response", "background_command_stop_request", "background_command_stop_response",
  "auth_status_request", "auth_status_response",
  "auth_flow_start_request", "auth_flow_start_response", "auth_flow_event",
  "auth_flow_submit_request", "auth_flow_submit_response",
  "auth_flow_cancel_request", "auth_flow_cancel_response",
  "auth_mcp_logout_request", "auth_mcp_logout_response",
  "question_dismiss", "error", "task_notification", "tailii_bot_request", "tailii_bot_result",
  "session_start", "session_kill", "session_title_set", "session_title_set_result",
  "codex_thread_title_set", "codex_thread_title_set_result",
  "conversation_delete_prepare", "conversation_delete_prepare_result",
  "conversation_delete", "conversation_delete_result",
  "session_peer_conflict", "session_reattach", "session_idle_hint", "session_alive_query", "session_alive_query_result",
  "browse_request", "browse_response", "claude_model_list_request", "claude_model_list_response",
  "codex_model_list_request", "codex_model_list_response", "agy_draft_models_request", "agy_draft_models_response",
  "history_page_request", "history_page_response", "chat_output", "chat_stream_alias", "tool_activity",
  "chat_send", "chat_send_result", "codex_turn_start", "codex_turn_start_result", "agy_turn_start", "agy_turn_start_result",
  "approval_request", "approval_decision", "approval_decision_result", "web_approval_closed", "question_prompt", "question_answer",
  "review_cards_list_request", "review_cards_get_request", "review_cards_answer", "review_cards_list_response",
  "review_cards_get_response", "review_cards_answer_result", "review_cards_changed",
  "file_fetch_request", "file_fetch_cancel", "file_fetch_response",
  ...apiAgentWireTypes,
  ...apiAgentHandoffTypes,
  ...chatAttachmentWireTypes,
  ...directApiWireTypes,
  ...sessionSettingsWireTypes,
  ...workspaceWireTypes,
]);

const RETRY_DELAYS = [1000, 2000, 4000, 8000, 15000] as const;
const UNRECOVERED_AFTER = 30_000;
const REQUEST_TIMEOUT = 15_000;
const CONNECT_TIMEOUT = 15_000;
const MAX_FRAGMENT_LENGTH = 1_048_576;

export function resolveDefaultWsUrl(location: Pick<Location, "protocol" | "host">): string {
  return `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws`;
}

function messageId(message: ControlMessage): string | undefined {
  if ("id" in message && typeof message.id === "string") return message.id;
  if ("requestId" in message && typeof message.requestId === "string") return message.requestId;
  return undefined;
}

function decodeJSON(source: string): unknown {
  try {
    return JSON.parse(source);
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasText(value: unknown, ...fields: string[]): boolean {
  return isRecord(value) && fields.every((field) => typeof value[field] === "string");
}

function allRecords(value: unknown, ...fields: string[]): boolean {
  return Array.isArray(value) && value.every((item) => hasText(item, ...fields));
}

function textArray(value: unknown): boolean {
  return Array.isArray(value) && value.every(item => typeof item === "string");
}

function optionalText(record: Record<string, unknown>, ...fields: string[]): boolean {
  return fields.every(field => record[field] === undefined || typeof record[field] === "string");
}

function isPendingKind(value: unknown): boolean {
  return value === "approval" || value === "question";
}

function isAuthProviderStatus(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (value.provider === "claude" || value.provider === "codex" || value.provider === "agy")
    && typeof value.available === "boolean"
    && typeof value.loggedIn === "boolean"
    && optionalText(value, "account", "method", "plan", "expiresAt", "error");
}

function isAuthMcpServerInfo(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (value.host === "claude" || value.host === "codex")
    && typeof value.name === "string"
    && (value.status === "connected" || value.status === "needs_auth" || value.status === "pending_approval" || value.status === "failed" || value.status === "unsupported" || value.status === "unknown")
    && typeof value.canLogin === "boolean"
    && optionalText(value, "transport", "url", "detail");
}

function isAuthFlowTarget(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.kind === "provider") {
    return (value.provider === "claude" || value.provider === "codex" || value.provider === "agy")
      && (value.mode === undefined || value.mode === "claudeai" || value.mode === "console");
  }
  if (value.kind === "mcp") {
    return (value.host === "claude" || value.host === "codex") && typeof value.serverName === "string";
  }
  return false;
}

function isAuthFlowSnapshot(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return typeof value.flowId === "string"
    && (value.seq === undefined || (typeof value.seq === "number" && Number.isInteger(value.seq) && value.seq >= 0))
    && isAuthFlowTarget(value.target)
    && (value.phase === "starting" || value.phase === "awaiting_user" || value.phase === "verifying" || value.phase === "succeeded" || value.phase === "failed" || value.phase === "cancelled")
    && (value.inputKind === "device_code" || value.inputKind === "code" || value.inputKind === "callback_url" || value.inputKind === "none")
    && optionalText(value, "authUrl", "userCode", "message", "error");
}

function nonnegativeInteger(value: unknown): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function optionalFiniteNumber(record: Record<string, unknown>, ...fields: string[]): boolean {
  return fields.every(field => record[field] === undefined || (typeof record[field] === "number" && Number.isFinite(record[field])));
}

const TOOL_OUTCOMES = new Set(["completed", "unverified", "failed", "connection_failed"]);

function isToolDiff(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return optionalText(value, "oldString", "newString")
    && (value.oldStringTruncated === undefined || typeof value.oldStringTruncated === "boolean")
    && (value.newStringTruncated === undefined || typeof value.newStringTruncated === "boolean");
}

function isChatToolRecord(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  return hasText(value, "id", "name", "label")
    && optionalText(value, "file", "command", "description", "url", "denial", "reviewDeckId")
    && (value.outcome === undefined || (typeof value.outcome === "string" && TOOL_OUTCOMES.has(value.outcome)))
    && optionalFiniteNumber(value, "addedLines", "removedLines")
    && (value.files === undefined || textArray(value.files))
    && (value.diff === undefined || isToolDiff(value.diff))
    && (value.todos === undefined || (Array.isArray(value.todos) && value.todos.every(todo => hasText(todo, "content", "status"))));
}

function extractChatTool(source: Record<string, unknown>): ChatTool {
  const tool: ChatTool = {
    id: source.id as string,
    name: source.name as string,
    label: source.label as string,
  };
  if (typeof source.file === "string") tool.file = source.file;
  if (typeof source.command === "string") tool.command = source.command;
  if (typeof source.description === "string") tool.description = source.description;
  if (typeof source.url === "string") tool.url = source.url;
  if (Array.isArray(source.files)) tool.files = source.files as string[];
  if (typeof source.addedLines === "number") tool.addedLines = source.addedLines;
  if (typeof source.removedLines === "number") tool.removedLines = source.removedLines;
  if (isRecord(source.diff)) {
    const diff: NonNullable<ChatTool["diff"]> = {};
    if (typeof source.diff.oldString === "string") diff.oldString = source.diff.oldString;
    if (typeof source.diff.newString === "string") diff.newString = source.diff.newString;
    if (typeof source.diff.oldStringTruncated === "boolean") diff.oldStringTruncated = source.diff.oldStringTruncated;
    if (typeof source.diff.newStringTruncated === "boolean") diff.newStringTruncated = source.diff.newStringTruncated;
    tool.diff = diff;
  }
  if (Array.isArray(source.todos)) {
    tool.todos = (source.todos as Record<string, unknown>[]).map(
      (todo): ChatToolTodo => ({ content: todo.content as string, status: todo.status as string }),
    );
  }
  if (typeof source.denial === "string") tool.denial = source.denial;
  if (typeof source.outcome === "string" && TOOL_OUTCOMES.has(source.outcome)) {
    tool.outcome = source.outcome as ChatTool["outcome"];
  }
  if (typeof source.reviewDeckId === "string") tool.reviewDeckId = source.reviewDeckId;
  return tool;
}

function normalizeToolActivity(value: Record<string, unknown>): MessageOf<"tool_activity"> | undefined {
  const source = value.activity !== undefined ? value.activity : value;
  if (!isChatToolRecord(source)) return undefined;
  return {
    type: "tool_activity",
    v: value.v as number,
    activity: extractChatTool(source),
  };
}

function wireMessage(value: unknown): value is ControlMessage {
  if (!isRecord(value) || !MESSAGE_TYPES.has(value.type as ControlMessageType) || !Number.isInteger(value.v)) return false;
  if (isApiAgentWireType(value.type)) return isApiAgentWireMessage(value);
  if (isApiAgentHandoffType(value.type)) return isApiAgentHandoffMessage(value);
  if (isChatAttachmentWireType(value.type)) return isChatAttachmentWireMessage(value);
  if (isDirectApiWireType(value.type)) return isDirectApiWireMessage(value);
  if (isSessionSettingsWireType(value.type)) return isSessionSettingsWireMessage(value);
  if (isWorkspaceWireType(value.type)) return isWorkspaceWireMessage(value);
  switch (value.type) {
    case "review_cards_list_request": case "review_cards_get_request": case "review_cards_answer":
    case "review_cards_list_response": case "review_cards_get_response": case "review_cards_answer_result":
    case "review_cards_changed":
      return isReviewCardsWireMessage(value);
    case "file_fetch_request":
      return hasText(value, "id", "path") && (value.offset === undefined || nonnegativeInteger(value.offset));
    case "file_fetch_cancel":
      return hasText(value, "id");
    case "file_fetch_response":
      return hasText(value, "id", "data") && typeof value.eof === "boolean" && nonnegativeInteger(value.seq)
        && optionalText(value, "mime", "name", "error")
        && (value.size === undefined || nonnegativeInteger(value.size))
        && (value.offset === undefined || nonnegativeInteger(value.offset));
    case "channel_hello":
      return typeof value.maxVersion === "number" && Number.isInteger(value.maxVersion) && value.maxVersion > 0;
    case "claude_session_list_response":
      return hasText(value, "id") && allRecords(value.claudeSessions, "sessionId", "cwd", "title");
    case "session_list_response":
      return hasText(value, "id") && optionalText(value, "adoptedName", "nextCursor")
        && Array.isArray(value.sessions) && value.sessions.every(session => hasText(session, "name", "cwd")
          && isRecord(session) && typeof session.alive === "boolean"
          && optionalText(session, "displayTitle", "providerSessionId", "claudeSessionId")
          && (session.agent === undefined || ["claude", "codex", "agy"].includes(session.agent as string)));
    case "session_start":
      return value.executionRoute === "api" ? validApiAgentConfig(value.apiAgent) : value.apiAgent === undefined;
    case "browse_response":
      return hasText(value, "id", "path") && textArray(value.entries);
    case "claude_model_list_response":
    case "codex_model_list_response":
      return hasText(value, "id") && allRecords(value.models, "id", "displayName");
    case "agy_draft_models_response":
      return hasText(value, "id") && allRecords(value.models, "modelId", "name") && optionalText(value, "currentModelId", "error");
    case "session_alive_query_result":
      return hasText(value, "id", "name") && (value.alive === undefined || typeof value.alive === "boolean");
    case "session_title_set_result":
    case "codex_thread_title_set_result":
      return hasText(value, "id") && typeof value.ok === "boolean"
        && (value.error === undefined || value.error === null || typeof value.error === "string");
    case "conversation_delete_prepare_result":
      return hasText(value, "id") && typeof value.ok === "boolean"
        && (value.archiveDeleteToken === undefined || value.archiveDeleteToken === null || typeof value.archiveDeleteToken === "string")
        && (value.error === undefined || value.error === null || typeof value.error === "string");
    case "conversation_delete_result":
      return hasText(value, "id") && typeof value.ok === "boolean"
        && (value.error === undefined || value.error === null || typeof value.error === "string");
    case "session_peer_conflict":
      return hasText(value, "id", "conversationId", "holder") && optionalText(value, "reason");
    case "history_page_response":
      return hasText(value, "id") && textArray(value.lines) && typeof value.hasMore === "boolean"
        && Number.isSafeInteger(value.hostNowMs) && (value.anchorMissing === undefined || typeof value.anchorMissing === "boolean");
    case "chat_output":
      return hasText(value, "streamId", "text") && (value.role === "assistant" || value.role === "user" || value.role === "system")
        && typeof value.eof === "boolean";
    case "chat_stream_alias":
      return hasText(value, "streamId") && textArray(value.aliasStreamIds);
    case "tool_activity":
      return isChatToolRecord(value.activity !== undefined ? value.activity : value);
    case "chat_send_result":
      return hasText(value, "id") && optionalText(value, "error") && (value.status === "accepted" || value.status === "duplicate" || value.status === "failed");
    case "codex_turn_start_result":
    case "agy_turn_start_result":
      return (value.type === "codex_turn_start_result" ? hasText(value, "id") : hasText(value, "session") && optionalText(value, "id"))
        && optionalText(value, "error") && (value.status === "started" || value.status === "duplicate" || value.status === "failed");
    case "approval_request":
      return hasText(value, "id", "session", "tool", "summary", "cwd")
        && (value.diff === undefined || (isRecord(value.diff) && (value.diff.kind === "create" || value.diff.kind === "edit")
          && hasText(value.diff, "path") && optionalText(value.diff, "newText", "oldString", "newString")));
    case "approval_decision_result":
      return hasText(value, "id", "session") && (value.status === "applied" || value.status === "stale");
    case "web_approval_closed":
      return hasText(value, "session");
    case "question_prompt":
      return hasText(value, "id") && Array.isArray(value.questions) && value.questions.length > 0
        && value.questions.every(question => hasText(question, "header", "question") && isRecord(question)
          && typeof question.multiSelect === "boolean" && Array.isArray(question.options)
          && question.options.every(option => hasText(option, "label", "description") && isRecord(option) && optionalText(option, "preview")));
    case "question_dismiss":
      return hasText(value, "id");
    case "session_search_response":
      return hasText(value, "id") && allRecords(value.results, "sessionId", "cwd", "title", "snippet");
    case "host_notices":
      return allRecords(value.entries, "id", "subject");
    case "remote_pending":
      return hasText(value, "id", "session", "summary") && isPendingKind(value.kind);
    case "remote_pending_cleared":
      return hasText(value, "id", "session") && isPendingKind(value.kind);
    case "remote_pending_snapshot":
      return isPendingKind(value.kind) && allRecords(value.items, "id", "session", "summary");
    case "codex_update_response":
    case "claude_update_response":
      return hasText(value, "id") && hasText(value.update, "status")
        && isRecord(value.update) && typeof value.update.canUpdate === "boolean";
    case "account_usage_response":
      return hasText(value, "id")
        && (value.pending === undefined || Array.isArray(value.pending))
        && (value.agy === undefined || (isRecord(value.agy) && allRecords(value.agy.groups, "id", "name")))
        && (value.host === undefined || (isRecord(value.host)
          && (value.host.diagnostics === undefined || allRecords(value.host.diagnostics, "id", "label", "detail"))))
        && (value.claude === undefined || (isRecord(value.claude) && (value.claude.limitResets === undefined
          || allRecords(value.claude.limitResets, "kind"))))
        && (value.codex === undefined || (isRecord(value.codex) && (value.codex.rateLimitResetCreditExpiries === undefined
          || Array.isArray(value.codex.rateLimitResetCreditExpiries))));
    case "pane_preview":
      return hasText(value, "session", "text") && nonnegativeInteger(value.seq) && typeof value.active === "boolean" && optionalText(value, "mode");
    case "session_processing_state":
      return hasText(value, "session") && typeof value.active === "boolean"
        && (value.startedAtMs === undefined || (typeof value.startedAtMs === "number" && Number.isFinite(value.startedAtMs) && value.startedAtMs > 0));
    case "session_liveness_event":
      return hasText(value, "session") && typeof value.alive === "boolean";
    case "session_agent_counts":
      return allRecords(value.items, "session");
    case "subagent_node":
      return hasText(value, "nodeId", "toolUseId", "agentType", "label")
        && typeof value.depth === "number" && Number.isFinite(value.depth)
        && typeof value.ts === "number" && Number.isFinite(value.ts)
        && (value.status === "running" || value.status === "completed" || value.status === "error")
        && (value.kind === undefined || value.kind === "command" || value.kind === "codex_exec")
        && (value.parentNodeId === undefined || value.parentNodeId === null || typeof value.parentNodeId === "string")
        && (value.currentActivity === undefined || value.currentActivity === null || typeof value.currentActivity === "string")
        && (value.model === undefined || value.model === null || typeof value.model === "string")
        && (value.effort === undefined || value.effort === null || typeof value.effort === "string")
        && (value.command === undefined || typeof value.command === "string")
        && (value.exitCode === undefined || (typeof value.exitCode === "number" && Number.isFinite(value.exitCode)))
        && (value.startTs === undefined || (typeof value.startTs === "number" && Number.isFinite(value.startTs)));
    case "subagent_transcript_response":
      return hasText(value, "id", "nodeId") && Array.isArray(value.entries)
        && value.entries.every(entry => isRecord(entry)
          && (entry.role === "assistant" || entry.role === "user" || entry.role === "tool")
          && typeof entry.text === "string"
          && (entry.ts === undefined || typeof entry.ts === "number")
          && (entry.kind === undefined || entry.kind === "tool_use" || entry.kind === "tool_result")
          && (entry.toolUseId === undefined || typeof entry.toolUseId === "string"))
        && nonnegativeInteger(value.omitted);
    case "subagent_control_response":
      return hasText(value, "id")
        && (value.status === "ok" || value.status === "not_running" || value.status === "unsupported" || value.status === "failed")
        && (value.error === undefined || value.error === null || typeof value.error === "string");
    case "background_command_stop_response":
      return hasText(value, "id", "nodeId")
        && (value.status === "stopped" || value.status === "not_running" || value.status === "not_found" || value.status === "failed")
        && (value.error === undefined || value.error === null || typeof value.error === "string");
    case "auth_status_response":
      return hasText(value, "id", "fetchedAt")
        && Array.isArray(value.providers) && value.providers.every(isAuthProviderStatus)
        && Array.isArray(value.mcpServers) && value.mcpServers.every(isAuthMcpServerInfo)
        && (value.mcpErrors === undefined || isRecord(value.mcpErrors))
        && (value.activeFlow === undefined || isAuthFlowSnapshot(value.activeFlow));
    case "auth_flow_start_response":
      return hasText(value, "id") && typeof value.ok === "boolean"
        && (value.flow === undefined || isAuthFlowSnapshot(value.flow));
    case "auth_flow_event":
      return isAuthFlowSnapshot(value.flow);
    case "auth_flow_submit_response":
    case "auth_flow_cancel_response":
    case "auth_mcp_logout_response":
      return hasText(value, "id") && typeof value.ok === "boolean";
    case "tailii_bot_result":
      return hasText(value, "requestId") && typeof value.ok === "boolean"
        && (value.notices === undefined || allRecords(value.notices, "botId", "kind", "title", "body"));
    case "error":
      return hasText(value, "code", "message");
    default:
      return true;
  }
}

export function normalizeWireMessage(value: unknown): ControlMessage | undefined {
  if (!isRecord(value) || !MESSAGE_TYPES.has(value.type as ControlMessageType) || !Number.isInteger(value.v)) return undefined;
  if (value.type === "tool_activity") return normalizeToolActivity(value);
  return wireMessage(value) ? value : undefined;
}

export function decodeWireMessage(line: string): ControlMessage | undefined {
  return normalizeWireMessage(decodeJSON(line));
}

export class WsClient {
  private socket?: SocketLike;
  private stopped = true;
  private status: ConnectionStatus = "disconnected";
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private connectTimer?: ReturnType<typeof setTimeout>;
  private outageTimer?: ReturnType<typeof setTimeout>;
  private outageStartedAt?: number;
  private retryFailures = 0;
  private outageReported = false;
  private nextId = 0;
  private fragment = "";
  private readonly requests = new Map<string, PendingRequest>();
  private readonly subscriptions = new Map<string, Set<(message: ControlMessage) => void>>();

  constructor(private readonly options: WsClientOptions) {}

  connect(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.open(false);
  }

  disconnect(): void {
    this.stopped = true;
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.connectTimer);
    this.resetOutage();
    this.releaseSocket();
    this.rejectRequests(new Error(t("接続が終了しました。", "Connection closed.")));
    this.statusChanged("disconnected");
  }

  makeId(): string {
    return `web-${++this.nextId}`;
  }

  send(message: ControlMessage): void {
    if (this.socket?.readyState !== 1) throw new Error(t("ホストに接続していません。", "Not connected to host."));
    this.socket.send(JSON.stringify(message) + "\n");
  }

  subscribeResponse(id: string, listener: (message: ControlMessage) => void): () => void {
    const listeners = this.subscriptions.get(id) ?? new Set();
    listeners.add(listener);
    this.subscriptions.set(id, listeners);
    return () => {
      listeners.delete(listener);
      if (!listeners.size && this.subscriptions.get(id) === listeners) this.subscriptions.delete(id);
    };
  }

  request(message: CorrelatedMessage, timeoutMs = REQUEST_TIMEOUT, options: RequestOptions = {}): Promise<ControlMessage> {
    const id = messageId(message);
    if (!id) return Promise.reject(new Error(t("要求IDがありません。", "Missing request ID.")));
    if (this.requests.has(id)) return Promise.reject(new Error(t("同じ要求IDが使用中です。", "Duplicate request ID is already in use.")));
    return new Promise<ControlMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.takeRequest(id)?.reject(new Error(t("ホストの応答が時間内に届きませんでした。", "Host response timed out.")));
      }, timeoutMs);
      this.requests.set(id, { resolve, reject, options, timer });
      try {
        this.send(message);
      } catch (error) {
        this.takeRequest(id)?.reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private statusChanged(status: ConnectionStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.options.onStatus?.(status);
  }

  private open(retry: boolean): void {
    if (this.stopped) return;
    this.statusChanged(retry ? "reconnecting" : "connecting");
    if (this.stopped) return;
    let socket: SocketLike;
    try {
      socket = this.options.createSocket?.(this.options.url) ?? new WebSocket(this.options.url);
    } catch {
      this.failed(retry);
      return;
    }
    this.socket = socket;
    let handshaken = false;
    this.connectTimer = setTimeout(() => {
      if (this.socket === socket && !handshaken) this.failed(retry);
    }, CONNECT_TIMEOUT);
    socket.onopen = () => {
      if (this.socket !== socket) return;
      try {
        this.send(HELLO);
      } catch {
        this.failed(retry);
        return;
      }
      this.statusChanged("connected");
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket || typeof event.data !== "string") return;
      this.receive(event.data, (message) => {
        if (this.socket !== socket) return;
        if (message.type === "channel_hello" && !handshaken) {
          clearTimeout(this.connectTimer);
          handshaken = true;
          this.resetOutage();
        }
        this.deliver(message);
      });
    };
    const closed = () => {
      if (this.socket === socket) this.failed(retry && !handshaken);
    };
    socket.onerror = closed;
    socket.onclose = closed;
  }

  private failed(retry: boolean): void {
    clearTimeout(this.connectTimer);
    this.releaseSocket();
    this.rejectRequests(new Error(t("ホストとの接続が切れました。", "Connection to host was lost.")));
    if (this.stopped) return;
    if (this.outageStartedAt === undefined) {
      this.outageStartedAt = Date.now();
      this.outageTimer = setTimeout(() => this.checkOutage(), UNRECOVERED_AFTER);
    }
    if (retry) this.retryFailures++;
    this.statusChanged("reconnecting");
    this.checkOutage();
    if (this.stopped) return;
    const delay = RETRY_DELAYS[Math.min(this.retryFailures, RETRY_DELAYS.length - 1)];
    this.reconnectTimer = setTimeout(() => this.open(true), delay);
  }

  private checkOutage(): void {
    if (this.outageReported || this.outageStartedAt === undefined || this.retryFailures < 3
      || Date.now() - this.outageStartedAt < UNRECOVERED_AFTER) return;
    this.outageReported = true;
    this.options.onUnrecoveredError?.(t(
      "ホストとの接続を復旧できません。再接続を続けています。",
      "Unable to restore host connection. Continuing to reconnect.",
    ));
  }

  private resetOutage(): void {
    clearTimeout(this.outageTimer);
    this.outageStartedAt = undefined;
    this.retryFailures = 0;
    this.outageReported = false;
  }

  private releaseSocket(): void {
    const socket = this.socket;
    this.socket = undefined;
    this.fragment = "";
    if (!socket) return;
    socket.onopen = socket.onclose = socket.onerror = socket.onmessage = null;
    socket.close();
  }

  private takeRequest(id: string): PendingRequest | undefined {
    const pending = this.requests.get(id);
    if (pending) {
      this.requests.delete(id);
      clearTimeout(pending.timer);
    }
    return pending;
  }

  private rejectRequests(error: Error): void {
    for (const id of this.requests.keys()) this.takeRequest(id)?.reject(error);
    this.subscriptions.clear();
  }

  private deliver(message: ControlMessage): void {
    const id = messageId(message);
    if (id) {
      const pending = this.requests.get(id);
      if (pending) {
        if (message.type === "error") {
          this.takeRequest(id)?.reject(new WireRequestError(message.code, message.message));
        } else {
          try {
            pending.options.onResponse?.(message);
            if (pending.options.accept?.(message) ?? true) this.takeRequest(id)?.resolve(message);
          } catch (error) {
            this.takeRequest(id)?.reject(error instanceof Error ? error : new Error(String(error)));
          }
        }
      }
      for (const listener of this.subscriptions.get(id) ?? []) listener(message);
    }
    this.options.onMessage?.(message);
  }

  private receive(data: string, deliver: (message: ControlMessage) => void): void {
    const lines = data.split("\n");
    for (const [index, line] of lines.entries()) {
      if (!line.trim() && !this.fragment) continue;
      // 完全なフレームを優先する。前の壊れた断片が次の正常なフレームを巻き込まないようにする。
      const standalone = decodeJSON(line);
      const standaloneMessage = normalizeWireMessage(standalone);
      if (standaloneMessage) {
        this.fragment = "";
        deliver(standaloneMessage);
        continue;
      }
      const joined = this.fragment + line;
      const value = this.fragment ? decodeJSON(joined) : standalone;
      this.fragment = "";
      const normalized = normalizeWireMessage(value);
      if (normalized) {
        deliver(normalized);
      } else if (value === undefined && index === lines.length - 1) {
        // 改行のある壊れた行は持ち越さない。
        if (joined.length <= MAX_FRAGMENT_LENGTH && joined.trimStart().startsWith("{")) this.fragment = joined;
      }
    }
  }
}

interface AccountUsageFetchOptions {
  v: number;
  timeoutMs?: number;
  apiCredentials?: ApiUsageCredentials;
  onResponse: (response: AccountUsageResponse, requestedScope?: AccountUsageScope) => void;
  onPending: (scopes: ReadonlySet<AccountUsageScope>) => void;
}

export async function fetchAccountUsage(
  client: Pick<WsClient, "request" | "makeId">,
  options: AccountUsageFetchOptions,
): Promise<void> {
  const { v, timeoutMs, apiCredentials, onPending, onResponse } = options;
  const credentials = apiCredentials ? { apiCredentials } : {};
  const request = async (scope?: AccountUsageScope) => {
    const reply = await client.request({
      type: "account_usage_request", v, id: client.makeId(),
      ...(scope === undefined ? { partial: true, ...credentials } : { scope, ...(scope === "api" ? credentials : {}) }),
    }, timeoutMs, { accept: (message) => message.type === "account_usage_response" });
    if (reply.type === "account_usage_response") onResponse(reply, scope);
    return reply.type === "account_usage_response" ? reply.pending : undefined;
  };
  onPending(new Set(ACCOUNT_USAGE_SCOPES));
  try {
    const scopes = new Set((await request())?.filter((scope) => ACCOUNT_USAGE_SCOPES.includes(scope)));
    if (scopes.size) onPending(new Set(scopes));
    const results = await Promise.allSettled([...scopes].map(async (scope) => {
      try {
        await request(scope);
      } finally {
        scopes.delete(scope);
        if (scopes.size) onPending(new Set(scopes));
      }
    }));
    const failure = results.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
  } finally {
    onPending(new Set());
  }
}
