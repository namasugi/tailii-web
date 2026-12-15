import { For, Show } from "@solidjs/web";
import { createEffect, createMemo, createSignal, onSettled } from "solid-js";
import { initialApiAgentConfig } from "../domain/apiAgent";
import { filterFolderName } from "../domain/filterTabs";
import {
  browseDemoSessionFolders, browseSessionFolders, childSessionFolder, createDemoSession,
  demoSessionHome, demoSessionModels, isSessionFolder, loadSessionModels, newSessionName,
  parentSessionFolder, SessionCreationUnconfirmed, startNewSession,
  type NewSessionAgent, type NewSessionDraft, type NewSessionModels,
} from "../domain/newSession";
import type { SessionListItem } from "../domain/sessionFilters";
import { t } from "../i18n/locale";
import { elementOrigin } from "../motion/origin";
import { validApiAgentConfig, type ApiAgentConfig } from "../protocol/apiAgentWire";
import type { AppStore } from "../stores/appStore";
import { ApiAgentConfigFields } from "./ApiAgentConfigFields";
import { ApiIcon } from "./ApiIcon";
import { CustomSelect, type CustomSelectOption } from "./CustomSelect";
import { agentLabel, SessionAgentMark } from "./SessionListSection";
import { Sheet, type SheetDismiss } from "./Sheet";
import "./newSessionSheet.css";

export interface NewSessionSheetProps {
  store: AppStore;
  open: boolean;
  onClose: (creating: boolean) => void;
  onCreated: (item: SessionListItem, foreground: boolean, initialMessage?: string) => void;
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
  const recentFolders = createMemo(() => {
    const byPath = new Map<string, number>();
    for (const item of store.items()) {
      if (!item.cwd || !isSessionFolder(item.cwd)) continue;
      const prev = byPath.get(item.cwd) ?? -Infinity;
      const ts = item.updatedAt ?? 0;
      if (ts > prev) byPath.set(item.cwd, ts);
    }
    return [...byPath.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([path]) => path);
  });
  const initialCwd = () => store.filters().cwdScope || recentFolders()[0] || home();
  const [cwd, setCwd] = createSignal(initialCwd());
  const [folderPickerOpen, setFolderPickerOpen] = createSignal(false);
  const [browsePath, setBrowsePath] = createSignal(cwd());
  const [browseDebounce, setBrowseDebounce] = createSignal(false);
  const [folders, setFolders] = createSignal<LoadState<{ basePath: string; entries: string[] }>>({ loading: false });
  const [choice, setChoice] = createSignal<SessionChoice>("claude");
  const [apiConfig, setApiConfig] = createSignal<ApiAgentConfig>(initialApiAgentConfig);
  const [preparation, setPreparation] = createSignal<string>();
  const [model, setModel] = createSignal<string>("");
  const [models, setModels] = createSignal<LoadState<NewSessionModels>>({ loading: true });
  const [modelReload, setModelReload] = createSignal(0);
  const [initialMessage, setInitialMessage] = createSignal("");
  const [creating, setCreating] = createSignal(false);
  const [creationUnconfirmed, setCreationUnconfirmed] = createSignal(false);
  const [creationError, setCreationError] = createSignal<string>();
  let disposed = false;
  let starting = false;
  let dismiss: SheetDismiss | undefined;
  let completedWhileClosing: { item: SessionListItem; message: string } | undefined;
  let lastModelChoice: SessionChoice | undefined;

  const channel = createMemo(() => {
    const hello = store.hello();
    if (!hello || store.status() !== "connected") return undefined;
    const socket = store.newSessionSocket();
    if (socket) return { socket, version: hello.v };
  });
  const api = () => choice() === "api";
  const mayUse = (option: SessionChoice) => option !== "agy" || store.demo() || store.hello()?.agyAvailable === true;
  const formDisabled = () => creating() || creationUnconfirmed();
  const mayCreate = () => (store.demo() || !!channel())
    && isSessionFolder(cwd())
    && mayUse(choice())
    && !formDisabled()
    && initialMessage().trim().length > 0
    && (!api() || validApiAgentConfig(apiConfig()));
  const browseParent = () => parentSessionFolder(browsePath());
  const modelData = () => models().data;

  onSettled(() => () => { disposed = true; });

  // シートを閉じたときはサブシート・参照も掃除する
  createEffect(() => props.open, (isOpen) => {
    if (!isOpen) {
      setFolderPickerOpen(false);
      dismiss = undefined;
    }
  });

  // フォルダブラウザを開いている間だけホストへ閲覧要求を送る（手入力時はデバウンス）
  createEffect(
    () => ({ open: folderPickerOpen(), path: browsePath(), debounce: browseDebounce(), demo: store.demo(), channel: channel() }),
    ({ open, path, debounce, demo, channel }) => {
      if (!open || !isSessionFolder(path)) {
        setFolders({ loading: false });
        return;
      }
      const runFetch = () => {
        if (demo) {
          setFolders({ loading: false, data: { basePath: path, entries: browseDemoSessionFolders(path, store.items().map(item => item.cwd)) } });
          return () => {};
        }
        if (!channel) {
          setFolders({ loading: false });
          return () => {};
        }
        setFolders({ loading: true });
        let current = true;
        void browseSessionFolders(channel, path).then(
          (entries) => { if (current) setFolders({ loading: false, data: { basePath: path, entries } }); },
          (error: unknown) => {
            if (current) setFolders({ loading: false, error: errorMessage(error, t("フォルダ一覧を取得できませんでした。", "Failed to load folder list.")) });
          },
        );
        return () => { current = false; };
      };
      if (!debounce) return runFetch();
      let cancelFetch: (() => void) | undefined;
      const timer = setTimeout(() => { cancelFetch = runFetch(); }, 240);
      return () => {
        clearTimeout(timer);
        cancelFetch?.();
      };
    },
  );

  createEffect(
    () => ({ choice: choice(), demo: store.demo(), channel: channel(), reload: modelReload() }),
    ({ choice, demo, channel }) => {
      if (lastModelChoice !== choice) {
        lastModelChoice = choice;
        setModel("");
      }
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
        (data) => {
          if (!current) return;
          setModels({ loading: false, data });
          const currentModel = model();
          if (currentModel && !data.choices.some(item => item.id === currentModel)) setModel("");
        },
        (error: unknown) => {
          if (current) setModels({ loading: false, error: errorMessage(error, t("モデル一覧を取得できませんでした。", "Failed to load models.")) });
        },
      );
      return () => { current = false; };
    },
  );

  const runtimeOptions = createMemo<CustomSelectOption[]>(() =>
    agents.map((option) => ({
      value: option,
      label: option === "api" ? t("API 作業", "API Run") : agentLabel(option),
      detail: option === "api" ? "Agent SDK" : option === "claude" ? t("定額プラン", "Subscription") : undefined,
      disabled: !mayUse(option),
    })),
  );

  const modelOptions = createMemo<CustomSelectOption[]>(() => {
    const data = modelData();
    return [
      {
        value: "",
        label: t("ホストの既定", "Host Default"),
        detail: data?.defaultLabel,
      },
      ...(data?.choices ?? []).map((item) => ({
        value: item.id,
        label: item.label,
        detail: item.id !== item.label ? item.id : undefined,
      })),
    ];
  });

  function openFolderPicker(): void {
    setBrowseDebounce(false);
    setBrowsePath(cwd());
    setFolderPickerOpen(true);
  }

  function navigateBrowsePath(path: string, debounce = false): void {
    setBrowseDebounce(debounce);
    setBrowsePath(path);
  }

  function chooseFolder(path: string): void {
    if (!isSessionFolder(path)) return;
    setCwd(path);
    setCreationError(undefined);
    setFolderPickerOpen(false);
  }

  async function create(): Promise<void> {
    const demo = store.demo();
    const url = store.wsUrl();
    const connected = channel();
    const firstPrompt = initialMessage().trim();
    if (starting || !mayCreate() || !firstPrompt || (!demo && !connected)) return;
    const currentHost = () => !disposed && demo === store.demo() && (demo || url === store.wsUrl());
    const selection = choice();
    const draft: NewSessionDraft = {
      cwd: cwd(),
      agent: selection === "api" ? "claude" : selection,
      model: model() || undefined,
      ...(selection === "api" ? { apiAgent: apiConfig() } : {}),
    };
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
    if (!item || !currentHost()) {
      if (!disposed && !props.open) props.onClose(false);
      return;
    }
    const created = item;
    if (!props.open || !dismiss) props.onCreated(created, false, firstPrompt);
    else if (!dismiss(() => props.onCreated(created, true, firstPrompt))) {
      completedWhileClosing = { item: created, message: firstPrompt };
    }
  }

  return (
    <Show when={props.open}>
      <Sheet class="new-session-sheet" title={t("新しい会話", "New Session")} swipeToDismiss swipeDownToDismiss="header"
        origin={() => elementOrigin(document.querySelector<HTMLElement>(".app-bottom-action > button:first-child") ?? undefined)}
        dismissRef={close => { dismiss = close; }}
        actions={<Show when={store.demo()}><span class="new-session-demo">{t("デモ", "Demo")}</span></Show>}
        onClose={() => {
          dismiss = undefined;
          setFolderPickerOpen(false);
          props.onClose(creating());
          if (completedWhileClosing) {
            const pending = completedWhileClosing;
            completedWhileClosing = undefined;
            props.onCreated(pending.item, false, pending.message);
          }
        }}>
        <form class="new-session-form" data-api={api() ? "" : undefined} onSubmit={(event) => { event.preventDefault(); void create(); }}>
          <fieldset class="new-session-fields" disabled={formDisabled()}>
            <div class="new-session-config-grid" data-single={api() ? "true" : undefined}>
              <div class="new-session-picker-field">
                <span class="new-session-label">{t("実行方法", "Runtime")}</span>
                <CustomSelect
                  value={choice()}
                  disabled={formDisabled()}
                  ariaLabel={t("実行方法", "Runtime")}
                  leading={
                    <span class="new-session-agent-badge" data-agent={choice()} aria-hidden="true">
                      {choice() === "api" ? <ApiIcon name="terminal-2" size={16} /> : <SessionAgentMark agent={choice() as NewSessionAgent} />}
                    </span>
                  }
                  options={runtimeOptions()}
                  onChange={value => {
                    setModel("");
                    setCreationError(undefined);
                    setChoice(value as SessionChoice);
                  }}
                />
              </div>

              <Show when={!api()}>
                <div class="new-session-picker-field">
                  <div class="new-session-label-row">
                    <span class="new-session-label">{t("モデル", "Model")}</span>
                    <Show when={models().loading}>
                      <small class="muted">{t("読込中…", "Loading…")}</small>
                    </Show>
                    <Show when={models().error}>
                      <button class="new-session-link" type="button" onClick={() => setModelReload(prev => prev + 1)}>
                        {t("再取得", "Retry")}
                      </button>
                    </Show>
                  </div>
                  <CustomSelect
                    value={model()}
                    disabled={formDisabled() || models().loading}
                    locked={formDisabled()}
                    ariaLabel={t("モデル", "Model")}
                    leadingIcon="cpu"
                    options={modelOptions()}
                    onChange={setModel}
                  />
                </div>
              </Show>
            </div>

            <div class="new-session-folder-field">
              <span class="new-session-label">{t("作業フォルダ", "Working Folder")}</span>
              <button type="button" class="new-session-folder-trigger" onClick={openFolderPicker} disabled={formDisabled()}>
                <ApiIcon name="folder" size={18} class="new-session-folder-icon" />
                <span class="new-session-folder-copy">
                  <strong>{cwd() === "~" || cwd() === "/" ? cwd() : filterFolderName(cwd())}</strong>
                  <small class="mono">{cwd()}</small>
                </span>
                <ApiIcon name="chevron-right" size={15} class="new-session-folder-chevron" />
              </button>
            </div>

            <Show when={api()}>
              <ApiAgentConfigFields value={apiConfig()} disabled={formDisabled()} onChange={setApiConfig} />
            </Show>

            <label class="new-session-prompt">
              <span class="new-session-label">{t("最初の発言", "First Message")}</span>
              <textarea
                rows={4}
                value={initialMessage()}
                placeholder={t("エージェントに伝える内容を入力…", "What would you like to work on?")}
                onInput={(event) => {
                  setInitialMessage(event.currentTarget.value);
                  setCreationError(undefined);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229 && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    void create();
                  }
                }}
              />
            </label>
          </fieldset>

          <footer class="new-session-footer">
            <Show when={creationError()}>{(error) => <p class="error-message" role="alert">{error()}</p>}</Show>
            <Show when={!store.demo() && !channel()}><p class="new-session-status" role="status">{t("ホストに接続すると開始できます。", "Connect to a host to start a session.")}</p></Show>
            <Show when={!mayUse(choice())}><p class="new-session-status" role="status">{t("選択中の実行方法はこのホストでは利用できません。別の実行方法を選んでください。", "The selected runtime is unavailable on this host. Please choose another runtime.")}</p></Show>
            <Show when={api() && !creating()}>
              <p class="new-session-route-note"><ApiIcon name="coins" size={16} />
                {store.demo() ? t("課金なし", "No charges in demo") : t("送信時に Claude API の利用料が発生", "Claude API usage is billed on send")}
              </p>
            </Show>
            <Show when={preparation()}>{text => <p class="new-session-status" role="status">{text()}</p>}</Show>
            <Show when={creating() && !preparation()}><p class="new-session-status">{t("画面を閉じても起動は続きます。", "Startup continues even if you close this sheet.")}</p></Show>
            <button class="new-session-start" type="submit" disabled={!mayCreate()}>
              <span class="new-session-start-label" aria-live="polite">
                {creating()
                  ? (preparation() ? t("準備中…", "Preparing…") : t("起動中…", "Starting…"))
                  : (api() ? t("送信して API 作業を開始", "Send & Start API Run") : t("送信して開始", "Send & Start"))}
              </span>
              <span class="new-session-start-cap" aria-hidden="true">
                <ApiIcon name={creating() ? "loader-2" : "arrow-up-right"} size={20} class={creating() ? "api-agent-progress-icon" : undefined} />
              </span>
            </button>
          </footer>
        </form>
      </Sheet>

      <Show when={folderPickerOpen()}>
        <Sheet
          class="new-session-folder-sheet"
          title={t("作業フォルダを選択", "Select Working Folder")}
          swipeToDismiss
          swipeDownToDismiss="header"
          onClose={() => setFolderPickerOpen(false)}
        >
          <div class="folder-browser-pane">
            <div class="new-session-path-entry">
              <ApiIcon name="folder" size={17} />
              <input
                aria-label={t("作業フォルダのパス", "Working folder path")}
                type="text"
                class="mono"
                value={browsePath()}
                autocapitalize="off"
                autocomplete="off"
                spellcheck="false"
                onInput={(event) => navigateBrowsePath(event.currentTarget.value, true)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229) {
                    event.preventDefault();
                    if (isSessionFolder(browsePath())) chooseFolder(browsePath());
                  }
                }}
              />
              <button type="button" class="folder-browser-select" disabled={!isSessionFolder(browsePath())}
                onClick={() => chooseFolder(browsePath())}>
                {t("決定", "Select")}
              </button>
            </div>
            <Show when={!isSessionFolder(browsePath())}>
              <p class="new-session-status" role="status">
                {t("パスは ", "Path must start with ")}<code>/</code>{t(" または ", " or ")}<code>~/</code>{t(" から入力してください。", ".")}
              </p>
            </Show>

            <div class="new-session-folder-nav" role="group" aria-label={t("フォルダ移動", "Folder navigation")}>
              <button type="button" onClick={() => navigateBrowsePath(home())}>
                <span class="mono folder-nav-glyph" aria-hidden="true">~</span>
                <span>{t("ホーム", "Home")}</span>
              </button>
              <button type="button" disabled={!browseParent()} onClick={() => {
                const p = browseParent();
                if (p) navigateBrowsePath(p);
              }}>
                <span class="mono folder-nav-glyph" aria-hidden="true">↑</span>
                <span>{t("上へ", "Up")}</span>
              </button>
              <button type="button" disabled={browsePath() === "/"} onClick={() => navigateBrowsePath("/")}>
                <span class="mono folder-nav-glyph" aria-hidden="true">/</span>
                <span>{t("ルート", "Root")}</span>
              </button>
            </div>

            <Show when={recentFolders().length > 0}>
              <div class="folder-browser-section">
                <h4 class="folder-browser-heading">{t("最近の作業フォルダ", "Recent Folders")}</h4>
                <ul class="new-session-folder-list">
                  <For each={recentFolders().slice(0, 5)}>{recent => (
                    <li>
                      <button type="button" data-selected={recent === cwd() ? "true" : undefined}
                        onClick={() => chooseFolder(recent)}>
                        <ApiIcon name="folder" size={16} />
                        <span class="folder-browser-row-copy">
                          <strong>{recent === "~" || recent === "/" ? recent : filterFolderName(recent)}</strong>
                          <small class="mono">{recent}</small>
                        </span>
                        <Show when={recent === cwd()} fallback={<ApiIcon name="chevron-right" size={14} />}>
                          <ApiIcon name="check" size={14} class="folder-browser-check" />
                        </Show>
                      </button>
                    </li>
                  )}</For>
                </ul>
              </div>
            </Show>

            <div class="folder-browser-section">
              <h4 class="folder-browser-heading">{t("サブフォルダ", "Subfolders")}</h4>
              <Show when={folders().loading}><p class="new-session-status" role="status">{t("フォルダ一覧を読み込み中…", "Loading folders…")}</p></Show>
              <Show when={folders().error}>{error => <p class="new-session-status error-message" role="alert">{error()}</p>}</Show>
              <Show when={folders().data}>{result => (
                <Show when={result().entries.length > 0}
                  fallback={<p class="new-session-status mono" role="status">—</p>}>
                  <ul class="new-session-folder-list" aria-label={t("サブフォルダ", "Subfolders")}>
                    <For each={result().entries}>{name => (
                      <li>
                        <button type="button" onClick={() => navigateBrowsePath(childSessionFolder(result().basePath, name))}>
                          <ApiIcon name="folder" size={16} />
                          <span class="mono">{name}</span>
                          <ApiIcon name="chevron-right" size={14} />
                        </button>
                      </li>
                    )}</For>
                  </ul>
                </Show>
              )}</Show>
            </div>
          </div>
        </Sheet>
      </Show>
    </Show>
  );
}
