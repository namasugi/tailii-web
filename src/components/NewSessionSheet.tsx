import { For, Show } from "@solidjs/web";
import { createEffect, createMemo, createSignal, createUniqueId, onSettled } from "solid-js";
import { initialApiAgentConfig } from "../domain/apiAgent";
import {
  browseDemoSessionFolders, browseSessionFolders, childSessionFolder, createDemoSession,
  demoSessionHome, demoSessionModels, isSessionFolder, loadSessionModels, newSessionName,
  parentSessionFolder, SessionCreationUnconfirmed, startNewSession,
  type NewSessionAgent, type NewSessionDraft, type NewSessionModels,
} from "../domain/newSession";
import type { SessionListItem } from "../domain/sessionFilters";
import { t } from "../i18n/locale";
import { validApiAgentConfig, type ApiAgentConfig } from "../protocol/apiAgentWire";
import type { AppStore } from "../stores/appStore";
import { ApiAgentConfigFields } from "./ApiAgentConfigFields";
import { ApiIcon } from "./ApiIcon";
import { agentLabel, SessionAgentMark } from "./SessionListSection";
import { Sheet, type SheetDismiss } from "./Sheet";
import "./newSessionSheet.css";

export interface NewSessionSheetProps {
  store: AppStore;
  open: boolean;
  onClose: (creating: boolean) => void;
  onCreated: (item: SessionListItem, foreground: boolean) => void;
}

type LoadState<T> = { loading: boolean; data?: T; error?: string };
type SessionChoice = NewSessionAgent | "api";
const agents: readonly SessionChoice[] = ["claude", "api", "codex", "agy"];

function errorMessage(error: unknown, fallback: string): string {
  return (error instanceof Error && error.message) || fallback;
}

export function NewSessionSheet(props: NewSessionSheetProps) {
  const store = props.store;
  const home = () => store.demo() ? demoSessionHome : "~";
  const [cwd, setCwd] = createSignal(home());
  const [browseTarget, setBrowseTarget] = createSignal({ path: cwd() });
  const [folders, setFolders] = createSignal<LoadState<string[]>>({ loading: true });
  const [browsing, setBrowsing] = createSignal(false);
  const [choice, setChoice] = createSignal<SessionChoice>("claude");
  const [apiConfig, setApiConfig] = createSignal<ApiAgentConfig>(initialApiAgentConfig);
  const [preparation, setPreparation] = createSignal<string>();
  const [model, setModel] = createSignal<string>();
  const [models, setModels] = createSignal<LoadState<NewSessionModels>>({ loading: true });
  const [modelReload, setModelReload] = createSignal(0);
  const [title, setTitle] = createSignal("");
  const [creating, setCreating] = createSignal(false);
  const [creationUnconfirmed, setCreationUnconfirmed] = createSignal(false);
  const [creationError, setCreationError] = createSignal<string>();
  const id = createUniqueId();
  const folderHeadingId = `new-session-folder-heading-${id}`;
  const folderListId = `new-session-folder-list-${id}`;
  let folderHeading: HTMLHeadingElement | undefined;
  let disposed = false;
  let starting = false;
  let dismiss: SheetDismiss | undefined;
  let completedWhileClosing: SessionListItem | undefined;

  const channel = createMemo(() => {
    const hello = store.hello();
    if (!hello || store.status() !== "connected") return undefined;
    const socket = store.newSessionSocket();
    if (socket) return { socket, version: hello.v };
  });
  const api = () => choice() === "api";
  const mayUse = (choice: SessionChoice) => choice !== "agy" || store.demo() || store.hello()?.agyAvailable === true;
  const formDisabled = () => creating() || creationUnconfirmed();
  const mayCreate = () => (store.demo() || !!channel()) && isSessionFolder(cwd()) && mayUse(choice()) && !formDisabled()
    && (!api() || validApiAgentConfig(apiConfig()));
  const parent = () => parentSessionFolder(cwd());
  const browseState = () => browseTarget().path === cwd() ? folders() : undefined;
  const modelData = () => models().data;

  onSettled(() => () => { disposed = true; });

  createEffect(
    () => ({ target: browseTarget(), demo: store.demo(), channel: channel() }),
    ({ target, demo, channel }) => {
      if (demo) {
        setFolders({ loading: false, data: browseDemoSessionFolders(target.path, store.items().map(item => item.cwd)) });
        return;
      }
      if (!channel) {
        setFolders({ loading: false });
        return;
      }
      setFolders({ loading: true });
      let current = true;
      void browseSessionFolders(channel, target.path).then(
        (data) => { if (current) setFolders({ loading: false, data }); },
        (error: unknown) => {
          if (current) setFolders({ loading: false, error: errorMessage(error, t("フォルダ一覧を取得できませんでした。", "Failed to load folder list.")) });
        },
      );
      return () => { current = false; };
    },
  );

  createEffect(
    () => ({ choice: choice(), demo: store.demo(), channel: channel(), reload: modelReload() }),
    ({ choice, demo, channel }) => {
      setModel(undefined);
      if (choice === "api") return;
      if (demo) {
        setModels({ loading: false, data: demoSessionModels[choice] });
        return;
      }
      if (!channel || !mayUse(choice)) {
        setModels({ loading: false });
        return;
      }
      setModels({ loading: true });
      let current = true;
      void loadSessionModels(channel, choice).then(
        (data) => { if (current) setModels({ loading: false, data }); },
        (error: unknown) => {
          if (current) setModels({ loading: false, error: errorMessage(error, t("モデル一覧を取得できませんでした。", "Failed to load models.")) });
        },
      );
      return () => { current = false; };
    },
  );

  function navigate(path: string): void {
    if (!isSessionFolder(path)) return;
    setCreationError(undefined);
    setCwd(path);
    setBrowseTarget({ path });
  }

  function browseFolders(): void {
    if (api() && browsing() && browseTarget().path === cwd()) setBrowsing(false);
    else {
      setBrowsing(true);
      navigate(cwd());
    }
  }

  async function create(): Promise<void> {
    const demo = store.demo();
    const url = store.wsUrl();
    const connected = channel();
    if (starting || !mayCreate() || (!demo && !connected)) return;
    const currentHost = () => !disposed && demo === store.demo() && (demo || url === store.wsUrl());
    const selection = choice();
    const draft: NewSessionDraft = { cwd: cwd(), agent: selection === "api" ? "claude" : selection, model: model(), title: title(),
      ...(selection === "api" ? { apiAgent: apiConfig() } : {}) };
    starting = true;
    setCreating(true);
    setCreationError(undefined);
    let item: SessionListItem | undefined;
    try {
      const name = newSessionName();
      item = !demo && connected ? await startNewSession(connected, draft, name, {
        reportPreparation: text => { if (currentHost()) setPreparation(text); },
        current: () => currentHost() && connected === channel(),
      }) : createDemoSession(draft, name);
      if (demo && draft.apiAgent) store.chat.rememberDemoApiConfig(item, draft.apiAgent);
    } catch (error) {
      if (currentHost()) {
        setCreationUnconfirmed(error instanceof SessionCreationUnconfirmed);
        setCreationError(errorMessage(error, t("会話を作成できませんでした。", "Failed to create session.")));
      }
    } finally {
      starting = false;
      if (!disposed) { setCreating(false); setPreparation(undefined); }
    }
    if (!item || !currentHost()) return;
    const created = item;
    if (!props.open || !dismiss) props.onCreated(created, false);
    else if (!dismiss(() => props.onCreated(created, true))) completedWhileClosing = created;
  }

  return (
    <Show when={props.open}>
      <Sheet class="new-session-sheet" title={t("新しい会話", "New Session")} swipeToDismiss swipeDownToDismiss="header"
        dismissRef={close => { dismiss = close; }}
        actions={<Show when={store.demo()}><span class="new-session-demo">{t("デモ", "Demo")}</span></Show>}
        onClose={() => {
          props.onClose(creating());
          if (completedWhileClosing) props.onCreated(completedWhileClosing, false);
        }}>
        <form class="new-session-form" data-api={api() ? "" : undefined} onSubmit={(event) => { event.preventDefault(); void create(); }}>
          <fieldset class="new-session-fields" disabled={formDisabled()}>
            <fieldset class="new-session-agents">
              <legend>{t("実行方法", "Runtime")}</legend>
              <div class="new-session-agent-track">
                <For each={agents}>
                  {(option) => (
                    <label class="new-session-agent" data-agent={option}>
                      <input type="radio" name="new-session-agent" value={option} disabled={!mayUse(option)}
                        checked={choice() === option}
                        onChange={() => {
                          setModel(undefined);
                          setCreationError(undefined);
                          if (option === "api") setBrowsing(false);
                          setChoice(option);
                        }} />
                      <span class="new-session-agent-icon" aria-hidden="true">
                        {option === "api" ? <ApiIcon name="terminal-2" size={21} /> : <SessionAgentMark agent={option} />}
                      </span>
                      <span class="new-session-agent-label">{option === "api" ? t("API 作業", "API Run") : agentLabel(option)}
                        <Show when={option === "api" || option === "claude"}>
                          <small>{option === "api" ? "Agent SDK" : t("定額プラン", "Subscription")}</small>
                        </Show>
                      </span>
                      <ApiIcon name="check" size={12} class="new-session-agent-check" />
                    </label>
                  )}
                </For>
              </div>
            </fieldset>

            <Show when={!api()}><fieldset class="new-session-models">
              <legend>{t("モデル", "Model")}</legend>
              <div class="new-session-model-track">
                <label class="new-session-model">
                  <input type="radio" name="new-session-model" checked={model() === undefined} onChange={() => setModel(undefined)} />
                  <span>{t("ホストの既定", "Host Default")}</span>
                  <Show when={modelData()?.defaultLabel}>{(label) => <small>{label()}</small>}</Show>
                </label>
                <For each={modelData()?.choices}>
                  {(choice) => (
                    <label class="new-session-model">
                      <input type="radio" name="new-session-model" value={choice.id} checked={model() === choice.id}
                        onChange={() => setModel(choice.id)} />
                      <span>{choice.label}</span>
                    </label>
                  )}
                </For>
              </div>
              <Show when={models().loading}><p class="new-session-status" role="status">{t("モデル一覧を読み込み中…", "Loading models…")}</p></Show>
              <Show when={models().error}>
                {(error) => (
                  <div class="new-session-feedback">
                    <p class="error-message" role="status">{error()}</p>
                    <button class="new-session-link" type="button" onClick={() => setModelReload(previous => previous + 1)}>{t("再取得", "Retry")}</button>
                  </div>
                )}
              </Show>
            </fieldset></Show>

            <section class="new-session-folders" aria-labelledby={folderHeadingId}>
              <h3 id={folderHeadingId} tabindex={-1} ref={folderHeading}>{t("作業フォルダ", "Working Folder")}</h3>
              <div class="new-session-path-entry">
                <ApiIcon name="folder" size={17} />
                <input aria-label={t("作業フォルダのパス", "Working folder path")} type="text" class="mono" value={cwd()}
                  autocapitalize="off" autocomplete="off" spellcheck={false}
                  onInput={(event) => { setCwd(event.currentTarget.value); setCreationError(undefined); }}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" || event.isComposing) return;
                    event.preventDefault();
                    setBrowsing(true);
                    navigate(cwd());
                  }} />
                <button type="button" disabled={!isSessionFolder(cwd())} onClick={browseFolders}
                  aria-expanded={api() ? (browsing() ? "true" : "false") : undefined} aria-controls={api() ? folderListId : undefined}>
                  {t("閲覧", "Browse")}<Show when={api()}><ApiIcon name="chevron-down" size={14} /></Show>
                </button>
              </div>
              <div id={folderListId} hidden={api() && !browsing()}>
                <div class="new-session-folder-nav">
                  <button type="button" onClick={() => navigate(home())}>{t("ホーム", "Home")}</button>
                  <button type="button" disabled={!parent()} onClick={() => {
                    const path = parent();
                    if (path) navigate(path);
                  }}>{t("上へ", "Up")}</button>
                  <button type="button" disabled={cwd() === "/"} onClick={() => navigate("/")}>{t("ルート", "Root")}</button>
                </div>
                <Show when={browseState()}>{(state) => <>
                    <Show when={state().loading}><p class="new-session-status" role="status">{t("フォルダ一覧を読み込み中…", "Loading folders…")}</p></Show>
                    <Show when={state().error}>
                      {(error) => <p class="new-session-status error-message" role="alert">{error()}</p>}
                    </Show>
                    <Show when={state().data}>
                      {(entries) => (
                        <Show when={entries().length > 0}
                          fallback={<p class="new-session-status" role="status">{t("表示できるサブフォルダはありません。", "No subfolders to display.")}</p>}>
                          <ul class="new-session-folder-list" aria-label={t("サブフォルダ", "Subfolders")}>
                            <For each={entries()}>
                              {(name) => (
                                <li>
                                  <button type="button" data-sheet-swipe-target="" onClick={() => {
                                    folderHeading?.focus({ preventScroll: true });
                                    navigate(childSessionFolder(cwd(), name));
                                  }}>
                                    <ApiIcon name="folder" size={16} />
                                    <span class="mono">{name}</span><ApiIcon name="chevron-right" size={14} />
                                  </button>
                                </li>
                              )}
                            </For>
                          </ul>
                        </Show>
                      )}
                    </Show>
                </>}</Show>
              </div>
              <Show when={!isSessionFolder(cwd())}>
                <p class="new-session-status" role="status">
                  {t("パスは ", "Path must start with ")}<code>/</code>{t(" または ", " or ")}<code>~/</code>{t(" から入力してください。", ".")}
                </p>
              </Show>
            </section>

            <Show when={api()}>
              <ApiAgentConfigFields value={apiConfig()} onChange={setApiConfig} />
            </Show>

            <label class="new-session-title">
              <span>{t("会話名", "Session Name")} <small>{t("任意", "Optional")}</small></span>
              <input type="text" value={title()} onInput={(event) => setTitle(event.currentTarget.value)} />
            </label>
          </fieldset>

          <footer class="new-session-footer">
            <Show when={creationError()}>{(error) => <p class="error-message" role="alert">{error()}</p>}</Show>
            <Show when={!store.demo() && !channel()}><p class="new-session-status" role="status">{t("ホストに接続すると作成できます。", "Connect to a host to create a session.")}</p></Show>
            <Show when={api() && !creating()}>
              <p class="new-session-route-note"><ApiIcon name="coins" size={16} />
                {store.demo() ? t("課金なし", "No charges in demo") : t("送信時に Claude API の利用料が発生", "Claude API usage is billed on send")}
              </p>
            </Show>
            <Show when={preparation()}>{text => <p class="new-session-status" role="status">{text()}</p>}</Show>
            <Show when={creating() && !preparation()}><p class="new-session-status">{t("画面を閉じても起動は続きます。", "Startup continues even if you close this sheet.")}</p></Show>
            <button class="new-session-start" type="submit" disabled={!mayCreate()}>
              <span aria-live="polite">{creating() ? preparation() ? t("準備中…", "Preparing…") : t("起動中…", "Starting…") : api() ? t("API 作業を開始", "Start API Run") : t("会話を作成", "Create Session")}</span>
              <ApiIcon name={creating() ? "loader-2" : "arrow-up-right"} size={20} class={creating() ? "api-agent-progress-icon" : undefined} />
            </button>
          </footer>
        </form>
      </Sheet>
    </Show>
  );
}
