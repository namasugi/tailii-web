export type DirectApiProvider = "claude" | "openai";

export interface DirectApiKeySource {
  mode: "automatic" | "file" | "environment" | "disabled";
  path?: string;
  environmentVariable?: string;
  workspaceId?: string;
}

export interface DirectApiImageOptions {
  quality: "low" | "medium" | "high" | "xhigh" | "max";
  size: string;
  format: "png" | "jpeg" | "webp";
  background: "opaque" | "transparent";
  count: number;
  complexity?: "low" | "medium" | "high";
}

export interface DirectApiAttachment {
  path: string;
  name: string;
}

export interface DirectApiHistoryTurn {
  prompt: string;
  context: string;
  attachments?: DirectApiAttachment[];
  response: string;
}

export interface DirectApiRequest {
  provider: DirectApiProvider;
  useHostApiKey: true;
  apiKey: "";
  keySource: DirectApiKeySource;
  model: string;
  prompt: string;
  context: string;
  budgetCents: number;
  attachments?: DirectApiAttachment[];
  history?: DirectApiHistoryTurn[];
  imageOptions?: DirectApiImageOptions;
}

export interface DirectApiImage {
  id: string;
  path: string;
  mime: "image/png" | "image/jpeg" | "image/webp";
  width: number;
  height: number;
  thumbnail: string;
}

export interface DirectApiResult {
  text: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  stopReason: string;
  images?: DirectApiImage[];
  usageUnavailable?: boolean;
}

interface Correlation { v: number; id: string }
export type DelegateExecutionKeySources = { claudeExecution?: DirectApiKeySource; openaiExecution?: DirectApiKeySource };
export type DirectApiOptions = Correlation & {
  type: "api_delegate_options_response";
  supported: boolean;
  supportsJobs?: boolean;
  supportsAttachments?: boolean;
  supportsHistory?: boolean;
  supportsOpenAI?: boolean;
  hostApiKeys?: { claude: boolean; openai: boolean; supportsKeySources?: boolean };
  jobHostApiKeys?: { claude: boolean; openai: boolean };
  claudeModels?: { models: { id: string; name: string; priceKnown: boolean }[]; error?: string };
};
export type DirectApiJobState = "running" | "succeeded" | "failed" | "cancelled" | "unknown";
export type DirectApiJobReply = Correlation & {
  type: "api_delegate_job_response";
  jobId: string;
  state: DirectApiJobState;
  result?: DirectApiResult;
  error?: string;
};
export type DirectApiFileKind = "image" | "pdf" | "text";
export type DirectApiUploadAction =
  | { action: "start"; bytes: number; kind: DirectApiFileKind }
  | { action: "chunk"; offset: number; data: string }
  | { action: "finish" | "cancel" };

export type DirectApiWire =
  | (Correlation & { type: "api_delegate_options_request"; includeJobs?: true; keySources?: DelegateExecutionKeySources;
      claudeModels?: { useHostApiKey: true; keySource: DirectApiKeySource } })
  | DirectApiOptions
  | (Correlation & { type: "api_delegate_job_request"; jobId: string } & (
      { action: "start"; request: DirectApiRequest } | { action: "status" | "cancel"; request?: never }
    ))
  | DirectApiJobReply
  | (Correlation & { type: "web_api_upload_request"; uploadId: string } & DirectApiUploadAction)
  | (Correlation & { type: "web_api_upload_response"; uploadId: string; path?: string });

export const directApiWireTypes = [
  "api_delegate_options_request", "api_delegate_options_response", "api_delegate_job_request", "api_delegate_job_response",
  "web_api_upload_request", "web_api_upload_response",
] as const;

export function isDirectApiWireType(value: unknown): value is DirectApiWire["type"] {
  return (directApiWireTypes as readonly unknown[]).includes(value);
}

export function plainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function string(value: unknown, max = 256): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}

export function isDirectId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
}

function optional(value: unknown, validation: (value: unknown) => boolean): boolean {
  return value === undefined || validation(value);
}

function nonnegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function boolean(value: unknown): value is boolean {
  return typeof value === "boolean";
}

function errorCode(value: unknown): boolean {
  return typeof value === "string" && /^[a-z][a-z0-9_-]{0,79}$/.test(value);
}

export function isDirectApiKeySource(value: unknown): value is DirectApiKeySource {
  if (!plainRecord(value) || !optional(value.workspaceId, id =>
    typeof id === "string" && /^wrkspc_[A-Za-z0-9_-]{1,128}$/.test(id))
    || Object.keys(value).some(key => !["mode", "path", "environmentVariable", "workspaceId"].includes(key))) return false;
  if (value.mode === "file") return value.environmentVariable === undefined && string(value.path, 4096)
    && /^(?:\/|~\/).+$/u.test(value.path) && !/[\u0000-\u001f\u007f]/u.test(value.path);
  if (value.mode === "environment") return value.path === undefined && typeof value.environmentVariable === "string"
    && /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(value.environmentVariable);
  return (value.mode === "automatic" || value.mode === "disabled") && value.path === undefined && value.environmentVariable === undefined;
}

function uploadPath(value: unknown): value is string {
  return string(value, 4096) && value.startsWith("/") && !value.slice(1).split("/").some(segment =>
    !segment || segment === "." || segment === ".." || /[\u0000-\u001f\u007f\\]/u.test(segment));
}

export function directUploadPath(value: unknown): value is string {
  return uploadPath(value) && /\/\.tailii\/uploads\/web-api-[0-9a-f]{32}\.(?:png|jpeg|webp|gif|pdf|txt)$/.test(value);
}

export function isDirectApiImage(value: unknown): value is DirectApiImage {
  if (!plainRecord(value) || !string(value.id, 96)
    || !/^api-image-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value.id)
    || !uploadPath(value.path) || !nonnegativeInteger(value.width) || !nonnegativeInteger(value.height)
    || value.width < 1 || value.width > 3840 || value.height < 1 || value.height > 3840
    || !["image/png", "image/jpeg", "image/webp"].includes(value.mime as string)
    || typeof value.thumbnail !== "string" || value.thumbnail.length > 2_000_000
    || (value.thumbnail && !/^[A-Za-z0-9+/]+={0,2}$/.test(value.thumbnail))) return false;
  const [tailii, jobs, hash, file] = value.path.split("/").slice(-4);
  return tailii === ".tailii" && jobs === "api-delegate-jobs" && !!hash && /^[0-9a-f]{64}$/.test(hash)
    && file === `${value.id}.${(value.mime as string).slice(6)}`;
}

export function isDirectApiResult(value: unknown): value is DirectApiResult {
  return plainRecord(value) && string(value.text, 2_000_000) && string(value.model) && string(value.stopReason)
    && nonnegativeInteger(value.inputTokens) && nonnegativeInteger(value.outputTokens)
    && typeof value.estimatedCostUsd === "number" && Number.isFinite(value.estimatedCostUsd) && value.estimatedCostUsd >= 0
    && optional(value.usageUnavailable, boolean)
    && optional(value.images, images => Array.isArray(images) && images.length <= 4 && images.every(isDirectApiImage)
      && images.reduce((bytes, image: DirectApiImage) => bytes + image.thumbnail.length, 0) <= 2_000_000);
}

function modelsResult(value: unknown): boolean {
  return plainRecord(value) && optional(value.error, errorCode) && Array.isArray(value.models)
    && value.models.length <= 1_000 && value.models.every(model => plainRecord(model) && string(model.id)
      && string(model.name, 1024) && boolean(model.priceKnown));
}

export function isDirectApiWireMessage(value: Record<string, unknown>): boolean {
  if (!string(value.id)) return false;
  switch (value.type) {
    case "api_delegate_options_request":
      return (value.includeJobs === undefined || value.includeJobs === true)
        && optional(value.keySources, sources => plainRecord(sources)
        && Object.keys(sources).every(field => ["claudeExecution", "openaiExecution"].includes(field))
        && Object.values(sources).every(isDirectApiKeySource))
        && optional(value.claudeModels, model => plainRecord(model) && model.useHostApiKey === true
          && isDirectApiKeySource(model.keySource) && Object.keys(model).length === 2);
    case "api_delegate_options_response":
      return boolean(value.supported) && ["supportsJobs", "supportsAttachments", "supportsHistory", "supportsOpenAI"]
        .every(field => optional(value[field], boolean)) && optional(value.hostApiKeys, keys => plainRecord(keys)
          && boolean(keys.claude) && boolean(keys.openai) && optional(keys.supportsKeySources, boolean))
        && optional(value.jobHostApiKeys, keys => plainRecord(keys) && boolean(keys.claude) && boolean(keys.openai))
        && optional(value.claudeModels, modelsResult);
    case "api_delegate_job_request":
      return isDirectId(value.jobId) && (value.action === "start"
        ? plainRecord(value.request) && value.request.apiKey === "" && value.request.useHostApiKey === true
          && isDirectApiKeySource(value.request.keySource)
        : (value.action === "status" || value.action === "cancel") && value.request === undefined);
    case "api_delegate_job_response":
      return isDirectId(value.jobId) && optional(value.error, errorCode)
        && (value.state === "succeeded" ? isDirectApiResult(value.result)
          : ["running", "failed", "cancelled", "unknown"].includes(value.state as string) && value.result === undefined);
    case "web_api_upload_request":
      return isDirectId(value.uploadId) && ["start", "chunk", "finish", "cancel"].includes(value.action as string);
    case "web_api_upload_response":
      return isDirectId(value.uploadId) && optional(value.path, directUploadPath);
    default:
      return false;
  }
}
