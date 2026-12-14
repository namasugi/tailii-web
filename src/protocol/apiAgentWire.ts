import { t } from "../i18n/locale";

function localizedOption<const K extends string>(key: K, ja: string, en: string): readonly [K, string] {
  const pair = [key, ja] as unknown as [K, string];
  Object.defineProperty(pair, "1", {
    get: () => t(ja, en),
    enumerable: true,
  });
  return pair;
}

export const apiAgentModes = [
  localizedOption("default", "通常", "Default"),
  localizedOption("acceptEdits", "編集を自動許可", "Auto-accept edits"),
  localizedOption("plan", "プラン", "Plan"),
  localizedOption("dontAsk", "確認せず拒否", "Deny without asking"),
  localizedOption("auto", "自動", "Auto"),
] as const;
export const apiAgentEfforts = ["low", "medium", "high", "xhigh", "max"] as const;
export const apiAgentBudgetLimits = { turnUsd: 50, conversationUsd: 500, maxTurns: 200 } as const;

export interface ApiAgentBudget { turnUsd: number; conversationUsd: number; maxTurns: number }

/** ホスト側の取得元。API キー本体を扱うフィールドは持たない。 */
export type ApiAgentKeySource = { workspaceId?: string } & (
  | { mode: "automatic" }
  | { mode: "file"; path: string }
  | { mode: "environment"; environmentVariable: string });

export interface ApiAgentConfig {
  model: string;
  permissionMode: typeof apiAgentModes[number][0];
  budget: ApiAgentBudget;
  effort?: typeof apiAgentEfforts[number];
  keySource?: ApiAgentKeySource;
}

export type ApiAgentState = "idle" | "running" | "stopping";
export interface ApiAgentProgress {
  phase: "starting" | "thinking" | "responding" | "tool" | "approval" | "question";
  toolName?: string;
}

export interface ApiAgentUsage {
  totalUsd: number;
  turns: number;
  unconfirmedTurns: number;
  lastTurnUsd?: number;
}

export interface ApiAgentStatus {
  type: "api_agent_status"; v: number; session: string;
  state: ApiAgentState; model: string; budget: ApiAgentBudget; usage: ApiAgentUsage; queued: number;
  outcome?: string; error?: string; restoredTexts?: string[]; permissionMode?: ApiAgentConfig["permissionMode"];
  effort?: ApiAgentConfig["effort"]; progress?: ApiAgentProgress; sendNowAvailable?: boolean;
}

export interface ApiAgentPrepareStatus {
  type: "api_agent_prepare_response"; v: number; id: string;
  state: "ready" | "installing" | "failed"; phase?: string; version?: string; startedAtMs?: number; error?: string; message?: string;
}

export type ApiAgentWireMessage = ApiAgentStatus | ApiAgentPrepareStatus
  | { type: "api_agent_prepare_request"; v: number; id: string; start: boolean }
  | { type: "api_agent_configure"; v: number; id: string; session: string; config: ApiAgentConfig; expectedApiConversationId?: string }
  | { type: "api_agent_configure_result"; v: number; id: string; session: string; ok: boolean; error?: string }
  | { type: "pane_key_send"; v: number; id: string; session: string; key: "C-c"; expectedApiConversationId?: string }
  | { type: "pane_key_send_result"; v: number; id: string; ok: boolean; error: string | null }
  | { type: "chat_send_now"; v: number; id: string; session: string; expectedApiConversationId?: string }
  | { type: "chat_send_now_result"; v: number; id: string; status: "sent" | "nothing_queued" | "blocked" | "failed"; error?: string };

export const apiAgentWireTypes = ["api_agent_status", "api_agent_prepare_request", "api_agent_prepare_response",
  "api_agent_configure", "api_agent_configure_result", "pane_key_send", "pane_key_send_result", "chat_send_now",
  "chat_send_now_result"] as const satisfies readonly ApiAgentWireMessage["type"][];

export function isApiAgentWireType(type: unknown): type is ApiAgentWireMessage["type"] {
  return apiAgentWireTypes.some(candidate => candidate === type);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonnegative(value: unknown, max = Infinity): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max;
}

function count(value: unknown, max = Infinity): value is number {
  return nonnegative(value, max) && Number.isSafeInteger(value);
}

function budget(value: unknown): value is ApiAgentBudget {
  return record(value) && nonnegative(value.turnUsd, apiAgentBudgetLimits.turnUsd)
    && nonnegative(value.conversationUsd, apiAgentBudgetLimits.conversationUsd) && count(value.maxTurns, apiAgentBudgetLimits.maxTurns);
}

function usage(value: unknown): value is ApiAgentUsage {
  return record(value) && nonnegative(value.totalUsd) && count(value.turns) && count(value.unconfirmedTurns)
    && (value.lastTurnUsd === undefined || nonnegative(value.lastTurnUsd));
}

function optionalText(value: unknown): boolean { return value === undefined || typeof value === "string"; }

function permissionMode(value: unknown): value is ApiAgentConfig["permissionMode"] {
  return apiAgentModes.some(([mode]) => mode === value);
}

function effort(value: unknown): boolean { return value === undefined || apiAgentEfforts.some(level => level === value); }

function model(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(value);
}

function keySource(value: unknown): boolean {
  if (value === undefined) return true;
  if (!record(value) || value.apiKey !== undefined) return false;
  const validWorkspace = value.workspaceId === undefined
    || (typeof value.workspaceId === "string" && /^wrkspc_[A-Za-z0-9_-]{1,128}$/.test(value.workspaceId));
  if (!validWorkspace) return false;
  const matchesKeys = (field?: string) => Object.keys(value).every(key => key === "mode" || key === "workspaceId" || key === field);
  switch (value.mode) {
    case "automatic": return matchesKeys();
    case "file": return typeof value.path === "string" && /^(?:\/|~\/).+/.test(value.path)
      && value.path.length <= 4096 && !/[\x00-\x1f\x7f]/.test(value.path) && matchesKeys("path");
    case "environment": return typeof value.environmentVariable === "string" && /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(value.environmentVariable)
      && matchesKeys("environmentVariable");
    default: return false;
  }
}

export function validApiAgentConfig(value: unknown): value is ApiAgentConfig {
  return record(value) && model(value.model) && permissionMode(value.permissionMode) && budget(value.budget)
    && effort(value.effort) && keySource(value.keySource);
}

function progress(value: unknown): boolean {
  return value === undefined || (record(value)
    && ["starting", "thinking", "responding", "tool", "approval", "question"].some(phase => phase === value.phase)
    && (value.toolName === undefined || (typeof value.toolName === "string" && /^[A-Za-z0-9_.:-]{1,120}$/.test(value.toolName))));
}

export function isApiAgentWireMessage(value: Record<string, unknown>): boolean {
  if (value.type === "api_agent_status") {
    return typeof value.session === "string" && ["idle", "running", "stopping"].some(state => state === value.state)
      && model(value.model) && budget(value.budget) && usage(value.usage) && count(value.queued)
      && optionalText(value.outcome) && optionalText(value.error) && progress(value.progress)
      && (value.permissionMode === undefined || permissionMode(value.permissionMode)) && effort(value.effort)
      && (value.sendNowAvailable === undefined || typeof value.sendNowAvailable === "boolean")
      && (value.restoredTexts === undefined || (Array.isArray(value.restoredTexts) && value.restoredTexts.every(text => typeof text === "string")));
  }
  if (typeof value.id !== "string") return false;
  switch (value.type) {
    case "api_agent_prepare_request": return typeof value.start === "boolean";
    case "api_agent_prepare_response": return ["ready", "installing", "failed"].some(state => state === value.state)
      && [value.phase, value.version, value.error, value.message].every(optionalText)
      && (value.startedAtMs === undefined || count(value.startedAtMs));
    case "api_agent_configure": return typeof value.session === "string" && validApiAgentConfig(value.config) && optionalText(value.expectedApiConversationId);
    case "api_agent_configure_result": return typeof value.session === "string" && typeof value.ok === "boolean" && optionalText(value.error);
    case "pane_key_send": return typeof value.session === "string" && value.key === "C-c" && optionalText(value.expectedApiConversationId);
    case "pane_key_send_result": return typeof value.ok === "boolean" && (value.error === null || typeof value.error === "string");
    case "chat_send_now": return typeof value.session === "string" && optionalText(value.expectedApiConversationId);
    case "chat_send_now_result": return ["sent", "nothing_queued", "blocked", "failed"].some(status => status === value.status)
      && optionalText(value.error);
    default: return false;
  }
}
