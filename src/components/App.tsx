import { createEffect, createMemo, createSignal, lazy, Loading, onCleanup, onSettled, untrack } from "solid-js";
import { For, Match, Show, Switch } from "@solidjs/web";
import { isNearLimit, usageCockpit } from "../domain/accountUsageDisplay";
import { basenameFromPath } from "../domain/hostFiles";
import { noticeCategories } from "../domain/notices";
import type { SessionListItem } from "../domain/sessionFilters";
import { syncDocumentLang, t } from "../i18n/locale";
import type { DirectApiProvider } from "../protocol/directApiWire";
import type { AppStore } from "../stores/appStore";
import { createAudioStore } from "../stores/audioStore";
import { createDirectApiStore, type DirectApiSnapshot } from "../stores/directApiStore";
import type { FileBrowserStore } from "../stores/fileBrowserStore";
import type { ImageGalleryItem } from "../stores/imagePreviewStore";
import type { MediaTrack } from "../stores/mediaPlayerStore";
import { createMinimizeStore, type MinimizedKind } from "../stores/minimizeStore";
import { ApiIcon } from "./ApiIcon";
import { createConversationHistory } from "./conversationHistory";
import { bindKeyboardDragDismiss } from "./keyboardDragDismiss";
import { KyubiStageSlot, type KyubiStageProps } from "./KyubiStageSlot";
import { createLazyPreview, createPreviewRequests } from "./lazyPreview";
import type { MinimizedItemSummary } from "./MinimizedDock";
import { bindSearchScroll } from "./searchScroll";
import { SessionListSection } from "./SessionListSection";
import { recoveryLabels } from "./sessionRecovery";
import { isSheetBackgroundVisible, Sheet } from "./Sheet";
import { SheetContext, type SheetReveal } from "./sheetContext";
import { withViewTransition } from "./viewTransition";
import { elementOrigin } from "../motion/origin";
import { announceTailOpen } from "../motion/tailOrigin";
import { Ticker } from "../motion/Ticker";

const AccountUsageSheet = lazy(() => import("./AccountUsageSheet"), { export: "AccountUsageSheet" });
const ConnectionSheet = lazy(() => import("./ConnectionSheet"), { export: "ConnectionSheet" });
const DirectApiSheet = lazy(() => import("./DirectApiSheet"), { export: "DirectApiSheet" });
const loadFileBrowser = () => import("./FileBrowserSheet");
const loadGitDiff = () => import("./GitDiffSheet");
const loadImagePreview = () => import("./ImagePreviewSheet");
const loadMediaPlayer = () => import("./MediaPlayerOverlay");
const loadWebPreview = () => import("./WebPreviewOverlay");
const FileBrowserSheet = lazy(loadFileBrowser, { export: "FileBrowserSheet" });
const GitDiffSheet = lazy(loadGitDiff, { export: "GitDiffSheet" });
const ImagePreviewSheet = lazy(loadImagePreview, { export: "ImagePreviewSheet" });
const MediaPlayerOverlay = lazy(loadMediaPlayer, { export: "MediaPlayerOverlay" });
const MinimizedDock = lazy(() => import("./MinimizedDock"), { export: "MinimizedDock" });
const NewSessionSheet = lazy(() => import("./NewSessionSheet"), { export: "NewSessionSheet" });
const NoticePreferencesSheet = lazy(() => import("./NoticePreferencesSheet"), { export: "NoticePreferencesSheet" });
const NoticesSheet = lazy(() => import("./NoticesSheet"), { export: "NoticesSheet" });
const SessionDetailSheet = lazy(() => import("./SessionDetailSheet"), { export: "SessionDetailSheet" });
const SettingsSheet = lazy(() => import("./SettingsSheet"), { export: "SettingsSheet" });
const AuthSheet = lazy(() => import("./AuthSheet"), { export: "AuthSheet" });
const WebPreviewOverlay = lazy(loadWebPreview, { export: "WebPreviewOverlay" });

type Plane = "usage" | "notices" | "settings" | "connection";
type PreviewOrigin = "conversation" | "files";
type PreviewScope = { origin: PreviewOrigin; isOpen: () => boolean };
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
  const splitViewport = window.matchMedia("(min-width: 720px) and (min-height: 500px), (min-width: 720px) and (pointer: fine)");
  const [split, setSplit] = createSignal(splitViewport.matches);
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
  const previewEndpoint = () => store.demo() ? "demo" : store.wsUrl();
  const imageTool = createLazyPreview(loadImagePreview, module => module.createImagePreviewStore(wsSocket, wireVersion, store.demo));
  const fileTool = createLazyPreview(loadFileBrowser, module => module.createFileBrowserStore(wsSocket, wireVersion, store.demo, { endpoint: previewEndpoint }));
  const gitTool = createLazyPreview(loadGitDiff, module => module.createGitDiffStore(wsSocket, wireVersion, store.demo));
  const mediaTool = createLazyPreview(loadMediaPlayer, module => module.createMediaPlayerStore(wsSocket, wireVersion, store.demo, resolveHttpBase));
  const webTool = createLazyPreview(loadWebPreview, module => module.createWebPreviewStore(wsSocket, wireVersion, store.demo, resolveHttpBase));
  const imagePreview = imageTool.current;
  const fileBrowser = fileTool.current;
  const gitDiff = gitTool.current;
  const mediaPlayer = mediaTool.current;
  const webPreview = webTool.current;
  const minimize = createMinimizeStore();
  // 読み込み待ちに別の要求を出したり会話を離れたりしたら、古い要求は表示しない。
  const {
    failure: previewLoadFailure, dismissFailure: dismissPreviewLoadFailure,
    invalidate: invalidatePreviewRequests, intent: previewIntent,
  } = createPreviewRequests<PreviewOrigin>(previewEndpoint);
  const restorePreview = (kind: MinimizedKind, restore?: () => void) => {
    if (!restore) return;
    invalidatePreviewRequests();
    minimize.removeKind(kind);
    restore();
  };
  const openImages = (scope: PreviewScope, items: ImageGalleryItem[], index: number, tabId?: string) => imageTool.open(
    image => { minimize.removeKind("images"); image.openGallery(items, index, tabId); }, ...previewIntent(scope),
  );
  const openMedia = (scope: PreviewScope, path: string, playlist?: MediaTrack[]) => mediaTool.open(
    media => { minimize.removeKind("media"); media.open(path, playlist); }, ...previewIntent(scope),
  );
  const openWeb = (scope: PreviewScope, target?: string, kind?: "url" | "html") => webTool.open(
    web => {
      minimize.removeKind("web");
      if (target) web.open(target, kind);
      else web.openServerPanel();
    },
    ...previewIntent(scope),
  );
  const conversationPreviewScope = (key: string): PreviewScope => ({
    origin: "conversation",
    isOpen: () => store.detail()?.key === key,
  });
  const filePreviewLocation = (file: FileBrowserStore | undefined) => {
    if (!file?.presented()) return;
    const tab = file.activeTab();
    return JSON.stringify([tab?.id, tab?.currentPath, tab?.searchQuery, tab?.preview?.path]);
  };
  const filePreviewScope = (file: FileBrowserStore): PreviewScope => {
    const location = filePreviewLocation(file);
    return {
      origin: "files",
      isOpen: () => location !== undefined && filePreviewLocation(file) === location,
    };
  };
  const currentFilePreviewLocation = createMemo(() => filePreviewLocation(fileBrowser()));
  createEffect(currentFilePreviewLocation, invalidatePreviewRequests);
  const resetGitDiff = () => gitTool.reset(git => git.close());
  const resetPreviews = () => {
    invalidatePreviewRequests();
    imageTool.reset(image => image.closeAll());
    fileTool.reset(file => file.closeAll());
    resetGitDiff();
    mediaTool.reset(media => media.close());
    webTool.reset(web => web.closeAll());
    minimize.clear();
  };
  onCleanup(resetPreviews);
  let insertPathToChat: ((path: string) => void) | undefined;
  const apiPending = createMemo(() => apiSnapshot().conversations.filter(thread => thread.turns.some(turn => turn.state === "running")).length);
  const apiWaiting = () => !store.demo() && !apiSnapshot().available;
  const detailHistory = createConversationHistory(window, () => {
    invalidatePreviewRequests();
    resetGitDiff();
    setDetailOpen(false);
    store.closeDetail();
    void audio.playSfx("sheetClose");
  });
  const [newSession, setNewSession] = createSignal<"closed" | "open" | "background">("closed");
  const [authOpen, setAuthOpen] = createSignal(false);
  const [pinCue, setPinCue] = createSignal<KyubiStageProps["pinCue"]>();
  let sidebar!: HTMLDivElement;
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
  onSettled(() => {
    const updateLayout = () => setSplit(splitViewport.matches);
    splitViewport.addEventListener("change", updateLayout);
    updateLayout();
    return () => splitViewport.removeEventListener("change", updateLayout);
  });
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
  createEffect(searchActive, (active) => active ? bindSearchScroll(sidebar) : undefined);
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

  createEffect(previewEndpoint, () => {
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
    resetPreviews();
    detailHistory.close();
  });
  let wasDisconnected = false;
  createEffect(() => store.status(), (currentStatus) => {
    if (currentStatus === "disconnected" || currentStatus === "reconnecting") {
      wasDisconnected = true;
    } else if (currentStatus === "connected" && wasDisconnected) {
      wasDisconnected = false;
      untrack(() => webPreview()?.reconnectTunnels());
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
    invalidatePreviewRequests();
    blurSearch();
    setPreferences(false);
    if (next === "usage" && connected()) store.refreshUsage();
    if (next === "notices") store.openNotices();
    setPlane({ name: next, opener });
    void audio.playSfx("sheetOpen");
  };
  const openDirectApi = (entry: DirectApiEntry) => {
    invalidatePreviewRequests();
    setDirectApiEntry(entry);
  };
  const closePlane = () => {
    if (plane()?.name === "notices") store.closeNotices();
    setPlane(undefined);
    void audio.playSfx("sheetClose");
  };
  const showDetail = (item: SessionListItem) => {
    blurSearch();
    if (store.detail()?.key !== item.key) {
      invalidatePreviewRequests();
      resetGitDiff();
    }
    store.openDetail(item);
    setDetailOpen(true);
  };
  const openDetail = (item: SessionListItem, source?: "tail") => {
    if (detailOpen() && store.detail()?.key === item.key) {
      blurSearch();
      return;
    }
    void audio.playSfx("tap");
    const key = item.key;
    detailHistory.open(() => {
      if (source === "tail") announceTailOpen(key);
      showDetail(item);
    }, () => {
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
  const operationAlert = (message: () => string | undefined, onDismiss: () => void) => (
    <Show when={message()}>
      {(error) => (
        <div class="app-alert operation-alert">
          <p class="error-message" role="alert">{error()}</p>
          <button class="icon-button" aria-label={t("操作エラーを閉じる", "Dismiss error")} onClick={onDismiss}>×</button>
        </div>
      )}
    </Show>
  );
  const previewAlert = (origin: PreviewOrigin) => operationAlert(
    () => previewLoadFailure() === origin
      ? t("プレビューを読み込めませんでした。ページを再読み込みしてからもう一度お試しください。", "Could not load the preview. Reload the page and try again.")
      : undefined,
    dismissPreviewLoadFailure,
  );

  return (
    <main class="app-shell" data-split={split() ? "" : undefined} data-search-active={searchActive() ? "" : undefined}>
      <div class="app-main" ref={sidebar}>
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
        {operationAlert(store.operationError, store.clearOperationError)}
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
        <footer class="app-bottom-action direct-api-entry">
          <button type="button" onClick={() => {
            invalidatePreviewRequests();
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
              openDirectApi({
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
      </div>
      <SheetContext value={sheetContext}>
        <div class="app-chat-pane" id="session-detail-pane">
          <Loading fallback={null}>
            <Show when={detailOpen() && store.detail()} fallback={
              <div class="app-chat-empty">
                <ApiIcon name="messages" size={28} />
                <h2>{t("会話を選択", "Select a session")}</h2>
              </div>
            }>
              {(item) => <Show when={store.detailToken() || item().key} keyed>{(_token) => <SessionDetailSheet
                item={item()}
                inPane={split}
                store={store}
                pending={pendingFor(item())}
                onAudioSfx={(id) => { void audio.playSfx(id); }}
                onAudioEvent={(event) => { void audio.notifyEvent(event); }}
                onClose={() => {
                  if (store.detail()?.key === item().key) detailHistory.close();
                }}
                onOpenOverlay={invalidatePreviewRequests}
                onOpenDirectApi={(draft, opener) => openDirectApi({ opener, draft,
                  provider: item().agent === "codex" ? "openai" : "claude", sourceTitle: item().title })}
                previewAlert={previewAlert("conversation")}
                onOpenImages={(items, idx, tabId) => openImages(conversationPreviewScope(item().key), items, idx, tabId)}
                onOpenFile={(path, line) => {
                  const cwd = item().cwd;
                  fileTool.open(file => {
                    minimize.removeKind("files");
                    file.open(cwd || "/", path === cwd ? { path } : { file: path, line });
                  }, ...previewIntent(conversationPreviewScope(item().key)));
                }}
                onOpenDiff={(cwd) => gitTool.open(git => git.open(cwd), ...previewIntent(conversationPreviewScope(item().key)))}
                onOpenMedia={(path) => openMedia(conversationPreviewScope(item().key), path)}
                onOpenWebPreview={(target, kind) => openWeb(conversationPreviewScope(item().key), target, kind)}
                insertPathRef={fn => { insertPathToChat = fn; }}
              />}</Show>}
            </Show>
          </Loading>
        </div>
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
            {operationAlert(store.operationError, store.clearOperationError)}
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
        <Show when={imagePreview()?.presented() && imagePreview()} keyed>{image => (
          <ImagePreviewSheet
            store={image}
            onMinimize={() => {
              image.minimize();
              minimize.addKind("images");
            }}
          />
        )}</Show>
        <Show when={fileBrowser()?.presented() && fileBrowser()} keyed>{file => (
          <FileBrowserSheet
            store={file}
            onMinimize={() => {
              invalidatePreviewRequests();
              file.minimize();
              minimize.addKind("files");
            }}
            previewAlert={previewAlert("files")}
            onOpenImages={(items, idx, tabId) => openImages(filePreviewScope(file), items, idx, tabId)}
            onOpenMedia={(path, playlist) => openMedia(filePreviewScope(file), path, playlist)}
            onOpenHtml={(path) => openWeb(filePreviewScope(file), path, "html")}
            onInsertPath={detailOpen() ? (path => insertPathToChat?.(path)) : undefined}
          />
        )}</Show>
        <Show when={gitDiff()?.presented() && gitDiff()} keyed>{git => (
          <GitDiffSheet
            store={git}
            onAskCommit={detailOpen() ? (prompt => { void store.chat.send(prompt); }) : undefined}
          />
        )}</Show>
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
        <Show when={webPreview()} keyed>{web => (
          <Show when={web.presented() || web.previews().length > 0}>
            <WebPreviewOverlay
              store={web}
              projectCwd={store.detail()?.cwd}
              onMinimize={() => {
                web.minimize();
                if (web.previews().length) minimize.addKind("web");
              }}
            />
          </Show>
        )}</Show>
        <Show when={mediaPlayer()?.mode() !== "closed" && mediaPlayer()} keyed>{media => (
          <MediaPlayerOverlay
            store={media}
            onTuck={() => {
              media.tuck();
              minimize.addKind("media", "right");
            }}
          />
        )}</Show>
        <Show when={minimize.groups().length > 0}>
          <MinimizedDock
            store={minimize}
            summaries={(): Record<MinimizedKind, MinimizedItemSummary> => {
              const web = webPreview();
              const file = fileBrowser();
              const image = imagePreview();
              const media = mediaPlayer();
              const activeImage = image?.activeItem();
              return {
                web: {
                  kind: "web",
                  badge: "WEB",
                  title: web?.selected()?.label ?? t("ブラウザ", "Browser"),
                  count: web?.previews().length ?? 0,
                  phase: web?.selected()?.phase,
                  active: !!web && !web.presented() && web.previews().length > 0,
                  onRestore: () => restorePreview("web", web?.restore),
                  onClose: () => web?.closeAll(),
                },
                files: {
                  kind: "files",
                  badge: "FILE",
                  title: basenameFromPath(file?.activeTab()?.preview?.path ?? file?.activeTab()?.currentPath),
                  count: file?.tabs().length ?? 0,
                  active: !!file && !file.presented() && file.tabs().length > 0,
                  onRestore: () => restorePreview("files", file?.restore),
                  onClose: () => file?.closeAll(),
                },
                images: {
                  kind: "images",
                  badge: "IMG",
                  title: activeImage?.title ?? t("画像", "Image"),
                  count: image?.tabs().length ?? 0,
                  thumbnailUrl: image?.stateFor(activeImage).url ?? activeImage?.thumbnailUrl,
                  active: !!image && !image.presented() && image.tabs().length > 0,
                  onRestore: () => restorePreview("images", image?.restore),
                  onClose: () => image?.closeAll(),
                },
                media: {
                  kind: "media",
                  badge: media?.currentTrack()?.kind === "audio" ? "AUD" : "VID",
                  title: media?.currentTrack()?.name ?? t("プレイヤー", "Player"),
                  count: media?.playlist().length ?? 0,
                  playing: media?.playing(),
                  active: media?.mode() === "tucked" && !!media.currentTrack(),
                  onRestore: () => restorePreview("media", media?.expand),
                  onClose: () => media?.close(),
                },
              };
            }}
          />
        </Show>
      </Loading>
    </main>
  );
}
