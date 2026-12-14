import { validApiAgentConfig, type ApiAgentConfig } from "./apiAgentWire";

export type HandoffPermissionMode = Exclude<ApiAgentConfig["permissionMode"], "auto">;

export interface ApiAgentHandoffEstimate {
  type: "api_agent_handoff_estimate_response"; v: number; id: string; ok: boolean;
  contextTokens?: number; estimatedUsd?: number; suggestedPermissionMode?: HandoffPermissionMode;
  blocked?: string; error?: string; supportsRouteGuard?: true;
}

export type ApiAgentHandoffMessage = ApiAgentHandoffEstimate
  | { type: "api_agent_handoff_estimate_request"; v: number; id: string; conversationId: string; cwd: string; model: string; verifyRouteGuard: true }
  | { type: "api_agent_handoff"; v: number; id: string; conversationId: string; cwd: string; name: string; config: ApiAgentConfig; webRouteGuard: true }
  | { type: "api_agent_handoff_result"; v: number; id: string; ok: boolean; session?: string; error?: string; message?: string }
  | { type: "api_agent_return"; v: number; id: string; session?: string; expectedConversationId: string }
  | { type: "api_agent_return_result"; v: number; id: string; ok: boolean; error?: string };

export const apiAgentHandoffTypes = ["api_agent_handoff_estimate_request", "api_agent_handoff_estimate_response",
  "api_agent_handoff", "api_agent_handoff_result", "api_agent_return", "api_agent_return_result"] as const satisfies readonly ApiAgentHandoffMessage["type"][];

export function isApiAgentHandoffType(value: unknown): value is ApiAgentHandoffMessage["type"] {
  return apiAgentHandoffTypes.some(type => type === value);
}

export function isHandoffConversationId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value) && value.length === 36;
}

function isSessionName(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value);
}

function validTarget(value: Record<string, unknown>): boolean {
  return isHandoffConversationId(value.conversationId) && typeof value.cwd === "string" && value.cwd.startsWith("/")
    && value.cwd.length <= 4096 && !/[\x00-\x1f\x7f]/.test(value.cwd);
}

export function isApiAgentHandoffMessage(value: Record<string, unknown>): boolean {
  if (typeof value.id !== "string" || value.id.length === 0) return false;
  const optionalText = (field: string) => value[field] === undefined || typeof value[field] === "string";
  switch (value.type) {
    case "api_agent_handoff_estimate_request":
      return validTarget(value) && value.verifyRouteGuard === true && typeof value.model === "string"
        && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(value.model);
    case "api_agent_handoff_estimate_response":
      return typeof value.ok === "boolean" && optionalText("blocked") && optionalText("error")
        && (value.supportsRouteGuard === undefined || value.supportsRouteGuard === true)
        && (value.suggestedPermissionMode === undefined || ["default", "acceptEdits", "plan", "dontAsk"].includes(value.suggestedPermissionMode as string))
        && (value.contextTokens === undefined || typeof value.contextTokens === "number" && Number.isSafeInteger(value.contextTokens) && value.contextTokens >= 0)
        && (value.estimatedUsd === undefined || typeof value.estimatedUsd === "number" && Number.isFinite(value.estimatedUsd) && value.estimatedUsd >= 0);
    case "api_agent_handoff":
      return validTarget(value) && isSessionName(value.name) && value.webRouteGuard === true
        && value.confirmTailiiBotProvider === undefined && validApiAgentConfig(value.config) && value.config.permissionMode !== "auto";
    case "api_agent_handoff_result":
      return typeof value.ok === "boolean" && optionalText("error") && optionalText("message")
        && (value.ok ? isSessionName(value.session) : value.session === undefined);
    case "api_agent_return":
      return (value.session === undefined || isSessionName(value.session)) && isHandoffConversationId(value.expectedConversationId);
    case "api_agent_return_result":
      return typeof value.ok === "boolean" && optionalText("error");
    default: return false;
  }
}
