type AgySettingModel = { modelId: string; name: string; supportedEfforts?: string[] };
type AgySettingMode = { modeId: string; name: string };

export type CodexTurnSettings = {
  sandbox?: "read-only" | "workspace-write";
  approvalPolicy?: "untrusted" | "on-request";
  collaborationMode?: "default" | "plan";
  effort?: "minimal" | "low" | "medium" | "high" | "xhigh";
};

export type CodexPermissionSnapshot = {
  type: "codex_confirmed_permissions"; v: number; session: string;
} & (
  | { state: "unconfirmed" | "disconnected" }
  | { state: "confirmed"; sandboxType?: "readOnly" | "workspaceWrite" | "dangerFullAccess" | "externalSandbox";
    approvalPolicy?: "untrusted" | "on-request" | "never" | "granular";
    profileKind?: "builtin" | "custom" | "tailiiStorageProtection" }
);

export type SessionSettingsWire =
  | CodexPermissionSnapshot
  | { type: "mode_get"; v: number; id: string; session: string }
  | { type: "mode_set"; v: number; id: string; session: string; mode: string }
  | { type: "mode_set_response"; v: number; id: string; mode: string }
  | { type: "agy_model_list_request"; v: number; id: string; session: string }
  | { type: "agy_model_list_response"; v: number; id: string; session: string; models: AgySettingModel[];
    currentModelId?: string; currentEffort?: string; currentModeId?: string; efforts?: string[]; modes?: AgySettingMode[] }
  | { type: "agy_mode_set_request"; v: number; id: string; session: string; modeId: string }
  | { type: "agy_effort_set_request"; v: number; id: string; session: string; effort: string }
  | { type: "agy_mode_set_response" | "agy_effort_set_response"; v: number; id: string; session: string; ok: boolean; error?: string };

export const sessionSettingsWireTypes = [
  "codex_confirmed_permissions", "mode_get", "mode_set", "mode_set_response", "agy_model_list_request",
  "agy_model_list_response", "agy_mode_set_request", "agy_effort_set_request", "agy_mode_set_response", "agy_effort_set_response",
] as const;

export function isSessionSettingsWireType(type: unknown): type is SessionSettingsWire["type"] {
  return (sessionSettingsWireTypes as readonly unknown[]).includes(type);
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function label(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256;
}

function labels(value: unknown): boolean {
  return Array.isArray(value) && value.length <= 100 && value.every(label);
}

function optional(value: unknown, valid: (value: unknown) => boolean = label): boolean {
  return value === undefined || valid(value);
}

export function isSessionSettingsWireMessage(value: Record<string, unknown>): boolean {
  if (value.type === "codex_confirmed_permissions") {
    return label(value.session) && (value.state === "unconfirmed" || value.state === "disconnected" || (
      value.state === "confirmed"
      && optional(value.sandboxType, item => ["readOnly", "workspaceWrite", "dangerFullAccess", "externalSandbox"].includes(item as string))
      && optional(value.approvalPolicy, item => ["untrusted", "on-request", "never", "granular"].includes(item as string))
      && optional(value.profileKind, item => ["builtin", "custom", "tailiiStorageProtection"].includes(item as string))
    ));
  }
  if (!label(value.id)) return false;
  if (value.type === "mode_set_response") return label(value.mode);
  if (!label(value.session)) return false;
  switch (value.type) {
    case "mode_get":
    case "agy_model_list_request":
      return true;
    case "mode_set":
      return label(value.mode);
    case "agy_mode_set_request":
      return label(value.modeId);
    case "agy_effort_set_request":
      return label(value.effort);
    case "agy_model_list_response":
      return Array.isArray(value.models) && value.models.length <= 100 && value.models.every(item => record(item)
        && label(item.modelId) && label(item.name) && optional(item.supportedEfforts, labels))
        && optional(value.currentModelId) && optional(value.currentEffort) && optional(value.currentModeId)
        && optional(value.efforts, labels)
        && optional(value.modes, modes => Array.isArray(modes) && modes.length <= 100
          && modes.every(mode => record(mode) && label(mode.modeId) && label(mode.name)));
    case "agy_mode_set_response":
    case "agy_effort_set_response":
      return typeof value.ok === "boolean" && (value.error === undefined || typeof value.error === "string");
    default:
      return false;
  }
}
