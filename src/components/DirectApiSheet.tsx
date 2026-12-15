import { createEffect, createMemo, createSignal, onSettled } from "solid-js";
import { For, Show } from "@solidjs/web";
import {
  directApiAttachmentError, directApiCost, directApiError, directApiHistory, directApiModelGroups, directApiModelName,
  directApiSettings, directApiUsage, directImageQualities, directImageSizes, isDirectImageModel,
  normalizeDirectImageOptions, type DirectApiConversation, type DirectApiSettings, type DirectApiTurn,
} from "../domain/directApi";
import { intlLocale, t } from "../i18n/locale";
import { elementOrigin } from "../motion/origin";
import {
  isDirectApiKeySource, type DirectApiImage, type DirectApiImageOptions, type DirectApiKeySource,
  type DirectApiOptions, type DirectApiProvider,
} from "../protocol/directApiWire";
import { directApiThumbnail, identifyDirectApiFile } from "../stores/directApiFiles";
import {
  newDirectApiConversation, type DirectApiInput, type DirectApiSnapshot, type DirectApiStore,
} from "../stores/directApiStore";
import { ApiIcon, type ApiIconName } from "./ApiIcon";
import { CustomSelect, type CustomSelectGroup } from "./CustomSelect";
import { Sheet } from "./Sheet";
import "./directApiSheet.css";

interface Props {
  api: DirectApiStore;
  snapshot: DirectApiSnapshot;
  opener: HTMLElement;
  initialDraft: string;
  initialProvider: DirectApiProvider;
  initialHistory?: boolean;
  sourceTitle?: string;
  demo: boolean;
  onClose: () => void;
}

const turnLabels = {
  get running() { return t("処理中", "Running"); },
  get waiting() { return t("接続待ち", "Waiting"); },
  get succeeded() { return t("完了", "Done"); },
  get cancelled() { return t("停止済み", "Stopped"); },
  get failed() { return t("実行失敗", "Failed"); },
  get unknown() { return t("結果未確認", "Unconfirmed"); },
} as const;
const turnIcons = { running: "loader-2", succeeded: "check", cancelled: "player-stop", failed: "alert-triangle",
  waiting: "plug-connected-x", unknown: "clock" } as const satisfies Record<keyof typeof turnLabels, ApiIconName>;
const qualityLabels = {
  get low() { return t("低", "Low"); },
  get medium() { return t("中", "Medium"); },
  get high() { return t("高", "High"); },
  get xhigh() { return t("特高", "Extra high"); },
  get max() { return t("最大", "Max"); },
} as const;
const providerName = { claude: "Claude", openai: "OpenAI" } as const;
function formatHistoryDate(timestamp: number): string {
  return new Intl.DateTimeFormat(intlLocale(), { dateStyle: "short", timeStyle: "short" }).format(timestamp);
}
const budgetPresets = [1, 5, 10, 25, 50, 100, 250, 500];
const openAIBilling = "https://platform.openai.com/settings/organization/billing/overview";
type ApiOperation = "submit" | "files" | "stop" | "topic" | "status" | "delete";

function messageOf(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function DirectApiSheet(props: Props) {
  const [view, setView] = createSignal<"compose" | "history">(props.initialHistory ? "history" : "compose");
  const [initial, setInitial] = createSignal(newDirectApiConversation(props.initialProvider, props.sourceTitle));
  const [activeId, setActiveId] = createSignal<string>();
  const [settings, setSettings] = createSignal<DirectApiSettings>(initial().settings);
  const [draft, setDraft] = createSignal(props.initialDraft);
  const [files, setFiles] = createSignal<DirectApiInput[]>([]);
  const [checking, setChecking] = createSignal(false);
  const [credential, setCredential] = createSignal<{ ready: boolean; note: () => string }>();
  const [credentialRevision, setCredentialRevision] = createSignal(0);
  const [modelList, setModelList] = createSignal<DirectApiOptions["claudeModels"]>();
  const [modelLoading, setModelLoading] = createSignal(false);
  const [operation, setOperation] = createSignal<ApiOperation>();
  const [error, setError] = createSignal<string>();
  const [confirmDelete, setConfirmDelete] = createSignal(false);
  const [preview, setPreview] = createSignal<{ image: DirectApiImage; url?: string; bytes?: number; error?: string }>();
  let previewController: AbortController | undefined;
  let previewUrl: string | undefined;
  let alive = true;
  let exclusive = false;
  let modelEpoch = 0;
  let fileInput!: HTMLInputElement;
  let draftInput!: HTMLTextAreaElement;
  let modelInput: HTMLButtonElement | undefined;
  let content: HTMLDivElement | undefined;
  let transcript: HTMLDivElement | undefined;
  let previewElement: HTMLElement | undefined;

  const conversation = createMemo(() => props.snapshot.conversations.find(thread => thread.id === activeId()) ?? initial());
  const currentTurn = () => conversation().turns.find(turn => turn.state === "running");
  const usage = createMemo(() => directApiUsage(conversation().turns));
  const images = () => isDirectImageModel(settings().model);
  const hasHistory = createMemo(() => directApiHistory(conversation(), images()).length > 0);
  const hasAttachments = () => files().length > 0 || conversation().turns.some(turn => turn.attachments.length > 0);
  const locked = () => !!operation() || !!currentTurn();
  const sourceValid = () => isDirectApiKeySource(settings().keySource);
  const canSend = () => !locked() && !props.snapshot.loading && !props.snapshot.error && props.snapshot.available
    && !!credential()?.ready && !!draft().trim() && !!settings().model && sourceValid();
  const credentialSource = createMemo(() => `${settings().provider}:${JSON.stringify(settings().keySource)}`);
  const online = createMemo(() => props.snapshot.available);
  const selectedModel = createMemo(() => {
    const label = modelList()?.models.find(model => model.id === settings().model)?.name ?? directApiModelName(settings().model);
    const dated = /^(.*?) · (\d{4}-\d{2}-\d{2})$/.exec(label);
    return { name: dated?.[1] ?? label, date: dated?.[2] };
  });
  const preparing = () => online() && operation() === "submit" && !currentTurn();
  const sendIcon = (): ApiIconName => !images() ? "send"
    : files().some(file => file.kind === "image") ? "photo-edit" : "sparkles";
  const sendLabel = () => preparing() ? t("送信準備中", "Preparing…")
    : sendIcon() === "photo-edit" ? t("画像を編集", "Edit image") : images() ? t("画像を生成", "Generate image") : t("APIで送信", "Send via API");
  const showingPending = () => view() === "compose" ? !!currentTurn()
    : props.snapshot.conversations.some(thread => thread.turns.at(-1)?.state === "running");
  const newestTurn = createMemo(() => {
    const turn = conversation().turns.at(-1);
    return turn && `${turn.jobId}:${turn.state}`;
  });

  function releasePreview() {
    previewController?.abort();
    previewController = undefined;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = undefined;
  }
  function closePreview() {
    releasePreview();
    setPreview(undefined);
  }
  onSettled(() => () => { alive = false; releasePreview(); });

  createEffect(() => [credentialSource(), online(), credentialRevision()] as const, ([key, online], previous) => {
    const { provider, keySource: source } = settings();
    if (key !== previous?.[0] || online !== previous?.[1]) {
      modelEpoch++;
      setModelList(undefined);
      setModelLoading(false);
    }
    setChecking(false);
    if (!online) {
      setCredential(undefined);
      return;
    }
    if (!isDirectApiKeySource(source) || source.mode === "disabled") {
      setCredential({ ready: false, note: () => source.mode === "disabled"
        ? t("この取得元ではAPIキーを取得しません。", "API key retrieval is disabled for this source.")
        : t("認証設定でホスト上の取得元を入力してください。", "Enter a host key source in API settings.") });
      return;
    }
    setCredential(undefined);
    setChecking(true);
    let current = true;
    void props.api.options(provider, source).then(options => {
      if (!current) return;
      const ready = props.api.availableKey(options, provider, source);
      setChecking(false);
      setCredential({ ready, note: () => ready
        ? t("ホストのAPIキーを利用できます。", "Host API key is available.")
        : t("指定した取得元に利用できるAPIキーがありません。", "No usable API key found at the selected source.") });
    }).catch(error => {
      if (!current) return;
      setChecking(false);
      setCredential({ ready: false, note: () => messageOf(error, t("ホストのAPI設定を確認できませんでした。", "Could not verify host API settings.")) });
    });
    return () => { current = false; };
  });
  createEffect(() => [view(), newestTurn()] as const, ([selected, latest], previous) => {
    if (selected === "history" && previous?.[0] === selected) return;
    requestAnimationFrame(() => {
      if (!alive || view() !== selected) return;
      if (selected === "history" || !latest) {
        content?.parentElement?.scrollTo({ top: 0 });
        return;
      }
      const turn = transcript?.lastElementChild;
      (turn?.querySelector(".direct-api-result") ?? turn)?.scrollIntoView({ block: "start" });
    });
  });

  const modelGroups = createMemo<CustomSelectGroup[]>(() => {
    const groups: CustomSelectGroup[] = [];
    const curModel = settings().model;
    const provider = settings().provider;
    const list = modelList();
    const useDynamicClaude = provider === "claude" && !!list && !list.error;
    const hasUnknownCur = !!curModel && !(list?.models ?? []).some(m => m.id === curModel)
      && (useDynamicClaude || !directApiModelGroups[provider].some(g => g.models.some(([id]) => id === curModel)));
    if (hasUnknownCur) {
      groups.push({ label: t("現在", "Current"), options: [{ value: curModel, label: directApiModelName(curModel) }] });
    }
    if (useDynamicClaude) {
      groups.push({
        label: "Claude Messages",
        options: (list?.models ?? []).map(m => ({
          value: m.id,
          label: `${m.name}${m.priceKnown ? "" : t("（料金未対応）", " (pricing unknown)")}`,
          disabled: !m.priceKnown,
        })),
      });
    } else {
      for (const group of directApiModelGroups[provider]) {
        groups.push({
          label: group.name,
          options: group.models.map(([id, label]) => ({ value: id, label })),
        });
      }
    }
    return groups;
  });

  function changeSource(source: DirectApiKeySource) {
    setSettings(value => ({ ...value, keySource: source }));
  }

  async function fetchModels() {
    if (!credential()?.ready || modelLoading()) return;
    const epoch = ++modelEpoch;
    const source = settings().keySource;
    setModelLoading(true);
    try {
      const reply = await props.api.options("claude", source, true);
      if (alive && epoch === modelEpoch) setModelList(reply.claudeModels ?? { models: [], error: "unsupported_host" });
    } catch {
      if (alive && epoch === modelEpoch) setModelList({ models: [], error: "unavailable" });
    } finally {
      if (alive && epoch === modelEpoch) setModelLoading(false);
    }
  }

  function changeProvider(provider: DirectApiProvider) {
    setSettings(directApiSettings(provider));
    setError(undefined);
  }

  function changeModel(model: string) {
    setSettings(value => ({ ...value, model, imageOptions: normalizeDirectImageOptions(value.imageOptions, model) }));
    setError(undefined);
  }

  function imageOptions(change: Partial<DirectApiImageOptions>) {
    setSettings(value => ({ ...value, imageOptions: { ...value.imageOptions, ...change } }));
  }

  function loadConversation(next?: DirectApiConversation) {
    setError(undefined);
    setConfirmDelete(false);
    closePreview();
    if (next) {
      setActiveId(next.id);
      setSettings(next.settings);
      setDraft("");
    } else {
      setInitial(newDirectApiConversation(props.initialProvider, props.sourceTitle));
      setActiveId(undefined);
      setSettings(directApiSettings(props.initialProvider));
      setDraft("");
    }
    setFiles([]);
  }

  function selectConversation(next?: DirectApiConversation) {
    if (exclusive) return;
    loadConversation(next);
    setView("compose");
  }

  async function perform(kind: ApiOperation, task: () => Promise<void>) {
    if (exclusive) return;
    exclusive = true;
    setOperation(kind);
    setError(undefined);
    try { await task(); }
    catch (error) { if (alive) setError(messageOf(error, t("操作を完了できませんでした。", "Could not complete the operation."))); }
    finally {
      exclusive = false;
      if (alive) setOperation(undefined);
    }
  }

  async function addFiles(incoming: File[]) {
    if (locked() || !incoming.length) return;
    await perform("files", async () => {
      const existing = files();
      if (incoming.length + existing.length > 5) throw new Error(t("添付できるファイルは1回につき5件までです。", "Up to 5 files can be attached per request."));
      const added = await Promise.all(incoming.map(identifyDirectApiFile));
      if (!alive) return;
      const combined = [...existing, ...added];
      const issue = directApiAttachmentError(settings(), combined, conversation(), draft());
      if (issue) throw new Error(issue);
      setFiles(combined);
    });
  }

  function submit() {
    if (!canSend()) return;
    void perform("submit", async () => {
      const id = await props.api.submit(conversation(), settings(), draft(), files());
      if (!alive) return;
      setActiveId(id);
      setDraft("");
      setFiles([]);
      closePreview();
    });
  }

  async function openOriginal(image: DirectApiImage, attach = false) {
    releasePreview();
    const controller = new AbortController();
    previewController = controller;
    setPreview({ image });
    requestAnimationFrame(() => {
      if (alive && !controller.signal.aborted) previewElement?.scrollIntoView({ block: "nearest" });
    });
    try {
      const blob = await props.api.original(image, controller.signal);
      if (!alive || controller.signal.aborted) return;
      previewUrl = URL.createObjectURL(blob);
      setPreview({ image, bytes: blob.size, url: previewUrl });
      if (attach) addOriginal(image, blob.size);
    } catch (error) {
      if (!alive || controller.signal.aborted) return;
      setPreview({ image, error: messageOf(error, t("原本を読み込めませんでした。", "Could not load the original image.")) });
    }
  }

  function addOriginal(image: DirectApiImage, bytes: number) {
    if (locked() || settings().provider !== "openai") return;
    if (files().some(file => "path" in file && file.path === image.path)) return;
    const name = `${image.id}.${image.mime.slice(6)}`;
    const combined = [...files(), { path: image.path, name, kind: "image" as const, bytes }];
    // モデルが未選択の場合は画像編集で添付できる範囲を先に確認する。
    const configuration = settings();
    const issue = isDirectImageModel(configuration.model) ? directApiAttachmentError(configuration, combined, conversation(), draft())
      : combined.length > 5 ? t("添付できるファイルは1回につき5件までです。", "Up to 5 files can be attached per request.")
        : bytes > 15_000_000 ? t("画像1枚の上限は15MBです。", "Maximum size per image is 15 MB.") : undefined;
    if (issue) setError(issue);
    else {
      if (!isDirectImageModel(configuration.model)) changeModel("");
      setFiles(combined);
      setError(undefined);
      (isDirectImageModel(configuration.model) ? draftInput : modelInput)?.focus();
    }
  }

  function focusDraft() {
    requestAnimationFrame(() => {
      if (alive && view() === "compose") draftInput?.focus();
    });
  }

  function showHistory() {
    closePreview();
    setConfirmDelete(false);
    setView("history");
    void props.api.checkStatus();
  }

  return (
    <Sheet title={t("直接 API", "Direct API")} class="direct-api-sheet" onClose={props.onClose} returnFocus={props.opener} swipeToDismiss="header"
      origin={() => elementOrigin(props.opener)}
      header={dismiss => <>
        <div class="direct-api-heading">
          <h2><i class="direct-api-emblem"><ApiIcon name="bolt" size={21} /></i>{t("直接 API", "Direct API")}</h2>
          <div class="direct-api-heading-actions">
            <Show when={props.demo}><span class="direct-api-demo">{t("デモ", "Demo")}</span></Show>
            <button type="button" class="direct-api-icon-button" aria-label={t("閉じる", "Close")} title={t("閉じる", "Close")}
              autofocus onClick={() => dismiss()}><ApiIcon name="x" size={20} /></button>
          </div>
        </div>
        <div class="direct-api-views" role="group" aria-label={t("直接 API の表示", "Direct API views")} data-view={view()}>
          <button type="button" aria-pressed={view() === "compose" ? "true" : "false"} onClick={() => setView("compose")}>
            <ApiIcon name="bolt" />{t("依頼", "Request")}
          </button>
          <button type="button" aria-pressed={view() === "history" ? "true" : "false"} onClick={showHistory}>
            <ApiIcon name="history" />{t("履歴", "History")}
          </button>
        </div>
      </>}>
      <div ref={content} class="direct-api-content">
        <Show when={props.snapshot.error}>{message =>
          <p role="alert" class="direct-api-notice error-message"><ApiIcon name="alert-triangle" />{message()}</p>
        }</Show>
        <Show when={online() && props.snapshot.statusNotice}>{message =>
          <p role="status" class="direct-api-notice"><ApiIcon name="info-circle" />{message()}</p>
        }</Show>
        <Show when={!online() && !showingPending()}>
          <p role="status" class="direct-api-connection-wait"><TurnStatus state="waiting" /></p>
        </Show>
        <Show when={view() === "history"} fallback={
          <>
            <Show when={conversation().turns.length > 0}>
              <div class="direct-api-thread-heading">
                <div class="direct-api-thread-name">
                  <h3>{conversation().title}</h3>
                  <Show when={!props.demo}>
                    <p class="direct-api-hint">{t("会話の概算", "Est. chat cost")} <strong>{usage().confirmed ? directApiCost(usage().cost) : "—"}</strong>
                      <Show when={usage().unknown}>{t(` · 利用額未確認 ${usage().unknown}件`, ` · ${usage().unknown} unconfirmed`)}</Show>
                    </p>
                  </Show>
                </div>
                <div class="direct-api-actions">
                  <button class="direct-api-icon-button" type="button" aria-label={t("新しい話題", "New topic")} title={t("新しい話題", "New topic")}
                    disabled={locked()} onClick={() => void perform("topic", async () => {
                      await props.api.newTopic(conversation());
                      if (!alive) return;
                      setFiles([]);
                      focusDraft();
                    })}><ApiIcon name="plus" /></button>
                  <button class="direct-api-icon-button" type="button" aria-label={t("履歴を削除", "Delete history")} title={t("履歴を削除", "Delete history")}
                    disabled={locked()} onClick={() => setConfirmDelete(true)}><ApiIcon name="trash" /></button>
                </div>
              </div>
              <Show when={confirmDelete()}>
                <section class="direct-api-delete" aria-label={t("履歴の削除を確認", "Confirm history deletion")}>
                  <p><ApiIcon name="trash" />{t("この会話をブラウザーから削除します。ホストの原本と実行記録は保管期限まで残ります。", "Deletes this chat from your browser. Host originals and logs remain until they expire.")}</p>
                  <div class="direct-api-actions">
                    <button type="button" class="direct-api-button" disabled={operation() === "delete"}
                      onClick={() => setConfirmDelete(false)}>{t("戻る", "Cancel")}</button>
                    <button type="button" class="direct-api-button direct-api-danger" disabled={locked()}
                      onClick={() => void perform("delete", async () => {
                        await props.api.removeConversation(conversation());
                        if (!alive) return;
                        loadConversation();
                        setView("history");
                      })}>{t("ブラウザーから削除", "Delete from browser")}</button>
                  </div>
                </section>
              </Show>
            </Show>
            <Show when={conversation().sourceTitle}>{title =>
              <p class="direct-api-origin"><ApiIcon name="arrows-exchange" size={16} /><span>{t(`元の会話 · ${title()}`, `From chat · ${title()}`)}</span></p>
            }</Show>
            <div ref={transcript} class="direct-api-transcript" role="log" aria-label={t("APIの会話", "API conversation")}>
              <For each={conversation().turns}>{turn => (
                <DirectTurn turn={turn} connected={props.snapshot.available} demo={props.demo}
                  busy={!!operation()} mayAttach={!locked() && settings().provider === "openai"}
                  onCheck={() => void perform("status", () => props.api.checkStatus(conversation(), turn))}
                  onCancel={() => void perform("stop", () => props.api.cancel(conversation(), turn))}
                  onShow={image => void openOriginal(image)} onAttach={image => void openOriginal(image, true)} />
              )}</For>
            </div>
            <Show when={preview()}>{item => (
              <section ref={previewElement} class="direct-api-preview" aria-label={t("画像原本", "Original image")}>
                <div class="direct-api-line">
                  <h3><ApiIcon name="photo" />{t("画像原本", "Original image")}</h3>
                  <button type="button" class="direct-api-icon-button" aria-label={t("画像原本を閉じる", "Close original image")} title={t("画像原本を閉じる", "Close original image")}
                    onClick={closePreview}><ApiIcon name="x" /></button>
                </div>
                <Show when={item().error}>{note =>
                  <p role="alert" class="direct-api-notice error-message"><ApiIcon name="alert-triangle" />{note()}</p>
                }</Show>
                <Show when={item().url} fallback={<Show when={online() && !item().error}>
                  <p class="direct-api-state" role="status"><ApiIcon name="loader-2" class="direct-api-spin" />{t("原本を受信中", "Loading original…")}</p>
                </Show>}>
                  {url => <>
                    <img src={url()} alt={t("生成画像の原本", "Generated original image")} />
                    <div class="direct-api-actions">
                      <a class="direct-api-button" href={url()} download={`${item().image.id}.${item().image.mime.slice(6)}`}>
                        <ApiIcon name="download" />{t("原本を保存", "Save original")}
                      </a>
                      <Show when={!locked() && settings().provider === "openai" && item().bytes !== undefined}>
                        <button type="button" class="direct-api-button" onClick={() => addOriginal(item().image, item().bytes!)}>
                          <ApiIcon name="photo-edit" />{t("この画像を編集", "Edit this image")}
                        </button>
                      </Show>
                    </div>
                  </>}
                </Show>
              </section>
            )}</Show>
            <form class="direct-api-form" onSubmit={event => { event.preventDefault(); submit(); }}>
              <Show when={conversation().topic > 0 && !conversation().turns.some(turn => turn.topic === conversation().topic)}>
                <p class="direct-api-state"><ApiIcon name="plus" size={16} />{t("新しい話題", "New topic")}</p>
              </Show>
              <div class="direct-api-models"
                data-long-model={selectedModel().date || selectedModel().name.length > 24 ? "true" : undefined}>
                <div class="direct-api-field">
                  <span>{t("提供元", "Provider")}</span>
                  <CustomSelect
                    value={settings().provider}
                    disabled={locked() || conversation().turns.length > 0}
                    locked={locked() || conversation().turns.length > 0}
                    ariaLabel={t("提供元", "Provider")}
                    leadingIcon={settings().provider === "claude" ? "messages" : "sparkles"}
                    options={[
                      { value: "claude", label: "Claude" },
                      { value: "openai", label: "OpenAI" },
                    ]}
                    onChange={value => changeProvider(value as DirectApiProvider)}
                  />
                </div>
                <div class="direct-api-field">
                  <span>{t("モデル", "Model")}</span>
                  <CustomSelect
                    triggerRef={el => { modelInput = el; }}
                    value={settings().model}
                    disabled={locked()}
                    locked={locked()}
                    wrapSelected
                    ariaLabel={t("モデル", "Model")}
                    leadingIcon={images() ? "photo" : "cpu"}
                    placeholder={t("モデルを選択", "Select model")}
                    selectedContent={
                      <span class="custom-select-value-text">
                        {selectedModel().name || t("モデルを選択", "Select model")}
                        <Show when={selectedModel().date}>{date => <>{" "}<span class="direct-api-model-date">· {date()}</span></>}</Show>
                      </span>
                    }
                    groups={modelGroups()}
                    onChange={value => changeModel(value)}
                  />
                </div>
              </div>
              <div class="direct-api-composer">
                <label class="direct-api-prompt">
                  <span class="direct-api-sr-only">{t("依頼文", "Prompt")}</span>
                  <textarea ref={draftInput} rows={4} value={draft()}
                    placeholder={images() ? t("作りたい画像や編集内容を入力", "Describe the image or edits") : t("依頼内容を入力", "Enter your request")}
                    disabled={locked()} onInput={event => setDraft(event.currentTarget.value)}
                    onPaste={event => {
                      const attached = Array.from(event.clipboardData?.files ?? []);
                      if (attached.length) { event.preventDefault(); void addFiles(attached); }
                    }} />
                </label>
                <Show when={files().length > 0}>
                  <ul class="direct-api-files" aria-label={t("追加した添付", "Attached files")}>
                    <For each={files()}>{(file, index) => <li>
                      <DirectApiFileThumb file={file} /><span>{file.name}</span>
                      <button type="button" class="direct-api-icon-button" disabled={locked()}
                        aria-label={t(`${file.name}を外す`, `Remove ${file.name}`)} title={t(`${file.name}を外す`, `Remove ${file.name}`)}
                        onClick={() => setFiles(value => value.filter((_, position) => position !== index()))}>
                        <ApiIcon name="x" size={16} />
                      </button>
                    </li>}</For>
                  </ul>
                </Show>
                <Show when={error()}>{note =>
                  <p class="direct-api-notice error-message" role="alert"><ApiIcon name="alert-triangle" />{note()}</p>
                }</Show>
                <div class="direct-api-composer-actions">
                  <input ref={fileInput} type="file" hidden multiple
                    onChange={event => {
                      const incoming = Array.from(event.currentTarget.files ?? []);
                      event.currentTarget.value = "";
                      void addFiles(incoming);
                    }} />
                  <button type="button" class="direct-api-icon-button direct-api-attach" disabled={locked()}
                    aria-label={t("添付を選ぶ", "Attach files")} title={t("添付を選ぶ", "Attach files")} onClick={() => fileInput.click()}><ApiIcon name="paperclip" size={21} /></button>
                  <button type="submit" class="direct-api-primary" disabled={!canSend()}
                    data-quiet={!online() || currentTurn() ? "true" : undefined} aria-busy={preparing() ? "true" : "false"}>
                    {sendLabel()}
                    <ApiIcon name={preparing() ? "loader-2" : sendIcon()} size={19} class={preparing() ? "direct-api-spin" : undefined} />
                  </button>
                </div>
              </div>
              <div class="direct-api-send-meta">
                <Show when={!props.demo}>
                  <span><ApiIcon name="coins" size={15} />{images() ? t("画像は従量課金", "Images billed per use") : t("従量課金", "Pay-as-you-go")}</span>
                </Show>
                <Show when={hasHistory()}>
                  <span><ApiIcon name="history" size={15} />{t("この話題の履歴も送信", "Includes this topic's history")}</span>
                </Show>
                <span><ApiIcon name="archive" size={15} />{t("履歴はこのブラウザーに保存", "History saved in this browser")}</span>
              </div>
              <Show when={!props.demo && online() && !currentTurn() && (checking() || credential()?.ready === false)}>
                <p class="direct-api-notice direct-api-key-status" role="status">
                  <ApiIcon name={checking() ? "loader-2" : "key"}
                    class={checking() ? "direct-api-spin" : undefined} size={17} />
                  {checking() ? t("APIキーを確認中", "Checking API key…") : credential()?.note()}
                </p>
              </Show>
              <Show when={!props.demo || images()}>
                <details class="direct-api-settings">
                  <summary>
                    <ApiIcon name="adjustments-horizontal" />
                    <span>{images() ? t("画像設定", "Image settings") : t("API設定", "API settings")}</span>
                    <span class="direct-api-summary-value">{images()
                      ? t(
                        `${settings().imageOptions.size.replace("x", " × ")} · ${settings().imageOptions.count}枚`,
                        `${settings().imageOptions.size.replace("x", " × ")} · ${settings().imageOptions.count} ${settings().imageOptions.count === 1 ? "image" : "images"}`,
                      )
                      : t(`概算予算 ${directApiCost(settings().budgetCents / 100)}`, `Budget ${directApiCost(settings().budgetCents / 100)}`)}</span>
                    <ApiIcon name="chevron-down" class="direct-api-disclosure" size={16} />
                  </summary>
                  <div class="direct-api-settings-body">
                    <Show when={images()} fallback={
                      <div class="direct-api-budget">
                        <span>{t("1回の概算予算", "Est. budget per request")}</span>
                        <CustomSelect
                          value={String(settings().budgetCents)}
                          disabled={locked()}
                          ariaLabel={t("1回の概算予算", "Est. budget per request")}
                          options={budgetPresets.map(budget => ({ value: String(budget), label: directApiCost(budget / 100) }))}
                          onChange={value => setSettings(prev => ({ ...prev, budgetCents: Number(value) }))}
                        />
                      </div>
                    }>
                      <div class="direct-api-grid">
                        <div class="direct-api-field">
                          <span>{t("品質", "Quality")}</span>
                          <CustomSelect
                            value={settings().imageOptions.quality}
                            disabled={locked()}
                            ariaLabel={t("品質", "Quality")}
                            options={directImageQualities(settings().model).map(q => ({ value: q, label: qualityLabels[q] }))}
                            onChange={value => imageOptions({ quality: value as DirectApiImageOptions["quality"] })}
                          />
                        </div>
                        <div class="direct-api-field">
                          <span>{t("サイズ", "Size")}</span>
                          <CustomSelect
                            value={settings().imageOptions.size}
                            disabled={locked()}
                            ariaLabel={t("サイズ", "Size")}
                            options={directImageSizes(settings().model).map(size => ({ value: size, label: size.replace("x", " × ") }))}
                            onChange={value => imageOptions({ size: value })}
                          />
                        </div>
                        <div class="direct-api-field">
                          <span>{t("形式", "Format")}</span>
                          <CustomSelect
                            value={settings().imageOptions.format}
                            disabled={locked()}
                            ariaLabel={t("形式", "Format")}
                            options={[
                              { value: "png", label: "PNG" },
                              { value: "jpeg", label: "JPEG" },
                              { value: "webp", label: "WebP" },
                            ]}
                            onChange={value => {
                              const format = value as DirectApiImageOptions["format"];
                              imageOptions({ format, ...(format === "jpeg" ? { background: "opaque" } : {}) });
                            }}
                          />
                        </div>
                        <div class="direct-api-field">
                          <span>{t("背景", "Background")}</span>
                          <CustomSelect
                            value={settings().imageOptions.background}
                            disabled={locked()}
                            ariaLabel={t("背景", "Background")}
                            options={[
                              { value: "opaque", label: t("不透明", "Opaque") },
                              { value: "transparent", label: t("透過", "Transparent"), disabled: settings().imageOptions.format === "jpeg" },
                            ]}
                            onChange={value => imageOptions({ background: value as DirectApiImageOptions["background"] })}
                          />
                        </div>
                        <div class="direct-api-field">
                          <span>{t("枚数", "Count")}</span>
                          <CustomSelect
                            value={String(settings().imageOptions.count)}
                            disabled={locked()}
                            ariaLabel={t("枚数", "Count")}
                            options={[1, 2, 3, 4].map(count => ({ value: String(count), label: t(`${count}枚`, `${count}`) }))}
                            onChange={value => imageOptions({ count: Number(value) })}
                          />
                        </div>
                        <Show when={settings().model.startsWith("gpt-image-2.6-")}>
                          <div class="direct-api-field">
                            <span>{t("構成の検討量", "Composition effort")}</span>
                            <CustomSelect
                              value={settings().imageOptions.complexity ?? ""}
                              disabled={locked()}
                              ariaLabel={t("構成の検討量", "Composition effort")}
                              options={[
                                { value: "", label: t("既定", "Default") },
                                { value: "low", label: qualityLabels.low },
                                { value: "medium", label: qualityLabels.medium },
                                { value: "high", label: qualityLabels.high },
                              ]}
                              onChange={value => imageOptions({ complexity: (value || undefined) as DirectApiImageOptions["complexity"] })}
                            />
                          </div>
                        </Show>
                      </div>
                      <Show when={!props.demo}>
                        <p class="direct-api-hint">{t("画像の料金は設定と使用量に応じます。テキスト用の概算予算は適用されません。", "Image pricing depends on settings and usage. Text budget limits do not apply.")}</p>
                      </Show>
                    </Show>
                    <Show when={!props.demo}>
                      <div class="direct-api-key-settings">
                        <div class="direct-api-field">
                          <span>{t("APIキーの取得元", "API key source")}</span>
                          <CustomSelect
                            value={settings().keySource.mode}
                            disabled={locked()}
                            ariaLabel={t("APIキーの取得元", "API key source")}
                            options={[
                              { value: "automatic", label: t("自動検出", "Auto-detect") },
                              { value: "file", label: t("ホスト上のファイル", "Host file") },
                              { value: "environment", label: t("環境変数名を指定", "Environment variable") },
                              { value: "disabled", label: t("取得しない", "Disabled") },
                            ]}
                            onChange={value => {
                              const mode = value as DirectApiKeySource["mode"];
                              changeSource({ mode, ...(settings().keySource.workspaceId ? { workspaceId: settings().keySource.workspaceId } : {}) });
                            }}
                          />
                        </div>
                        <Show when={settings().keySource.mode === "file"}>
                          <label>{t("ホスト上のファイルのパス", "Host file path")}<input type="text" value={settings().keySource.path ?? ""} disabled={locked()}
                            autocomplete="off" spellcheck={false} placeholder="~/…" maxlength={4096}
                            onChange={event => changeSource({ ...settings().keySource, path: event.currentTarget.value.trim() })} /></label>
                        </Show>
                        <Show when={settings().keySource.mode === "environment"}>
                          <label>{t("環境変数名", "Environment variable")}<input type="text" value={settings().keySource.environmentVariable ?? ""} disabled={locked()}
                            autocomplete="off" spellcheck={false} maxlength={128}
                            placeholder={settings().provider === "claude" ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY"}
                            onChange={event => changeSource({ ...settings().keySource, environmentVariable: event.currentTarget.value.trim() })} /></label>
                        </Show>
                        <Show when={settings().provider === "claude" && settings().keySource.mode !== "disabled"}>
                          <label>{t("ワークスペースID（任意）", "Workspace ID (optional)")}<input type="text" value={settings().keySource.workspaceId ?? ""}
                            disabled={locked()} maxlength={135} placeholder="wrkspc_…" autocomplete="off" spellcheck={false}
                            onChange={event => changeSource({ ...settings().keySource,
                              workspaceId: event.currentTarget.value.trim() || undefined })} /></label>
                        </Show>
                        <div class="direct-api-actions">
                          <button type="button" class="direct-api-button" disabled={locked() || !online() || checking() || !sourceValid()}
                            onClick={() => setCredentialRevision(value => value + 1)}><ApiIcon name="key" />{t("キーを再確認", "Recheck key")}</button>
                          <Show when={settings().provider === "claude"}>
                            <button type="button" class="direct-api-button" disabled={locked() || !online() || modelLoading() || !credential()?.ready}
                              onClick={() => void fetchModels()}>
                              <ApiIcon name={online() && modelLoading() ? "loader-2" : "refresh"}
                                class={online() && modelLoading() ? "direct-api-spin" : undefined} />
                              {t("モデル一覧を取得", "Fetch models")}
                            </button>
                          </Show>
                        </div>
                        <Show when={online() && (modelLoading() || modelList()?.error || modelList()?.models.length === 0)}>
                          <p class="direct-api-hint" role="status">{modelLoading()
                            ? t("Claudeのモデルを確認中", "Loading Claude models…")
                            : modelList()?.error
                              ? t("取得できなかったため既定のモデル候補を表示しています。", "Could not fetch list; showing default models.")
                              : t("取得できたモデルがありません。", "No models found.")}</p>
                        </Show>
                      </div>
                      <Show when={settings().provider === "openai"}>
                        <div class="direct-api-billing">
                          <a href={openAIBilling} target="_blank" rel="noopener noreferrer" class="direct-api-button">
                            <ApiIcon name="wallet" />{t("OpenAIの請求設定", "OpenAI Billing")}<ApiIcon name="external-link" size={14} />
                          </a>
                          <p class="direct-api-hint">{t("特典の利用先・購入残高・Auto Rechargeを確認。購入残高は特典の後に消費されます。", "Check perk org, credit balance, and Auto Recharge. Purchased credits are used after perks.")}</p>
                        </div>
                      </Show>
                    </Show>
                  </div>
                </details>
              </Show>
              <details class="direct-api-settings direct-api-attachment-info">
                <summary>
                  <ApiIcon name="paperclip" size={17} /><span>{t("添付の上限", "Attachment limits")}</span>
                  <span class="direct-api-summary-value">{t("5件 · 合計20MB", "5 files · 20 MB total")}</span>
                  <ApiIcon name="chevron-down" class="direct-api-disclosure" size={16} />
                </summary>
                <div class="direct-api-settings-body">
                  <p class="direct-api-hint">{images()
                    ? t("画像・UTF-8テキスト。画像は1枚15MBまで。", "Images & UTF-8 text. Up to 15 MB per image.")
                    : t("画像・PDF・UTF-8テキスト。画像は1枚5MBまで。会話の添付も合計に含みます。", "Images, PDF & UTF-8 text. Up to 5 MB per image. Includes prior chat files.")}</p>
                  <Show when={hasAttachments() && !props.demo}>
                    <p class="direct-api-hint">{t("ホスト保管は30日。期限後は新しい話題でファイルを選び直してください。", "Kept on host for 30 days. Re-attach files in a new topic after expiry.")}</p>
                  </Show>
                </div>
              </details>
            </form>
          </>
        }>
          <section class="direct-api-history" aria-label={t("APIの履歴", "API history")}>
            <div class="direct-api-line direct-api-history-heading">
              <h3>{t("会話履歴", "History")}</h3>
              <button type="button" class="direct-api-button direct-api-new" disabled={!!operation()} onClick={() => selectConversation()}>
                <ApiIcon name="plus" />{t("新しい会話", "New chat")}
              </button>
            </div>
            <Show when={online() && props.snapshot.loading}>
              <p class="direct-api-state" role="status"><ApiIcon name="loader-2" class="direct-api-spin" />{t("読み込み中", "Loading…")}</p>
            </Show>
            <Show when={!props.snapshot.loading && !props.snapshot.error && !props.snapshot.conversations.length}>
              <div class="direct-api-empty">
                <i><ApiIcon name="history" size={30} /></i>
                <p>{t("履歴はまだありません", "No history yet")}</p>
              </div>
            </Show>
            <div class="direct-api-history-list">
              <For each={props.snapshot.conversations}>{thread => {
                const last = () => thread.turns.at(-1);
                return <button type="button" class="direct-api-history-row" disabled={!!operation()} onClick={() => selectConversation(thread)}>
                  <i class="direct-api-history-mark"><ApiIcon name={isDirectImageModel(thread.settings.model) ? "photo" : "messages"} size={19} /></i>
                  <span class="direct-api-history-main">
                    <strong>{thread.title}</strong>
                    <span class="direct-api-history-meta">
                      {providerName[thread.settings.provider]} · <time datetime={new Date(thread.updatedAt).toISOString()}>{formatHistoryDate(thread.updatedAt)}</time>
                    </span>
                  </span>
                  <Show when={last()}>{turn =>
                    <TurnStatus state={!online() && turn().state === "running" ? "waiting" : turn().state} />
                  }</Show>
                  <ApiIcon name="chevron-right" class="direct-api-row-arrow" size={16} />
                </button>;
              }}</For>
            </div>
          </section>
        </Show>
      </div>
    </Sheet>
  );
}

function DirectApiFileThumb(props: { file: DirectApiInput }) {
  const [url, setUrl] = createSignal<string>();
  const [failed, setFailed] = createSignal(false);

  createEffect(
    () => props.file.kind === "image" && "file" in props.file ? props.file.file : undefined,
    (localFile) => {
      setFailed(false);
      if (!localFile || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
        setUrl(undefined);
        return;
      }
      const objectUrl = URL.createObjectURL(localFile);
      setUrl(objectUrl);
      return () => {
        URL.revokeObjectURL(objectUrl);
      };
    },
  );

  const visibleUrl = () => !failed() ? url() : undefined;
  return (
    <Show when={visibleUrl()} fallback={<ApiIcon name={props.file.kind === "image" ? "photo" : "file-text"} size={16} />}>
      {src => <img class="direct-api-file-thumb" src={src()} alt={props.file.name} onError={() => setFailed(true)} />}
    </Show>
  );
}

function TurnStatus(props: { state: keyof typeof turnLabels; label?: string }) {
  return <span class="direct-api-state" data-state={props.state}>
    <ApiIcon name={turnIcons[props.state]} class={props.state === "running" ? "direct-api-spin" : undefined} size={16} />
    {props.label ?? turnLabels[props.state]}
  </span>;
}

function DirectTurn(props: {
  turn: DirectApiTurn; connected: boolean; demo: boolean; busy: boolean; mayAttach: boolean;
  onCheck: () => void; onCancel: () => void; onShow: (image: DirectApiImage) => void; onAttach: (image: DirectApiImage) => void;
}) {
  const [copied, setCopied] = createSignal(false);
  const [copyError, setCopyError] = createSignal(false);
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  let mounted = true;
  onSettled(() => () => {
    mounted = false;
    clearTimeout(copyTimer);
  });

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      if (!mounted) return;
      setCopied(true);
      setCopyError(false);
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => setCopied(false), 1800);
    } catch {
      if (mounted) setCopyError(true);
    }
  }

  const turn = () => props.turn;
  const pendingState = () => props.connected ? "running" : "waiting";
  return (
    <article class="direct-api-turn" data-state={turn().state}>
      <section class="direct-api-question" aria-label={t("依頼", "Request")}>
        <div class="direct-api-line">
          <strong>{t("依頼", "Request")}</strong>
          <span class="direct-api-hint direct-api-model-name">{directApiModelName(turn().model)}</span>
        </div>
        <p class="direct-api-text">{turn().prompt}</p>
        <Show when={turn().attachments.length > 0}>
          <ul class="direct-api-sent-files"><For each={turn().attachments}>{file => <li>
            <ApiIcon name={file.kind === "image" ? "photo" : "paperclip"} size={15} />{file.name}
          </li>}</For></ul>
        </Show>
      </section>
      <Show when={turn().state === "running"}>
        <div class="direct-api-job" data-state={pendingState()}>
          <div role="status"><TurnStatus state={pendingState()} label={props.connected ? t("APIで処理中", "Running on API") : undefined} /></div>
          <div class="direct-api-actions">
            <button type="button" class="direct-api-icon-button" disabled={!props.connected || props.busy}
              aria-label={t("状態を確認", "Check status")} title={t("状態を確認", "Check status")} onClick={props.onCheck}><ApiIcon name="refresh" /></button>
            <button type="button" class="direct-api-button direct-api-stop" disabled={!props.connected || props.busy}
              onClick={props.onCancel}><ApiIcon name="player-stop" />{t("停止", "Stop")}</button>
          </div>
        </div>
      </Show>
      <Show when={turn().state === "cancelled"}>
        <div class="direct-api-job" role="status">
          <TurnStatus state="cancelled" />
          <Show when={!props.demo}><p class="direct-api-hint">{t("処理済みの分は課金される場合があります。", "Work completed so far may still be billed.")}</p></Show>
        </div>
      </Show>
      <Show when={turn().state === "unknown" || turn().state === "failed"}>
        <p role="alert" class="direct-api-notice error-message"><ApiIcon name={turnIcons[turn().state]} />{directApiError(turn().error)}</p>
      </Show>
      <Show when={turn().state === "unknown"}>
        <button type="button" class="direct-api-button direct-api-recheck" disabled={!props.connected || props.busy} onClick={props.onCheck}>
          <ApiIcon name="refresh" />{t("結果を再確認", "Recheck result")}
        </button>
      </Show>
      <Show when={turn().result}>{result => (
        <section class="direct-api-result" aria-label={t("APIの回答", "API response")}>
          <div class="direct-api-line direct-api-result-heading">
            <div><ApiIcon name="bolt" size={17} /><strong>{t("APIの回答", "API Response")}</strong></div>
            <Show when={result().text}>
              <button type="button" class="direct-api-icon-button" aria-label={t("回答をコピー", "Copy response")} title={copied() ? t("コピーしました", "Copied") : t("回答をコピー", "Copy response")}
                onClick={() => void copy(result().text)} data-copied={copied() ? "true" : undefined}>
                <ApiIcon name={copied() ? "check" : "copy"} />
              </button>
              <span role="status" class="direct-api-sr-only">{copied() ? t("回答をコピーしました", "Response copied") : ""}</span>
            </Show>
          </div>
          <Show when={result().text}><p class="direct-api-text">{result().text}</p></Show>
          <Show when={copyError()}><p role="alert" class="direct-api-notice error-message">
            <ApiIcon name="alert-triangle" />{t("回答をコピーできませんでした。", "Could not copy response.")}
          </p></Show>
          <Show when={result().images?.length}>
            <div class="direct-api-images">
              <For each={result().images}>{(image, index) => <div class="direct-api-image">
                <Show when={directApiThumbnail(image)}>
                  {src => <img src={src()} alt={t(`生成画像 ${index() + 1}`, `Generated image ${index() + 1}`)} loading="lazy"
                    onError={event => { event.currentTarget.hidden = true; }} />}
                </Show>
                <div class="direct-api-image-bar">
                  <span class="direct-api-hint">{image.width} × {image.height}</span>
                  <div class="direct-api-actions">
                    <button type="button" class="direct-api-icon-button" disabled={!props.connected}
                      aria-label={t(`画像 ${index() + 1} の原本を表示`, `View original image ${index() + 1}`)} title={t("原本を表示", "View original")} onClick={() => props.onShow(image)}><ApiIcon name="photo" /></button>
                    <button type="button" class="direct-api-icon-button" disabled={!props.connected || !props.mayAttach}
                      aria-label={t(`画像 ${index() + 1} を編集`, `Edit image ${index() + 1}`)} title={t("この画像を編集", "Edit image")} onClick={() => props.onAttach(image)}><ApiIcon name="photo-edit" /></button>
                  </div>
                </div>
              </div>}</For>
            </div>
            <Show when={!props.demo}>
              <p class="direct-api-hint">{t("原本のホスト保管は最長7日。保管枠を超えると早まります。", "Originals kept on host up to 7 days, or less if storage fills up.")}</p>
            </Show>
          </Show>
          <Show when={result().stopReason === "max_tokens"}>
            <p class="direct-api-hint">{t("出力の上限に達しました。", "Output token limit reached.")}</p>
          </Show>
          <Show when={!props.demo}>
            <p class="direct-api-usage" aria-label={t("この回答の利用額", "Cost for this response")}>
              <ApiIcon name="coins" size={16} />
              <span>{result().usageUnavailable ? t("利用額未確認", "Cost unconfirmed") : t(`概算 ${directApiCost(result().estimatedCostUsd)}`, `Est. ${directApiCost(result().estimatedCostUsd)}`)}</span>
              <Show when={!result().usageUnavailable}>
                <span class="direct-api-hint">{t(
                  `入力 ${result().inputTokens.toLocaleString(intlLocale())} / 出力 ${result().outputTokens.toLocaleString(intlLocale())}`,
                  `In ${result().inputTokens.toLocaleString(intlLocale())} / Out ${result().outputTokens.toLocaleString(intlLocale())}`,
                )}</span>
              </Show>
            </p>
          </Show>
        </section>
      )}</Show>
    </article>
  );
}
