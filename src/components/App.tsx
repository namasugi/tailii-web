import { createEffect, createMemo, createSignal, lazy, Loading, onSettled } from "solid-js";
import { For, Match, Show, Switch } from "@solidjs/web";
import { isNearLimit, usageCockpit } from "../domain/accountUsageDisplay";
import { noticeCategories } from "../domain/notices";
import type { SessionListItem } from "../domain/sessionFilters";
import { syncDocumentLang, t } from "../i18n/locale";
import type { DirectApiProvider } from "../protocol/directApiWire";
import type { AppStore } from "../stores/appStore";
import { createAudioStore } from "../stores/audioStore";
import { createDirectApiStore, type DirectApiSnapshot } from "../stores/directApiStore";
import { createFileBrowserStore } from "../stores/fileBrowserStore";
import { createGitDiffStore } from "../stores/gitDiffStore";
import { basenameFromPath, createImagePreviewStore } from "../stores/imagePreviewStore";
import { createMediaPlayerStore } from "../stores/mediaPlayerStore";
import { createMinimizeStore, type MinimizedKind } from "../stores/minimizeStore";
import { createWebPreviewStore } from "../stores/webPreviewStore";
import { ApiIcon } from "./ApiIcon";
import { createConversationHistory } from "./conversationHistory";
import { bindKeyboardDragDismiss } from "./keyboardDragDismiss";
import { KyubiStageSlot, type KyubiStageProps } from "./KyubiStageSlot";
import type { MinimizedItemSummary } from "./MinimizedDock";
import { bindSearchScroll } from "./searchScroll";
import { SessionListSection } from "./SessionListSection";
import { recoveryLabels } from "./sessionRecovery";
import { isSheetBackgroundVisible, Sheet } from "./Sheet";
import { SheetContext, type SheetReveal } from "./sheetContext";
import { withViewTransition } from "./viewTransition";
import { elementOrigin } from "../motion/origin";
import { Ticker } from "../motion/Ticker";

const AccountUsageSheet = lazy(() => import("./AccountUsageSheet"), { export: "AccountUsageSheet" });
const ConnectionSheet = lazy(() => import("./ConnectionSheet"), { export: "ConnectionSheet" });
const DirectApiSheet = lazy(() => import("./DirectApiSheet"), { export: "DirectApiSheet" });
const FileBrowserSheet = lazy(() => import("./FileBrowserSheet"), { export: "FileBrowserSheet" });
const GitDiffSheet = lazy(() => import("./GitDiffSheet"), { export: "GitDiffSheet" });
const ImagePreviewSheet = lazy(() => import("./ImagePreviewSheet"), { export: "ImagePreviewSheet" });
const MediaPlayerOverlay = lazy(() => import("./MediaPlayerOverlay"), { export: "MediaPlayerOverlay" });
const MinimizedDock = lazy(() => import("./MinimizedDock"), { export: "MinimizedDock" });
const NewSessionSheet = lazy(() => import("./NewSessionSheet"), { export: "NewSessionSheet" });
const NoticePreferencesSheet = lazy(() => import("./NoticePreferencesSheet"), { export: "NoticePreferencesSheet" });
const NoticesSheet = lazy(() => import("./NoticesSheet"), { export: "NoticesSheet" });
const SessionDetailSheet = lazy(() => import("./SessionDetailSheet"), { export: "SessionDetailSheet" });
const SettingsSheet = lazy(() => import("./SettingsSheet"), { export: "SettingsSheet" });
const AuthSheet = lazy(() => import("./AuthSheet"), { export: "AuthSheet" });
const WebPreviewOverlay = lazy(() => import("./WebPreviewOverlay"), { export: "WebPreviewOverlay" });

type Plane = "usage" | "notices" | "settings" | "connection";
type DirectApiEntry = { opener: HTMLElement; draft: string; provider: DirectApiProvider; sourceTitle?: string; history?: boolean };

function connectionLabel(status: ReturnType<AppStore["status"]>): string {
  switch (status) {
    case "connecting": return t("接続中", "Connecting");
    case "reconnecting": return t("再接続中", "Reconnecting");
    case "connected": return t("接続済み", "Connected");
    case "disconnected": return t("未接続", "Disconnected");
  }
}

function paneLabel(name: Plane): string {
  switch (name) {
    case "usage": return t("使用量", "Usage");
    case "notices": return t("通知", "Notices");
    case "settings": return t("環境設定", "Preferences");
    case "connection": return t("接続設定", "Connection");
  }
}

function recoveryCode(phase: NonNullable<SessionListItem["recovery"]>): string {
  switch (phase) {
    case "reconnecting": return t("再接続中", "RETRY");
    case "stale": return t("復旧待ち", "STALE");
    case "syncing": return t("状態確認", "SYNC");
  }
}

function TailiiHeading(props: { waiting: boolean }) {
  return (
    <h1 class="tailii-heading">
      <img src={`${import.meta.env.BASE_URL}tailii-logo.svg${props.waiting ? "#waiting" : ""}`} width="125" height="30" alt="TAILII" />
    </h1>
  );
}

export function App(props: { store: AppStore }) {
  const store = props.store;
  const audio = createAudioStore();
  const [plane, setPlane] = createSignal<{ name: Plane; opener: HTMLElement }>();
  const [preferences, setPreferences] = createSignal(false);
  const [detailOpen, setDetailOpen] = createSignal(false);
  const [searchActive, setSearchActive] = createSignal(false);
  const [directApiEntry, setDirectApiEntry] = createSignal<DirectApiEntry>();
  const [apiSnapshot, setApiSnapshot] = createSignal<DirectApiSnapshot>({ conversations: [], available: false, loading: true });
  const directApi = createDirectApiStore(setApiSnapshot);
  const wsSocket = () => !store.demo() && store.status() === "connected" ? store.newSessionSocket() : undefined;
  const wireVersion = () => store.hello()?.v ?? 2;
  const resolveHttpBase = () => {
    try {
      const url = new URL(store.wsUrl());
      if (typeof window !== "undefined" && url.host === window.location.host) return "";
      const proto = url.protocol === "wss:" ? "https:" : "http:";
      return `${proto}//${url.host}`;
    } catch {
      return "";
    }
  };
  const imagePreview = createImagePreviewStore(wsSocket, wireVersion, store.demo);
  const fileBrowser = createFileBrowserStore(wsSocket, wireVersion, store.demo);
  const gitDiff = createGitDiffStore(wsSocket, wireVersion, store.demo);
  const mediaPlayer = createMediaPlayerStore(wsSocket, wireVersion, store.demo, resolveHttpBase);
  const webPreview = createWebPreviewStore(wsSocket, wireVersion, store.demo, resolveHttpBase);
  const minimize = createMinimizeStore();
  let insertPathToChat: ((path: string) => void) | undefined;
  const apiPending = createMemo(() => apiSnapshot().conversations.filter(thread => thread.turns.some(turn => turn.state === "running")).length);
  const apiWaiting = () => !store.demo() && !apiSnapshot().available;
  const detailHistory = createConversationHistory(window, () => {
    setDetailOpen(false);
    store.closeDetail();
    void audio.playSfx("sheetClose");
  });
  const [newSession, setNewSession] = createSignal<"closed" | "open" | "background">("closed");
  const [authOpen, setAuthOpen] = createSignal(false);
  const [pinCue, setPinCue] = createSignal<KyubiStageProps["pinCue"]>();
  let shell!: HTMLElement;
  let revealTails: SheetReveal | undefined;
  const sheetContext = {
    registerHistory: detailHistory.registerSheet,
    revealBackground: (phase: Parameters<SheetReveal>[0]) => revealTails?.(phase),
  };
  let noticesPane!: HTMLDivElement;
  const noticeTabs: HTMLButtonElement[] = [];
  const recovery = () => store.demo() ? undefined : store.recovery();
  const status = () => store.demo() ? "demo" : store.status();
  const recoveryLabel = () => {
    const phase = recovery();
    return phase && recoveryLabels[phase];
  };
  const statusCode = () => {
    const phase = recovery();
    return phase ? recoveryCode(phase)
      : ({ demo: "DEMO", connected: "LIVE", connecting: "SYNC", reconnecting: "SYNC", disconnected: "OFF" })[status()];
  };
  const usagePeak = createMemo(() => {
    const measured = usageCockpit(store.usage()).flatMap(specimen => specimen.max === undefined ? [] : [specimen.max]);
    return measured.length > 0 ? Math.round(Math.max(...measured)) : undefined;
  });
  const usageHot = () => isNearLimit(usagePeak() ?? 0);
  const connected = () => store.status() === "connected" || store.demo();
  onSettled(detailHistory.listen);
  onSettled(() => directApi.dispose);
  onSettled(() => () => audio.dispose());
  onSettled(() => {
    syncDocumentLang();
    const unlockOnGesture = () => {
      const prefs = audio.preferences();
      if (!prefs.sfxEnabled && !prefs.voiceEnabled) return;
      void audio.unlock();
    };
    document.addEventListener("pointerdown", unlockOnGesture, true);
    document.addEventListener("touchstart", unlockOnGesture, { capture: true, passive: true });
    document.addEventListener("touchend", unlockOnGesture, { capture: true, passive: true });
    document.addEventListener("keydown", unlockOnGesture, true);
    return () => {
      document.removeEventListener("pointerdown", unlockOnGesture, true);
      document.removeEventListener("touchstart", unlockOnGesture, true);
      document.removeEventListener("touchend", unlockOnGesture, true);
      document.removeEventListener("keydown", unlockOnGesture, true);
    };
  });
  createEffect(() => {
    const demo = store.demo();
    const status = store.status();
    return { endpoint: demo ? "demo" : store.wsUrl(), demo, v: store.hello()?.v ?? 1,
      client: !demo && status === "connected" ? store.newSessionSocket() : undefined };
  }, ({ endpoint, demo, client, v }) => directApi.configure(endpoint, demo, client, v));
  createEffect(searchActive, (active) => active ? bindSearchScroll(shell) : undefined);
  onSettled(() => {
    const root = document.documentElement;
    const fromPointer = () => root.setAttribute("data-tailii-pointer", "");
    const fromKeyboard = () => root.removeAttribute("data-tailii-pointer");
    const activation = (event: MouseEvent) => {
      if (event.detail === 0) fromKeyboard();
    };
    document.addEventListener("pointerdown", fromPointer, true);
    document.addEventListener("keydown", fromKeyboard, true);
    document.addEventListener("click", activation, true);
    return () => {
      document.removeEventListener("pointerdown", fromPointer, true);
      document.removeEventListener("keydown", fromKeyboard, true);
      document.removeEventListener("click", activation, true);
      fromKeyboard();
    };
  });
  onSettled(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    const touch = window.matchMedia("(pointer: coarse)");
    let restingHeight = window.innerHeight;
    let layoutWidth = window.innerWidth;
    let visibleHeight = Math.floor(viewport.height);
    let keyboardOpen = false;
    let settleTimer: number | undefined;
    const positionSearch = () => {
      root.style.setProperty("--tailii-search-top", keyboardOpen ? `${viewport.offsetTop}px` : "");
    };
    const fitKeyboard = () => {
      window.clearTimeout(settleTimer);
      const focused = document.activeElement;
      const editing = focused?.matches("textarea, input:not([type=radio], [type=checkbox], [type=button]), [contenteditable=true]");
      const height = window.innerHeight;
      const width = window.innerWidth;
      const visible = Math.floor(viewport.height);
      const resized = visible !== visibleHeight || width !== layoutWidth;
      if (width !== layoutWidth || (!editing && !keyboardOpen) || height > restingHeight) restingHeight = height;
      layoutWidth = width;
      visibleHeight = visible;
      // ブラウザーの拡大中は通常のレイアウトを保つ。
      const atNormalScale = Math.abs(viewport.scale - 1) < .01;
      const keyboardResized = visible < height - 75 || (touch.matches && height < restingHeight - 1);
      keyboardOpen = atNormalScale && keyboardResized && (!!editing || keyboardOpen);
      root.toggleAttribute("data-tailii-keyboard", keyboardOpen);
      root.style.setProperty("--tailii-app-height", keyboardOpen && visible < height ? `${visible}px` : "");
      root.style.setProperty(
        "--tailii-keyboard-inset",
        keyboardOpen && visible < height ? `${Math.max(0, Math.round(height - visible - viewport.offsetTop))}px` : "",
      );
      positionSearch();
      // 検索欄は可視領域の上部に留める。外側の領域をスクロールしてフォーカスを追わない。
      if (focused && editing && resized && atNormalScale && !focused.matches(".session-search input")) {
        focused.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
      // フォーカスが先に外れても、キーボードが閉じ切るまで下の帯を待たせる。
      if (!editing && keyboardOpen) {
        settleTimer = window.setTimeout(() => {
          keyboardOpen = false;
          fitKeyboard();
        }, 480);
      }
    };
    viewport.addEventListener("resize", fitKeyboard);
    viewport.addEventListener("scroll", positionSearch);
    window.addEventListener("resize", fitKeyboard);
    document.addEventListener("focusin", fitKeyboard);
    const afterFocusChange = () => queueMicrotask(fitKeyboard);
    document.addEventListener("focusout", afterFocusChange);
    return () => {
      viewport.removeEventListener("resize", fitKeyboard);
      viewport.removeEventListener("scroll", positionSearch);
      window.removeEventListener("resize", fitKeyboard);
      document.removeEventListener("focusin", fitKeyboard);
      document.removeEventListener("focusout", afterFocusChange);
      window.clearTimeout(settleTimer);
      root.style.removeProperty("--tailii-app-height");
      root.style.removeProperty("--tailii-keyboard-inset");
      root.style.removeProperty("--tailii-search-top");
      root.removeAttribute("data-tailii-keyboard");
    };
  });
  onSettled(() => bindKeyboardDragDismiss());

  let pendingSeeded = false;
  let seenPendingIds = new Set<string>();
  let itemsSeeded = false;
  let prevItems = new Map<string, { running: boolean; error?: string }>();
  let noticesSeeded = false;
  let seenNoticeIds = new Set<string>();
  let connectionInitialized = false;
  let prevConnectionStatus: ReturnType<AppStore["status"]> | undefined;

  createEffect(() => store.demo() ? "demo" : store.wsUrl(), () => {
    pendingSeeded = false;
    seenPendingIds.clear();
    itemsSeeded = false;
    prevItems.clear();
    noticesSeeded = false;
    seenNoticeIds.clear();
    connectionInitialized = false;
    prevConnectionStatus = undefined;
    setNewSession("closed");
    setDirectApiEntry(undefined);
    setSearchActive(false);
    imagePreview.closeAll();
    fileBrowser.closeAll();
    gitDiff.close();
    mediaPlayer.close();
    webPreview.closeAll();
    minimize.clear();
    detailHistory.close();
  });
  let wasDisconnected = false;
  createEffect(() => store.status(), (currentStatus) => {
    if (currentStatus === "disconnected" || currentStatus === "reconnecting") {
      wasDisconnected = true;
    } else if (currentStatus === "connected" && wasDisconnected) {
      wasDisconnected = false;
      webPreview.reconnectTunnels();
    }
  });
  createEffect(
    () => ({ demo: store.demo(), status: store.status() }),
    ({ demo, status: currentStatus }) => {
      if (demo) {
        connectionInitialized = false;
        prevConnectionStatus = undefined;
        return;
      }
      if (!connectionInitialized) {
        connectionInitialized = true;
        prevConnectionStatus = currentStatus;
        return;
      }
      if (currentStatus === "connected" && (prevConnectionStatus === "disconnected" || prevConnectionStatus === "reconnecting")) {
        void audio.notifyEvent("connected");
      } else if (currentStatus === "disconnected" && prevConnectionStatus === "connected") {
        void audio.notifyEvent("disconnected");
      }
      prevConnectionStatus = currentStatus;
    },
  );
  createEffect(
    () => ({ connected: connected(), entries: store.pending() }),
    ({ connected: isConnected, entries }) => {
      if (!isConnected) {
        pendingSeeded = false;
        seenPendingIds.clear();
        return;
      }
      const currentIds = new Set(entries.map((entry) => `${entry.kind}:${entry.session}:${entry.id}`));
      if (!pendingSeeded) {
        pendingSeeded = true;
        seenPendingIds = currentIds;
        return;
      }
      for (const entry of entries) {
        const key = `${entry.kind}:${entry.session}:${entry.id}`;
        if (!seenPendingIds.has(key)) {
          void audio.notifyEvent(entry.kind === "question" ? "question" : "approval");
          break;
        }
      }
      seenPendingIds = currentIds;
    },
  );
  createEffect(
    () => ({ connected: connected(), items: store.items() }),
    ({ connected: isConnected, items }) => {
      if (!isConnected) {
        itemsSeeded = false;
        prevItems.clear();
        return;
      }
      const nextMap = new Map<string, { running: boolean; error?: string }>();
      for (const item of items) {
        nextMap.set(item.key, { running: (item.busy || item.running > 0) && !item.recovery, error: item.error });
      }
      if (!itemsSeeded) {
        if (items.length > 0) itemsSeeded = true;
        prevItems = nextMap;
        return;
      }
      let firedError = false;
      let firedComplete = false;
      for (const item of items) {
        if (item.recovery) continue;
        const prev = prevItems.get(item.key);
        const nowRunning = item.busy || item.running > 0;
        if (prev?.running && !nowRunning) {
          if (item.error) firedError = true;
          else if (!item.turn) firedComplete = true;
        } else if (item.error && item.error !== prev?.error) {
          firedError = true;
        }
      }
      prevItems = nextMap;
      if (firedError) void audio.notifyEvent("error");
      else if (firedComplete) void audio.notifyEvent("complete");
    },
  );
  createEffect(() => store.noticeRows(), (rows) => {
    const currentIds = new Set(rows.map((row) => row.id));
    if (!noticesSeeded) {
      noticesSeeded = true;
      seenNoticeIds = currentIds;
      return;
    }
    for (const row of rows) {
      if (seenNoticeIds.has(row.id) || !row.unread) continue;
      const category = row.kind === "sessionCleanup" || row.kind === "worktreeCleanup" ? "cleanup" : row.kind;
      if (store.noticePreference(category) === "bell") {
        void audio.notifyEvent("notice");
        break;
      }
    }
    seenNoticeIds = currentIds;
  });
  createEffect(() => !!store.detail(), (hasDetail) => {
    if (!hasDetail && detailOpen()) detailHistory.close();
  });
  const tails = createMemo(() => store.tailSlots());
  const hiddenNoticeCount = createMemo(() =>
    noticeCategories.filter(({ kind }) => store.noticePreference(kind) === "hidden").length);
  const preferredPending = (entries: ReturnType<typeof store.pending>) =>
    entries.find((entry) => entry.kind === "approval") ?? entries.find((entry) => entry.kind === "question");
  const pendingFor = (item: SessionListItem) => preferredPending(store.pending().filter((entry) =>
    entry.session === item.sessionId || entry.session === item.sessionName));
  const stagePending = createMemo(() => {
    const pending = preferredPending(store.pending());
    if (!pending) return;
    const item = store.items().find((row) =>
      row.sessionId === pending.session || row.sessionName === pending.session);
    return { ...pending, item };
  });
  const brandWaiting = createMemo(() => connected() && !!stagePending());
  const blurSearch = () => {
    const active = document.activeElement;
    if (active instanceof HTMLInputElement && active.matches(".session-search input")) active.blur();
  };
  const open = (next: Plane, opener: HTMLElement) => {
    blurSearch();
    setPreferences(false);
    if (next === "usage" && connected()) store.refreshUsage();
    if (next === "notices") store.openNotices();
    setPlane({ name: next, opener });
    void audio.playSfx("sheetOpen");
  };
  const closePlane = () => {
    if (plane()?.name === "notices") store.closeNotices();
    setPlane(undefined);
    void audio.playSfx("sheetClose");
  };
  const showDetail = (item: SessionListItem) => {
    blurSearch();
    store.openDetail(item);
    setDetailOpen(true);
  };
  const openDetail = (item: SessionListItem) => {
    void audio.playSfx("tap");
    const key = item.key;
    detailHistory.open(() => showDetail(item), () => {
      const current = store.items().find(row => row.key === key)
        ?? store.bodySearch().items.find(row => row.key === key);
      if (!current || plane()) return false;
      showDetail(current);
      return true;
    });
  };
  const togglePinFromList = (item: SessionListItem) => {
    if (store.togglePin(item)) {
      setPinCue({ key: item.key });
      void audio.notifyEvent("pin");
    } else {
      void audio.playSfx("tap");
    }
  };
  const openPreferences = (next: boolean) => {
    if (next !== preferences()) withViewTransition(() => setPreferences(next), () => noticesPane, next ? "forward" : "back");
  };
  const operationAlert = () => (
    <Show when={store.operationError()}>
      {(error) => (
        <div class="app-alert operation-alert">
          <p class="error-message" role="alert">{error()}</p>
          <button class="icon-button" aria-label={t("操作エラーを閉じる", "Dismiss error")} onClick={() => store.clearOperationError()}>×</button>
        </div>
      )}
    </Show>
  );

  return (
    <main ref={shell} class="app-shell" data-search-active={searchActive() ? "" : undefined}>
      <div class="app-main">
        <header class="app-header" data-view="tail">
          <TailiiHeading waiting={brandWaiting()} />
          <div class="header-actions">
            <button type="button" class="header-usage mono" data-opens="usage" data-hot={usageHot() ? "true" : undefined}
              aria-label={usagePeak() === undefined
                ? t("使用量を開く", "Open usage")
                : t(`使用量を開く、最大${usagePeak()}%`, `Open usage, peak ${usagePeak()}%`)}
              onClick={(event) => open("usage", event.currentTarget)}>
              <span class="header-usage-gauge" aria-hidden="true" style={{ "--header-meter": `${usagePeak() ?? 0}%` }}><i /></span>
              <Show when={usagePeak() !== undefined} fallback={<span>{t("使用量", "Usage")}</span>}>
                <Ticker value={`${usagePeak()}%`} />
              </Show>
            </button>
            <button type="button" class="header-notices" data-opens="notices"
              aria-label={store.unreadBell() ? t("通知、未読あり", "Notices, unread") : t("通知", "Notices")}
              onClick={(event) => open("notices", event.currentTarget)}>
              <span class="header-icon header-icon-bell" aria-hidden="true" />
              <Show when={store.unreadBell()}><span class="bell-unread" aria-hidden="true" /></Show>
            </button>
            <button type="button" class="header-settings" data-opens="settings"
              aria-label={t("環境設定", "Preferences")}
              onClick={(event) => open("settings", event.currentTarget)}>
              <span class="header-icon header-icon-settings" aria-hidden="true" />
            </button>
            <button type="button" class="connection-button mono" data-opens="connection"
              data-status={recovery() ? "reconnecting" : status()} data-recovery={recovery()}
              aria-label={t("接続設定、", "Connection, ") + (recoveryLabel() ?? (store.demo() ? t("デモ", "Demo") : connectionLabel(store.status())))}
              onClick={(event) => open("connection", event.currentTarget)}>{statusCode()}</button>
          </div>
          <span class="visually-hidden" role="status">{recoveryLabel()}</span>
        </header>
        <Show when={!store.demo() && !recovery() && (store.connectionError()
          || store.status() === "disconnected" || store.status() === "reconnecting")}>
          <div class="app-alert connection-alert">
            <Show when={store.connectionError()}>
              {(error) => <p class="error-message" role="alert">{error()}</p>}
            </Show>
            <button class="action-button" type="button" onClick={() => store.setDemo(true)}>{t("デモモードで試す", "Try Demo Mode")}</button>
          </div>
        </Show>
        {operationAlert()}
        <div class="app-plane" id="app-plane" role="region" aria-label={t("会話", "Sessions")}>
          <KyubiStageSlot slots={tails()} total={store.items().length} pending={stagePending()}
            pinCue={pinCue()} voiceCue={audio.lastVoiceCue()} voiceAmplitude={audio.voiceAmplitude}
            onStanceChange={(next) => { void audio.notifyEvent(next === "stand" ? "stand" : "lie"); }}
            onOpen={openDetail} revealRef={(reveal) => { revealTails = reveal; }}
            isUncovered={isSheetBackgroundVisible} />
          <SessionListSection
            items={store.items()}
            filteredItems={store.filteredItems()}
            filters={store.filters()}
            filterTabs={store.filterTabs()}
            activeFilterTabId={store.activeFilterTabId()}
            modifiedFilterTabId={store.modifiedFilterTabId()}
            openSessionKey={store.detail()?.key}
            searchActive={searchActive()}
            bodySearch={store.bodySearch()}
            canSearchBody={connected()}
            onFilters={store.setFilters}
            onApplyFilterTab={store.applyFilterTab}
            onSaveFilterTab={store.saveFilterTab}
            onUpdateFilterTab={store.updateFilterTab}
            onRenameFilterTab={store.renameFilterTab}
            onRemoveFilterTab={store.removeFilterTab}
            onQuery={store.setQuery}
            onSearchActive={setSearchActive}
            onSearchBody={store.searchBody}
            onOpen={openDetail}
            onTogglePin={togglePinFromList}
            onMarkRead={store.markRead}
            onClearCache={(item) => {
              store.clearSessionCache(item);
              void audio.playSfx("tap");
            }}
            onKillSession={(item) => {
              void audio.playSfx("tap");
              return store.killSession(item);
            }}
            onDeleteSession={(item) => {
              void audio.playSfx("tap");
              return store.deleteConversation(item);
            }}
            onRenameSession={store.renameSession}
          />
        </div>
      </div>
      <footer class="app-bottom-action direct-api-entry">
        <button type="button" onClick={() => {
          void audio.playSfx("sheetOpen");
          setNewSession("open");
        }}>{t("新しい会話", "New Session")}<span aria-hidden="true">＋</span></button>
        <button type="button" class="direct-api-entry-button" aria-haspopup="dialog"
          data-waiting={apiWaiting() ? "true" : undefined}
          aria-label={apiWaiting()
            ? t("直接 API、接続待ち", "Direct API, waiting for connection")
            : apiPending()
              ? t(`直接 API、${apiPending()}件処理中`, `Direct API, ${apiPending()} running`)
              : undefined}
          onClick={event => {
            void audio.playSfx("sheetOpen");
            setDirectApiEntry({
              opener: event.currentTarget, draft: "", provider: "claude", history: apiPending() > 0,
            });
          }}>
          <ApiIcon name={apiWaiting() ? "plug-connected-x" : "bolt"} size={21} />
          <span class="direct-api-entry-label">
            {t("直接 API", "Direct API")}
            <Show when={apiWaiting()}><small aria-hidden="true">{t("接続待ち", "Offline")}</small></Show>
          </span>
          <Show when={!apiWaiting() && apiPending()}>{count => <small aria-hidden="true">{count()}</small>}</Show>
        </button>
      </footer>
      <SheetContext value={sheetContext}>
        <Loading fallback={null}>
        <Show when={plane()} keyed>{(current) => (
          <Sheet title={paneLabel(current.name)} class="app-plane-sheet" onClose={closePlane} swipeToDismiss
            origin={() => elementOrigin(current.opener)}
            headerClass="app-header" returnFocus={current.opener} header={(dismiss) => <>
              <TailiiHeading waiting={brandWaiting()} />
              <h2 class="header-pane-title" data-morph-fade="">{paneLabel(current.name)}</h2>
              <button class="header-return" type="button" autofocus onClick={() => dismiss()} aria-label={t("会話一覧に戻る", "Back to sessions")}
                data-morph-fade="">
                <span class="header-icon header-icon-back" aria-hidden="true" />{t("会話", "Sessions")}
              </button>
            </>}>
            {operationAlert()}
            <Switch>
              <Match when={current.name === "connection"}>
                <ConnectionSheet
                  status={store.status()}
                  demo={store.demo()}
                  wsUrl={store.wsUrl()}
                  defaultWsUrl={store.defaultWsUrl}
                  connectionError={store.connectionError()}
                  hello={store.hello()}
                  onConnect={store.connect}
                  onDisconnect={store.disconnect}
                  onResetUrl={store.resetUrl}
                  onDemo={store.setDemo}
                  onOpenAuth={() => { setAuthOpen(true); void audio.playSfx("sheetOpen"); }}
                />
              </Match>
              <Match when={current.name === "settings"}>
                <SettingsSheet
                  audio={audio}
                  onOpenAuth={() => { setAuthOpen(true); void audio.playSfx("sheetOpen"); }}
                  webUpdate={connected() ? store.webUpdate() : undefined}
                  onSetWebAutoUpdate={store.setWebAutoUpdate}
                />
              </Match>
              <Match when={current.name === "usage"}>
                <AccountUsageSheet
                  usage={store.usage()}
                  loadingScopes={store.usageLoadingScopes()}
                  hostAgyAvailable={store.hello()?.agyAvailable}
                  transportError={store.usageError()}
                  isConnected={connected()}
                  cliUpdates={store.cliUpdates()}
                  cliUpdatePending={store.cliUpdatePending()}
                  cliUpdateSupported={{ claude: !!store.hello()?.claudeUpdate, codex: !!store.hello()?.codexUpdate }}
                  onCheckCLIUpdate={(agent) => store.requestUpdate(agent, "check")}
                  onApplyCLIUpdate={(agent) => store.requestUpdate(agent, "apply")}
                  onRefresh={store.refreshUsage}
                />
              </Match>
              <Match when={current.name === "notices"}>
                <div class="notice-modes" role="tablist" aria-label={t("お知らせの表示", "Notice view")}>
                  <For each={[0, 1] as const}>{(tabIndex) => {
                    const selected = () => preferences() === (tabIndex === 1);
                    return (
                      <button type="button" role="tab" id={`notice-tab-${tabIndex}`} aria-controls="notice-mode"
                        ref={(button) => { noticeTabs[tabIndex] = button; }}
                        aria-selected={selected() ? "true" : "false"} tabindex={selected() ? 0 : -1}
                        onClick={() => openPreferences(tabIndex === 1)} onKeyDown={(event) => {
                          const next = event.key === "Home" ? 0 : event.key === "End" ? 1
                            : event.key === "ArrowLeft" || event.key === "ArrowRight" ? 1 - tabIndex : undefined;
                          if (next === undefined) return;
                          event.preventDefault();
                          noticeTabs[next]?.focus();
                          openPreferences(next === 1);
                        }}>{tabIndex === 0 ? t("瓦版", "Feed") : t("配電盤", "Rules")}</button>
                    );
                  }}</For>
                </div>
                <div id="notice-mode" ref={noticesPane} role="tabpanel" aria-labelledby={`notice-tab-${preferences() ? 1 : 0}`}>
                  <Show when={!preferences()} fallback={
                    <NoticePreferencesSheet preference={store.noticePreference} onPreference={store.setNoticePreference} />
                  }>
                    <NoticesSheet
                      rows={store.noticeRows()}
                      unreadIds={store.openedNoticeIds()}
                      hiddenCategoryCount={hiddenNoticeCount()}
                      canUpdate={(row) => {
                        if (!connected()) return false;
                        if (row.target === "claude") return !!store.hello()?.claudeUpdate && !store.cliUpdatePending().has("claude");
                        if (row.target === "codex") return !!store.hello()?.codexUpdate && !store.cliUpdatePending().has("codex");
                        if (row.target === "web") return !!store.webUpdate()?.supervised && store.webUpdate()?.state !== "updating";
                        return false;
                      }}
                      onUpdate={(row) => {
                        if (row.target === "claude" || row.target === "codex") store.requestUpdate(row.target);
                        else if (row.target === "web") store.applyWebUpdate();
                      }}
                      onPreferences={() => {
                        openPreferences(true);
                        noticeTabs[1]?.focus();
                      }}
                    />
                  </Show>
                </div>
              </Match>
            </Switch>
          </Sheet>
        )}</Show>
        <Show when={detailOpen() && store.detail()}>
          {(item) => <SessionDetailSheet
            item={item()}
            store={store}
            pending={pendingFor(item())}
            onAudioSfx={(id) => { void audio.playSfx(id); }}
            onAudioEvent={(event) => { void audio.notifyEvent(event); }}
            onClose={detailHistory.close}
            onOpenDirectApi={(draft, opener) => setDirectApiEntry({ opener, draft,
              provider: item().agent === "codex" ? "openai" : "claude", sourceTitle: item().title })}
            onOpenImages={(items, idx, tabId) => {
              minimize.removeKind("images");
              imagePreview.openGallery(items, idx, tabId);
            }}
            onOpenFile={(path, line) => {
              minimize.removeKind("files");
              fileBrowser.open(item().cwd || "/", path === item().cwd ? { path } : { file: path, line });
            }}
            onOpenDiff={(cwd) => gitDiff.open(cwd)}
            onOpenMedia={(path) => {
              minimize.removeKind("media");
              mediaPlayer.open(path);
            }}
            onOpenWebPreview={(target, kind) => {
              minimize.removeKind("web");
              if (target) webPreview.open(target, kind);
              else webPreview.openServerPanel();
            }}
            insertPathRef={fn => { insertPathToChat = fn; }}
          />}
        </Show>
        <Show when={imagePreview.presented()}>
          <ImagePreviewSheet
            store={imagePreview}
            onMinimize={() => {
              imagePreview.minimize();
              minimize.addKind("images");
            }}
          />
        </Show>
        <Show when={fileBrowser.presented()}>
          <FileBrowserSheet
            store={fileBrowser}
            onMinimize={() => {
              fileBrowser.minimize();
              minimize.addKind("files");
            }}
            onOpenImages={(items, idx, tabId) => {
              minimize.removeKind("images");
              imagePreview.openGallery(items, idx, tabId);
            }}
            onOpenMedia={(path, playlist) => {
              minimize.removeKind("media");
              mediaPlayer.open(path, playlist);
            }}
            onOpenHtml={(path) => {
              minimize.removeKind("web");
              webPreview.open(path, "html");
            }}
            onInsertPath={detailOpen() ? (path => insertPathToChat?.(path)) : undefined}
          />
        </Show>
        <Show when={gitDiff.presented()}>
          <GitDiffSheet
            store={gitDiff}
            onAskCommit={detailOpen() ? (prompt => { void store.chat.send(prompt); }) : undefined}
          />
        </Show>
        <Show when={directApiEntry()} keyed>{entry => (
          <DirectApiSheet api={directApi} snapshot={apiSnapshot()} demo={store.demo()} opener={entry.opener}
            initialDraft={entry.draft} initialProvider={entry.provider} initialHistory={entry.history}
            sourceTitle={entry.sourceTitle} onClose={() => {
              setDirectApiEntry(undefined);
              void audio.playSfx("sheetClose");
            }} />
        )}</Show>
        <Show when={authOpen()}>
          <AuthSheet
            open={authOpen()}
            store={store.auth}
            connected={connected()}
            demo={store.demo()}
            onClose={() => {
              setAuthOpen(false);
              void audio.playSfx("sheetClose");
            }}
          />
        </Show>
        <Show when={newSession() !== "closed"}>
          <NewSessionSheet store={store} open={newSession() === "open"}
            onClose={creating => {
              setNewSession(creating ? "background" : "closed");
              void audio.playSfx("sheetClose");
            }}
            onCreated={(item, foreground, initialMessage) => {
              const showConversation = foreground && newSession() === "open";
              store.registerNewSession(item);
              if (initialMessage) {
                store.chat.queueInitialMessage(item.key, initialMessage, {
                  sessionName: item.sessionName,
                  item,
                  sendInBackground: !showConversation,
                });
              }
              setNewSession("closed");
              if (showConversation) openDetail(item);
            }} />
        </Show>
        </Loading>
      </SheetContext>
      <Loading fallback={null}>
        <Show when={webPreview.presented() || webPreview.previews().length > 0}>
          <WebPreviewOverlay
            store={webPreview}
            projectCwd={store.detail()?.cwd}
            onMinimize={() => {
              webPreview.minimize();
              if (webPreview.previews().length) minimize.addKind("web");
            }}
          />
        </Show>
        <Show when={mediaPlayer.mode() !== "closed"}>
          <MediaPlayerOverlay
            store={mediaPlayer}
            onTuck={() => {
              mediaPlayer.tuck();
              minimize.addKind("media", "right");
            }}
          />
        </Show>
        <Show when={minimize.groups().length > 0}>
          <MinimizedDock
            store={minimize}
            summaries={(): Record<MinimizedKind, MinimizedItemSummary> => ({
              web: {
                kind: "web",
                badge: "WEB",
                title: webPreview.selected()?.label ?? t("ブラウザ", "Browser"),
                count: webPreview.previews().length,
                phase: webPreview.selected()?.phase,
                active: !webPreview.presented() && webPreview.previews().length > 0,
                onRestore: () => { minimize.removeKind("web"); webPreview.restore(); },
                onClose: () => webPreview.closeAll(),
              },
              files: {
                kind: "files",
                badge: "FILE",
                title: basenameFromPath(fileBrowser.activeTab()?.preview?.path ?? fileBrowser.activeTab()?.currentPath),
                count: fileBrowser.tabs().length,
                active: !fileBrowser.presented() && fileBrowser.tabs().length > 0,
                onRestore: () => { minimize.removeKind("files"); fileBrowser.restore(); },
                onClose: () => fileBrowser.closeAll(),
              },
              images: {
                kind: "images",
                badge: "IMG",
                title: imagePreview.activeItem()?.title ?? t("画像", "Image"),
                count: imagePreview.tabs().length,
                thumbnailUrl: imagePreview.stateFor(imagePreview.activeItem()).url ?? imagePreview.activeItem()?.thumbnailUrl,
                active: !imagePreview.presented() && imagePreview.tabs().length > 0,
                onRestore: () => { minimize.removeKind("images"); imagePreview.restore(); },
                onClose: () => imagePreview.closeAll(),
              },
              media: {
                kind: "media",
                badge: mediaPlayer.currentTrack()?.kind === "audio" ? "AUD" : "VID",
                title: mediaPlayer.currentTrack()?.name ?? t("プレイヤー", "Player"),
                count: mediaPlayer.playlist().length,
                playing: mediaPlayer.playing(),
                active: mediaPlayer.mode() === "tucked" && !!mediaPlayer.currentTrack(),
                onRestore: () => { minimize.removeKind("media"); mediaPlayer.expand(); },
                onClose: () => mediaPlayer.close(),
              },
            })}
          />
        </Show>
      </Loading>
    </main>
  );
}
