import { t } from "../i18n/locale";
import type {
  DirectApiAttachment, DirectApiFileKind, DirectApiHistoryTurn, DirectApiImageOptions, DirectApiJobState,
  DirectApiKeySource, DirectApiProvider, DirectApiRequest, DirectApiResult,
} from "../protocol/directApiWire";

const claudeModels = [
  ["claude-sonnet-5-5", "Claude Sonnet 5.5"],
  ["claude-haiku-5-5", "Claude Haiku 5.5"],
  ["claude-opus-5-5", "Claude Opus 5.5"],
  ["claude-fable-5-2", "Claude Fable 5.2"],
] as const;
const openAITextModels = [
  ["gpt-6.1-sol", "GPT-6.1 Sol"],
  ["gpt-6.1-terra", "GPT-6.1 Terra"],
  ["gpt-6-luna", "GPT-6 Luna"],
] as const;
const imageModels = [
  ["gpt-image-2.6-sunburst", "Image 2.6 Sunburst"],
  ["gpt-image-2.6-flare", "Image 2.6 Flare"],
  ["gpt-image-2.5-sunburst", "Image 2.5 Sunburst"],
  ["gpt-image-2.5-sunburst-2026-09-08", "Image 2.5 Sunburst · 2026-09-08"],
  ["gpt-image-2.5-flare", "Image 2.5 Flare"],
  ["gpt-image-2.5-flare-2026-09-08", "Image 2.5 Flare · 2026-09-08"],
  ["gpt-image-2", "Image 2"],
  ["gpt-image-2-2026-04-21", "Image 2 · 2026-04-21"],
  ["gpt-image-1.5", "Image 1.5"],
  ["gpt-image-1-mini", "Image 1 Mini"],
] as const;

export const directApiModelGroups = {
  claude: [{ name: "Claude Messages", models: claudeModels }],
  openai: [{ name: "OpenAI Responses", models: openAITextModels }, { name: "OpenAI Images", models: imageModels }],
};

export const directApiImageDefaults: DirectApiImageOptions = {
  size: "1024x1024", quality: "medium", background: "opaque", format: "png", count: 1,
};
export const directApiPrompts = {
  get text() { return t("依頼内容を入力", "Enter your request"); },
  get image() { return t("作りたい画像や編集内容を入力", "Describe the image to create or edit"); },
};

export const directApiLimits = { text: 120_000, attachments: 5, bytes: 20_000_000, image: 5_000_000,
  referenceImage: 15_000_000, history: 50 } as const;

export interface DirectApiSettings {
  provider: DirectApiProvider;
  model: string;
  budgetCents: number;
  imageOptions: DirectApiImageOptions;
  keySource: DirectApiKeySource;
}

export interface StoredApiAttachment extends DirectApiAttachment {
  kind: DirectApiFileKind;
  bytes?: number;
}

export interface DirectApiTurn {
  jobId: string;
  createdAt: number;
  topic: number;
  state: DirectApiJobState;
  prompt: string;
  model: string;
  attachments: StoredApiAttachment[];
  result?: DirectApiResult;
  error?: string;
}

export interface DirectApiConversation {
  id: string;
  title: string;
  sourceTitle?: string;
  updatedAt: number;
  settings: DirectApiSettings;
  topic: number;
  turns: DirectApiTurn[];
}

export function directApiSettings(provider: DirectApiProvider): DirectApiSettings {
  return { provider, model: "", budgetCents: 5, imageOptions: { ...directApiImageDefaults }, keySource: { mode: "automatic" } };
}

export function isDirectImageModel(model: string): boolean {
  return imageModels.some(([id]) => id === model);
}

export function directImageSizes(model: string): string[] {
  const standard = ["1024x1024", "1536x1024", "1024x1536"];
  return model.startsWith("gpt-image-1") ? standard : [...standard, "2048x2048", "3072x2048", "2048x3072", "3840x2160", "2160x3840"];
}

export function directImageQualities(model: string): DirectApiImageOptions["quality"][] {
  return /^gpt-image-2\.[56]-/.test(model) ? ["low", "medium", "high", "xhigh", "max"] : ["low", "medium", "high"];
}

export function normalizeDirectImageOptions(options: DirectApiImageOptions, model: string): DirectApiImageOptions {
  const { complexity, ...rest } = options;
  return {
    ...rest,
    quality: directImageQualities(model).includes(options.quality) ? options.quality : "high",
    size: directImageSizes(model).includes(options.size) ? options.size : directApiImageDefaults.size,
    ...(model.startsWith("gpt-image-2.6-") && complexity ? { complexity } : {}),
  };
}

export function directJobId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function directApiModelName(model: string): string {
  return [...claudeModels, ...openAITextModels, ...imageModels].find(([id]) => id === model)?.[1] ?? model;
}

function attachmentReference({ path, name }: StoredApiAttachment): DirectApiAttachment {
  return { path, name };
}

export function directApiHistory(conversation: DirectApiConversation, images: boolean): DirectApiHistoryTurn[] {
  return conversation.turns.filter(turn => turn.topic === conversation.topic && turn.state === "succeeded"
    && !!turn.result?.text.trim()).map(turn => ({
    prompt: turn.prompt,
    context: "",
    attachments: images ? undefined : turn.attachments.map(attachmentReference),
    response: turn.result!.text,
  }));
}

export function directApiRequest(
  conversation: DirectApiConversation, settings: DirectApiSettings, prompt: string, attachments: StoredApiAttachment[],
): DirectApiRequest {
  const images = isDirectImageModel(settings.model);
  return {
    useHostApiKey: true, apiKey: "", keySource: settings.keySource, provider: settings.provider,
    model: settings.model, budgetCents: settings.budgetCents, prompt, context: "",
    attachments: attachments.map(attachmentReference), history: directApiHistory(conversation, images),
    ...(images ? { imageOptions: normalizeDirectImageOptions(settings.imageOptions, settings.model) } : {}),
  };
}

export function directApiAttachmentError(
  settings: DirectApiSettings, input: { kind: DirectApiFileKind; bytes?: number }[], conversation: DirectApiConversation, prompt: string,
): string | undefined {
  const images = isDirectImageModel(settings.model);
  const history = conversation.turns.filter(turn => turn.topic === conversation.topic && turn.state === "succeeded");
  const attachments = images ? input : [...input, ...history.flatMap(turn => turn.attachments)];
  const imageLimit = images ? directApiLimits.referenceImage : directApiLimits.image;
  const textBytes = (value: string) => new TextEncoder().encode(value).length;
  if (input.length > directApiLimits.attachments) return t("添付できるファイルは1回につき5件までです。", "You can attach up to 5 files at a time.");
  if (images && input.some(file => file.kind === "pdf")) return t("画像生成・編集で使える添付は画像とUTF-8テキストです。", "Image generation and editing only accept image and UTF-8 text attachments.");
  if (attachments.some(file => file.kind === "image" && (file.bytes ?? 0) > imageLimit)) {
    const limitMb = images ? "15" : "5";
    return t(`画像1枚の上限は${limitMb}MBです。`, `Each image can be up to ${limitMb} MB.`);
  }
  if (attachments.reduce((sum, file) => sum + (file.bytes ?? 0), 0) > directApiLimits.bytes) {
    return t("APIへ送る添付は合計20MBまでです。", "Attachments sent to the API can total up to 20 MB.");
  }
  if (history.length > directApiLimits.history) return t("過去の履歴が50往復を超えました。新しい話題を始めてください。", "History has exceeded 50 turns. Please start a new topic.");
  const textSize = textBytes(prompt) + history.reduce((sum, turn) => sum + textBytes(turn.prompt)
    + textBytes(turn.result?.text ?? ""), 0) + attachments.reduce((sum, file) => sum + (file.kind === "text" ? file.bytes ?? 0 : 0), 0);
  if (textSize > directApiLimits.text || (images && [prompt, ...history.flatMap(turn => [turn.prompt, turn.result?.text ?? ""])]
    .join("\n").length > 32_000)) {
    return t(
      "依頼と参照資料の本文が長すぎます。添付を減らすか、新しい話題を始めてください。",
      "The prompt and reference text are too long. Remove some attachments or start a new topic.",
    );
  }
}

export function directApiUsage(turns: readonly DirectApiTurn[]): { cost: number; unknown: number; confirmed: number } {
  let cost = 0;
  let unknown = 0;
  let confirmed = 0;
  for (const turn of turns) {
    if (turn.result && !turn.result.usageUnavailable) {
      cost += turn.result.estimatedCostUsd;
      confirmed++;
    } else if (turn.state !== "running" && turn.error !== "not_sent") unknown++;
  }
  return { cost, unknown, confirmed };
}

export function directApiCost(value: number): string {
  return value > 0 && value < 0.0001 ? "< $0.0001" : new Intl.NumberFormat("en-US", {
    style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 4,
  }).format(value);
}

const apiErrors: Record<string, readonly [string, string]> = {
  auth_failed: ["APIの認証に失敗しました。取得元とモデルへのアクセス権を確認してください。", "API authentication failed. Check the key source and model access permissions."],
  host_key_unavailable: ["指定した取得元からAPIキーを取得できませんでした。", "Could not retrieve an API key from the specified source."],
  invalid_key: ["ホストのAPIキーを確認してください。", "Please check the API key on the host."],
  unsupported_model: ["選択したモデルを利用できませんでした。", "The selected model is not available."],
  quota_exhausted: ["APIのクレジットまたは組織の利用枠に達しました。", "API credits or organization quota has been exhausted."],
  rate_limited: ["APIが一時的に利用を制限しています。", "The API is temporarily rate-limiting requests."],
  budget_exceeded: ["この依頼は1回の概算予算に収まりません。", "This request exceeds the estimated per-request budget."],
  request_too_large: ["依頼文・添付・会話履歴が上限を超えています。", "The prompt, attachments, and history exceed the size limit."],
  attachment_unavailable: ["ホストに添付の原本がありません。添付し直してください。", "The original attachment is missing on the host. Please attach it again."],
  unsupported_attachment: ["選択した添付形式に対応していません。", "The selected attachment format is not supported."],
  attachments_too_large: ["添付がサイズの上限を超えています。", "Attachments exceed the maximum size limit."],
  invalid_options: ["このモデルでは指定した画像設定を使えません。", "The specified image options are not supported by this model."],
  blocked: ["プロバイダーがこの依頼を拒否しました。", "The provider blocked this request."],
  invalid_request: ["APIが依頼内容を受け付けませんでした。", "The API rejected the request."],
  invalid_response: ["APIの応答を確認できませんでした。", "Could not verify the API response."],
  timeout: ["APIの応答が時間内に届きませんでした。", "The API response timed out."],
  unavailable: ["APIに接続できませんでした。", "Could not connect to the API."],
  hub_unavailable: ["ホストの実行サービスに接続できませんでした。", "Could not connect to the host execution service."],
  job_storage_unavailable: ["ホストで実行記録を保存または読み込めませんでした。", "Could not save or load execution records on the host."],
  busy: ["ホストのAPI実行枠が使用中です。", "The host API execution slot is busy."],
  request_limit: ["ホストのAPI実行記録が上限に達しました。", "The host API execution record limit has been reached."],
  outcome_unknown: ["ホストでこの依頼の結果を確認できませんでした。", "Could not verify the outcome of this request on the host."],
  not_sent: ["接続が変わったため送信を開始しませんでした。", "Request was not sent because the connection changed."],
};

export function directApiError(code: string | undefined): string {
  if (code && Object.hasOwn(apiErrors, code)) {
    const pair = apiErrors[code]!;
    return t(pair[0], pair[1]);
  }
  return t("APIの実行に失敗しました。", "API execution failed.");
}
