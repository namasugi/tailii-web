import {
  directApiAttachmentError, directApiRequest, directApiSettings, directJobId, isDirectImageModel,
  type DirectApiConversation, type DirectApiSettings, type DirectApiTurn, type StoredApiAttachment,
} from "../domain/directApi";
import { t } from "../i18n/locale";
import {
  isDirectApiKeySource, type DirectApiImage, type DirectApiJobReply, type DirectApiKeySource, type DirectApiOptions,
  type DirectApiProvider, type DirectApiRequest,
} from "../protocol/directApiWire";
import { WireRequestError, type WsClient } from "../protocol/wsClient";
import { createDirectApiArchive, directApiPartition, type DirectApiArchive } from "./directApiArchive";
import { directApiUpload, fetchDirectApiImage, type DirectApiLocalFile } from "./directApiFiles";

export type DirectApiInput = DirectApiLocalFile | StoredApiAttachment;
export interface DirectApiSnapshot {
  conversations: DirectApiConversation[];
  available: boolean;
  loading: boolean;
  error?: string;
  statusNotice?: string;
}
type Connection = { client?: WsClient; v: number; controller: AbortController; jobs?: Promise<boolean>;
  failedChecks: number; missedStatuses: number };
type Endpoint = {
  name: string;
  demo: boolean;
  partition: Promise<string>;
  connection: Connection;
  snapshot: DirectApiSnapshot;
  revision: number;
  submitting: boolean;
  activeJobs: Set<string>;
  stopping: Set<string>;
  timer?: ReturnType<typeof setTimeout>;
  polling: boolean;
  attempts: number;
};

const pollDelays = [2500, 5000, 10_000, 20_000] as const;
const unknownGraceMs = 30_000;
const maxCapabilityChecks = 3;
const maxMissedStatuses = 5;

function storageError(): string {
  return t("このブラウザーでAPIの履歴を保存または読み込めませんでした。", "Could not save or load API history in this browser.");
}
function offlineError(): string {
  return t("ホストに接続するとAPIを利用できます。", "Connect to the host to use the API.");
}
function unsupportedError(): string {
  return t("このホストは結果を復元できるAPI実行に対応していません。", "This host does not support recoverable API jobs.");
}
function conflictingError(): string {
  return t("別の画面でこの会話が更新されました。履歴を開き直してください。", "This conversation was updated in another view. Please reopen the history.");
}

class DirectApiConflictError extends Error {
  constructor() {
    super(conflictingError());
  }
}

export function newDirectApiConversation(provider: DirectApiProvider, sourceTitle?: string): DirectApiConversation {
  return { id: directJobId(), title: "", sourceTitle, updatedAt: Date.now(), settings: directApiSettings(provider), topic: 0, turns: [] };
}

export function createDirectApiStore(
  publish: (snapshot: DirectApiSnapshot) => void,
  archive: DirectApiArchive = createDirectApiArchive(),
  partition = directApiPartition,
) {
  let current: Endpoint | undefined;

  function updateSnapshot(scope: Endpoint, patch: Partial<DirectApiSnapshot>) {
    scope.snapshot = { ...scope.snapshot, ...patch };
    if (current === scope) publish(scope.snapshot);
  }

  async function refresh(scope: Endpoint): Promise<void> {
    const revision = ++scope.revision;
    try {
      const conversations = await archive.list(await scope.partition);
      if (revision === scope.revision) updateSnapshot(scope, { conversations, loading: false, error: undefined });
    } catch {
      if (revision === scope.revision) updateSnapshot(scope, { loading: false, error: storageError() });
    }
  }

  async function load(scope: Endpoint) {
    await refresh(scope);
    schedule(scope, 0);
  }

  function configure(endpoint: string, demo: boolean, client: WsClient | undefined, v: number) {
    if (current?.name !== endpoint || current.demo !== demo) {
      dispose();
      const next: Endpoint = {
        name: endpoint, demo, partition: partition(endpoint),
        connection: { client, v, controller: new AbortController(), failedChecks: 0, missedStatuses: 0 },
        snapshot: { conversations: [], available: demo || !!client, loading: true }, revision: 0,
        submitting: false, activeJobs: new Set(), stopping: new Set(), polling: false, attempts: 0,
      };
      current = next;
      publish(next.snapshot);
      void load(next);
    } else if (current.connection.client !== client || current.connection.v !== v) {
      current.connection.controller.abort();
      current.connection = { client, v, controller: new AbortController(), failedChecks: 0, missedStatuses: 0 };
      updateSnapshot(current, { available: demo || !!client, statusNotice: undefined });
      schedule(current, 0);
    }
  }

  function dispose() {
    if (!current) return;
    clearTimeout(current.timer);
    current.connection.controller.abort();
    current = undefined;
  }

  function connection() {
    const scope = current;
    if (!scope || (!scope.demo && !scope.connection.client)) throw new Error(offlineError());
    return { scope, channel: scope.connection };
  }

  function sameConnection(scope: Endpoint, channel: Connection) {
    return scope === current && channel === scope.connection && !channel.controller.signal.aborted;
  }

  async function requestOptions(
    scope: Endpoint, channel: Connection, provider?: DirectApiProvider, source?: DirectApiKeySource, listModels = false,
  ): Promise<DirectApiOptions> {
    if (scope.demo) return { type: "api_delegate_options_response", v: 1, id: "demo", supported: true, supportsJobs: true,
      supportsOpenAI: true, supportsAttachments: true, supportsHistory: true, hostApiKeys: { claude: true, openai: true, supportsKeySources: true } };
    const { client, v } = channel;
    if (!client) throw new Error(offlineError());
    const keySources = source && provider ? { [provider === "claude" ? "claudeExecution" : "openaiExecution"]: source } : undefined;
    try {
      const reply = await client.request({ type: "api_delegate_options_request", id: client.makeId(), v, includeJobs: true, keySources,
        ...(listModels && source ? { claudeModels: { useHostApiKey: true, keySource: source } } : {}),
      }, listModels ? 30_000 : 10_000, { accept: message => message.type === "api_delegate_options_response" });
      if (!sameConnection(scope, channel)) throw new Error(offlineError());
      if (reply.type === "api_delegate_options_response") return reply;
    } catch (error) {
      if (error instanceof WireRequestError && ["unknown-type", "unknown_type", "unsupported", "unsupported_message"].includes(error.code)) {
        throw new Error(unsupportedError());
      }
      if (!sameConnection(scope, channel)) throw new Error(offlineError());
    }
    throw new Error(t("ホストのAPI実行情報を取得できませんでした。", "Could not fetch host API execution capabilities."));
  }

  async function options(provider: DirectApiProvider, source: DirectApiKeySource, listModels = false): Promise<DirectApiOptions> {
    if (!isDirectApiKeySource(source)) throw new Error(t("APIキーの取得元を確認してください。", "Please check the API key source."));
    const { scope, channel } = connection();
    const reply = await requestOptions(scope, channel, provider, source, listModels);
    if (!reply.supported || !reply.supportsJobs || (provider === "openai" && !reply.supportsOpenAI)) throw new Error(unsupportedError());
    channel.jobs = Promise.resolve(true);
    channel.failedChecks = 0;
    return reply;
  }

  function availableKey(reply: DirectApiOptions, provider: DirectApiProvider, source: DirectApiKeySource): boolean {
    return source.mode !== "disabled" && (reply.jobHostApiKeys ?? reply.hostApiKeys)?.[provider] === true
      && (source.mode === "automatic" || !!reply.hostApiKeys?.supportsKeySources);
  }

  async function write(scope: Endpoint, id: string, operation: (previous: DirectApiConversation | undefined) => DirectApiConversation) {
    try { return await archive.update(await scope.partition, id, operation); }
    catch (error) {
      if (error instanceof DirectApiConflictError) throw error;
      const errMsg = storageError();
      updateSnapshot(scope, { error: errMsg });
      throw new Error(errMsg);
    }
  }

  function requireUnchanged(previous: DirectApiConversation | undefined, conversation: DirectApiConversation) {
    if (!previous && !conversation.turns.length) return;
    if (!previous || previous.turns.at(-1)?.jobId !== conversation.turns.at(-1)?.jobId
      || previous.topic !== conversation.topic || previous.turns.some(turn => turn.state === "running")) throw new DirectApiConflictError();
  }

  async function updateJob(scope: Endpoint, conversationId: string, jobId: string,
    reply: Pick<DirectApiJobReply, "state" | "result" | "error">, manual = false) {
    if (reply.state === "unknown" && reply.error === "hub_unavailable") return;
    if (reply.state === "running" && !manual) return;
    await write(scope, conversationId, previous => {
      if (!previous) throw new DirectApiConflictError();
      const turns = previous.turns.map(turn => {
        if (turn.jobId !== jobId || (turn.state !== "running" && turn.state !== "unknown")) return turn;
        if (reply.state === "unknown" && Date.now() - turn.createdAt < unknownGraceMs) return turn;
        if (reply.result && reply.result.model !== turn.model) return { ...turn, state: "unknown" as const, error: "invalid_response" };
        return { ...turn, state: reply.state, result: reply.result, error: reply.error };
      });
      return { ...previous, turns };
    });
    await refresh(scope);
  }

  async function sendJob(scope: Endpoint, channel: Connection, conversation: DirectApiConversation,
    jobId: string, action: "start" | "status" | "cancel", request?: DirectApiRequest, manual = false) {
    if (!sameConnection(scope, channel)) return;
    const { client, v } = channel;
    if (!client) return;
    const fields = { type: "api_delegate_job_request" as const, id: client.makeId(), v, jobId };
    const reply = await client.request(action === "start" && request ? { ...fields, action, request }
      : { ...fields, action: action === "cancel" ? "cancel" : "status" },
    15_000, { accept: message => message.type === "api_delegate_job_response" && message.jobId === jobId });
    if (reply.type === "api_delegate_job_response") {
      await updateJob(scope, conversation.id, jobId, reply, manual);
      return reply;
    }
  }

  function running(scope: Endpoint) {
    return scope.snapshot.conversations.flatMap(conversation => conversation.turns.filter(turn => turn.state === "running")
      .map(turn => ({ conversation, turn })));
  }

  function schedule(scope: Endpoint, delay?: number) {
    clearTimeout(scope.timer);
    if (scope !== current || scope.polling || (!scope.demo && !scope.connection.client) || !running(scope).length
      || scope.connection.failedChecks >= maxCapabilityChecks || scope.connection.missedStatuses >= maxMissedStatuses) return;
    const wait = delay ?? pollDelays[Math.min(scope.attempts++, pollDelays.length - 1)]!;
    scope.timer = setTimeout(() => { void poll(scope); }, wait);
  }

  async function supportsJobs(scope: Endpoint, channel: Connection): Promise<boolean> {
    channel.jobs ??= requestOptions(scope, channel).then(reply => reply.supported && reply.supportsJobs === true).catch(() => false);
    const supported = await channel.jobs;
    if (supported) {
      channel.failedChecks = 0;
      if (scope.snapshot.statusNotice) updateSnapshot(scope, { statusNotice: undefined });
    } else {
      channel.jobs = undefined;
      channel.failedChecks++;
      if (channel.failedChecks >= maxCapabilityChecks && sameConnection(scope, channel)) {
        updateSnapshot(scope, {
          statusNotice: t(
            "このホストで結果を照会できません。復旧後に「状態を確認」を選べます。",
            'Cannot query results on this host. You can select "Check status" once restored.',
          ),
        });
      }
    }
    return supported;
  }

  async function poll(scope: Endpoint) {
    if (scope !== current || scope.polling) return;
    scope.polling = true;
    const channel = scope.connection;
    try {
      if (!scope.demo) {
        if (!channel.client || !await supportsJobs(scope, channel)) return;
      }
      const pending = running(scope);
      let attempted = false;
      let hostAnswered = false;
      for (const { conversation, turn } of pending) {
        if (!sameConnection(scope, channel)) break;
        if (scope.activeJobs.has(turn.jobId) || scope.stopping.has(turn.jobId)) continue;
        attempted = true;
        try {
          if (scope.demo) await updateJob(scope, conversation.id, turn.jobId, demoResult(turn, conversation.settings));
          else {
            const reply = await sendJob(scope, channel, conversation, turn.jobId, "status");
            hostAnswered ||= !!reply && reply.error !== "hub_unavailable";
          }
        } catch { /* 受信できなければ、次も照会だけを行う。 */ }
      }
      if (!scope.demo && attempted && sameConnection(scope, channel)) {
        channel.missedStatuses = hostAnswered ? 0 : channel.missedStatuses + 1;
        if (channel.missedStatuses >= maxMissedStatuses) {
          updateSnapshot(scope, {
            statusNotice: t(
              "ホストから結果照会の応答がありません。「状態を確認」から照会し直せます。",
              'No status response from the host. You can retry with "Check status".',
            ),
          });
        }
      }
    } finally {
      scope.polling = false;
      schedule(scope, channel === scope.connection ? undefined : 0);
    }
  }

  async function submit(conversation: DirectApiConversation, settings: DirectApiSettings, input: string, files: DirectApiInput[]) {
    const { scope, channel } = connection();
    const prompt = input.trim();
    if (scope.submitting || conversation.turns.some(turn => turn.state === "running")) {
      throw new Error(t("APIの応答を確認中です。", "Waiting for API response."));
    }
    if (!settings.model || !prompt) {
      throw new Error(t("モデルと依頼文を入力してください。", "Please choose a model and enter a prompt."));
    }
    if (!isDirectApiKeySource(settings.keySource) || settings.keySource.mode === "disabled") {
      throw new Error(t("APIキーの取得元を確認してください。", "Please check the API key source."));
    }
    const validation = directApiAttachmentError(settings, files, conversation, prompt);
    if (validation) throw new Error(validation);
    scope.submitting = true;
    try {
      const reply = await options(settings.provider, settings.keySource);
      if (!sameConnection(scope, channel)) throw new Error(offlineError());
      if (!availableKey(reply, settings.provider, settings.keySource)) {
        throw new Error(t("指定した取得元からAPIキーを取得できませんでした。", "Could not retrieve an API key from the specified source."));
      }
      if ((files.length || conversation.turns.some(turn => turn.attachments.length)) && !reply.supportsAttachments) {
        throw new Error(t("このホストはAPIへの添付に対応していません。", "This host does not support API attachments."));
      }
      if (conversation.turns.some(turn => turn.topic === conversation.topic && turn.state === "succeeded") && !reply.supportsHistory) {
        throw new Error(t("このホストはAPI会話の続きに対応していません。", "This host does not support multi-turn API conversations."));
      }
      const upload = channel.client ? directApiUpload(channel.client, channel.v) : undefined;
      const attachments: StoredApiAttachment[] = [];
      for (const file of files) {
        if ("file" in file) {
          attachments.push(upload ? await upload(file, channel.controller.signal)
            : { path: "", kind: file.kind, name: file.name, bytes: file.bytes });
        } else attachments.push(file);
      }
      if (!sameConnection(scope, channel)) throw new Error(offlineError());
      const jobId = directJobId();
      scope.activeJobs.add(jobId);
      try {
        const turn: DirectApiTurn = { jobId, createdAt: Date.now(), topic: conversation.topic,
          model: settings.model, state: "running", prompt, attachments };
        const saved = await write(scope, conversation.id, previous => {
          requireUnchanged(previous, conversation);
          const base = previous ?? conversation;
          return { ...base, settings, title: base.title || Array.from(prompt.replace(/\s+/gu, " ")).slice(0, 64).join(""),
            updatedAt: turn.createdAt, turns: [...base.turns, turn] };
        });
        if (!sameConnection(scope, channel)) {
          await updateJob(scope, saved.id, jobId, { state: "failed", error: "not_sent" });
          throw new Error(offlineError());
        }
        if (!scope.demo) {
          const request = directApiRequest(conversation, settings, prompt, attachments);
          void sendJob(scope, channel, saved, jobId, "start", request).catch(() => {
            // 返信を失っても start は一度だけ。以後は保存したIDで結果を照会する。
          }).finally(() => {
            scope.activeJobs.delete(jobId);
            schedule(scope, 0);
          });
        } else scope.activeJobs.delete(jobId);
        await refresh(scope);
        scope.attempts = 0;
        channel.missedStatuses = 0;
        schedule(scope);
        return saved.id;
      } catch (error) {
        scope.activeJobs.delete(jobId);
        await refresh(scope);
        throw error;
      }
    } finally {
      scope.submitting = false;
    }
  }

  async function cancel(conversation: DirectApiConversation, turn: DirectApiTurn): Promise<void> {
    const { scope, channel } = connection();
    if (turn.state !== "running" || scope.stopping.has(turn.jobId)) return;
    scope.stopping.add(turn.jobId);
    try {
      if (scope.demo) await updateJob(scope, conversation.id, turn.jobId, { state: "cancelled" });
      else await sendJob(scope, channel, conversation, turn.jobId, "cancel");
    } catch {
      throw new Error(t("停止の結果を確認できませんでした。接続後に状態を照会します。", "Could not verify cancellation. Status will be checked once reconnected."));
    } finally {
      scope.stopping.delete(turn.jobId);
      schedule(scope, 0);
    }
  }

  async function newTopic(conversation: DirectApiConversation) {
    const scope = current;
    if (!scope || scope.submitting) return;
    await write(scope, conversation.id, previous => {
      requireUnchanged(previous, conversation);
      return { ...(previous ?? conversation), topic: conversation.topic + 1, updatedAt: Date.now() };
    });
    await refresh(scope);
  }

  async function removeConversation(conversation: DirectApiConversation) {
    const scope = current;
    if (!scope || scope.submitting) {
      throw new Error(t("送信の準備が終わってから履歴を削除してください。", "Wait until submission preparation finishes before deleting history."));
    }
    let removed: boolean;
    try {
      removed = await archive.remove(await scope.partition, conversation.id, previous => !previous.turns.some(turn => turn.state === "running")
        && previous.turns.at(-1)?.jobId === conversation.turns.at(-1)?.jobId);
    } catch {
      throw new Error(t("このブラウザーのAPI履歴を削除できませんでした。", "Could not delete API history from this browser."));
    }
    await refresh(scope);
    if (!removed) {
      throw new Error(t("API会話の状態が変わりました。処理が終了してから履歴を削除してください。", "Conversation state changed. Wait until processing completes before deleting history."));
    }
  }

  async function original(image: DirectApiImage, signal: AbortSignal): Promise<Blob> {
    const { scope, channel } = connection();
    if (scope.demo) return demoImage(image);
    if (!channel.client) throw new Error(offlineError());
    return fetchDirectApiImage(channel.client, channel.v, image, AbortSignal.any([signal, channel.controller.signal]));
  }

  async function checkStatus(conversation?: DirectApiConversation, turn?: DirectApiTurn) {
    if (!current) return;
    clearTimeout(current.timer);
    current.attempts = 0;
    const scope = current;
    const channel = scope.connection;
    channel.failedChecks = 0;
    channel.missedStatuses = 0;
    if (conversation && turn && !scope.demo) {
      if (!channel.client) throw new Error(offlineError());
      if (!await supportsJobs(scope, channel)) {
        throw new Error(t("このホストでAPIの結果を照会できませんでした。", "Could not query API results on this host."));
      }
      try {
        const reply = await sendJob(scope, channel, conversation, turn.jobId, "status", undefined, true);
        if (!reply || reply.error === "hub_unavailable") throw new Error();
      }
      catch { throw new Error(t("APIの結果を照会できませんでした。", "Could not query API results.")); }
    }
    await refresh(scope);
    schedule(scope, 0);
  }

  return { configure, dispose, options, availableKey, submit, cancel, original, newTopic, checkStatus, removeConversation };
}

export type DirectApiStore = ReturnType<typeof createDirectApiStore>;

function demoResult(turn: DirectApiTurn, settings: DirectApiSettings): Pick<DirectApiJobReply, "state" | "result"> {
  const isImage = isDirectImageModel(turn.model);
  const ids = Array.from({ length: settings.imageOptions.count }, (_, index) => {
    const hex = turn.jobId.slice(0, -1) + index;
    return "api-image-" + [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
  });
  const mime = `image/${settings.imageOptions.format}` as DirectApiImage["mime"];
  const promptSnippet = Array.from(turn.prompt).slice(0, 100).join("");
  return { state: "succeeded", result: { model: turn.model, text: isImage
    ? t("デモ画像ができました。原本を表示して保存できます。", "Demo image ready. You can view and save the original.")
    : t(
      `デモ応答\n\n「${promptSnippet}」を受け取りました。続けて依頼を送ることもできます。`,
      `Demo response\n\nReceived "${promptSnippet}". You can continue sending follow-up requests.`,
    ),
  inputTokens: 27, outputTokens: 61, estimatedCostUsd: 0, usageUnavailable: true, stopReason: "end_turn",
  images: isImage ? ids.map(id => ({ id, path: `/demo/.tailii/api-delegate-jobs/${turn.jobId.repeat(2)}/${id}.${settings.imageOptions.format}`,
    mime, width: 800, height: 480, thumbnail: "" })) : undefined } };
}

function demoImage(image: DirectApiImage): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext("2d")!;
  const gradient = context.createLinearGradient(0, 0, canvas.width, canvas.height);
  gradient.addColorStop(0, "#172b45");
  gradient.addColorStop(1, "#c6744f");
  context.fillStyle = gradient;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = "#fbc994";
  context.beginPath();
  context.arc(canvas.width * .7, canvas.height * .4, 78, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = "#0a1728";
  context.beginPath();
  context.moveTo(0, canvas.height);
  context.lineTo(canvas.width * .4, canvas.height * .26);
  context.lineTo(canvas.width * .66, canvas.height * .78);
  context.lineTo(canvas.width * .83, canvas.height * .56);
  context.lineTo(canvas.width, canvas.height);
  context.fill();
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error(t("デモ画像を作れませんでした。", "Could not generate demo image."))), image.mime));
}
