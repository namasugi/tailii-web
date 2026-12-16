import { createEffect, createMemo, createSignal, lazy, Loading, onCleanup, onSettled } from "solid-js";
import { For, Show, type JSX } from "@solidjs/web";
import type { SfxId } from "../audio/catalog";
import { apiAgentError, configFromApiAgentStatus, initialApiAgentConfig } from "../domain/apiAgent";
import {
  composeAttachmentMessage, extractClipboardFiles, formatAttachmentBytes, isImageFile, isLargePastedText,
  makePastedTextFile, MAX_CHAT_ATTACHMENTS, MAX_CHAT_UPLOAD_BYTES, prepareChatImage,
  type PendingChatAttachment,
} from "../domain/chatAttachments";
import type { ChatReviewReceipt, ChatRow } from "../domain/chatTimeline";
import { filterFolderName } from "../domain/filterTabs";
import { basenameFromPath, classifyFileName, decodeBase64ImageUrl } from "../domain/hostFiles";
import { stripTerminalControls } from "../domain/panePreview";
import { reviewReasonLabel } from "../domain/reviewCards";
import type { SessionListItem } from "../domain/sessionFilters";
import { t } from "../i18n/locale";
import { createSessionOrigin } from "../motion/origin";
import type { Decision, MessageOf, QuestionAnswer } from "../protocol/messages";
import { validApiAgentConfig, type ApiAgentConfig } from "../protocol/apiAgentWire";
import { isHandoffConversationId } from "../protocol/apiAgentHandoff";
import type { AppStore } from "../stores/appStore";
import type { AudioNotifyEvent } from "../stores/audioStore";
import type { ImageGalleryItem } from "../stores/imagePreviewStore";
import { ApiAgentConfigFields } from "./ApiAgentConfigFields";
import { ApiIcon } from "./ApiIcon";
import { MarkdownContent } from "./MarkdownContent";
import { ReviewAutoSwitch } from "./ReviewAutoSwitch";
import { SessionAgentMark, agentLabel, sessionSpine, sessionStatus } from "./SessionListSection";
import { recoveryLabels, sessionRecoveryText } from "./sessionRecovery";
import { ApiAgentSessionSettings, SessionSettings } from "./SessionSettings";
import { createSessionLiveDisplay, SessionLiveView } from "./SessionLiveView";
import { isSheetInteractive, Sheet } from "./Sheet";
import { UiIcon } from "./UiIcon";
import { WorkflowProgressBar } from "./WorkflowProgressBar";
import { WorkflowProgressSheet } from "./WorkflowProgressSheet";
import "./sessionChat.css";

const ReviewDeckSheet = lazy(() => import("./ReviewDeckSheet"), { export: "ReviewDeckSheet" });
const ApiAgentHandoff = lazy(() => import("./ApiAgentHandoff"), { export: "ApiAgentHandoff" });

export interface SessionDetailSheetProps {
  item: SessionListItem;
  store: AppStore;
  inPane: () => boolean;
  pending?: { kind: "approval" | "question"; summary: string; tool?: string };
  onAudioSfx?: (id: SfxId) => void;
  onAudioEvent?: (event: AudioNotifyEvent) => void;
  onClose: () => void;
  onOpenOverlay?: () => void;
  previewAlert?: JSX.Element;
  onOpenDirectApi?: (draft: string, opener: HTMLElement) => void;
  onOpenImages?: (items: ImageGalleryItem[], index: number, tabId?: string) => void;
  onOpenFile?: (path: string, line?: number) => void;
  onOpenDiff?: (cwd: string) => void;
  onOpenMedia?: (path: string, title?: string) => void;
  onOpenWebPreview?: (target: string, kind: "url" | "html") => void;
  insertPathRef?: (fn: ((path: string) => void) | undefined) => void;
}

export function SessionDetailSheet(props: SessionDetailSheetProps) {
  const sessionOrigin = createSessionOrigin(() => props.item.key);
  const chat = props.store.chat;
  const [draft, setDraft] = createSignal("");
  const [attachments, setAttachments] = createSignal<PendingChatAttachment[]>([]);
  const [attachError, setAttachError] = createSignal<string>();
  const [attachMenuOpen, setAttachMenuOpen] = createSignal(false);
  const [previewPasted, setPreviewPasted] = createSignal<PendingChatAttachment>();
  const [dropActive, setDropActive] = createSignal(false);
  const [showReview, setShowReview] = createSignal(false);
  const [showResume, setShowResume] = createSignal(false);
  const [showHandoff, setShowHandoff] = createSignal(false);
  const [showControls, setShowControls] = createSignal(false);
  const [showWorkflow, setShowWorkflow] = createSignal(false);
  const [confirmKill, setConfirmKill] = createSignal(false);
  const [killing, setKilling] = createSignal(false);
  const [confirmDelete, setConfirmDelete] = createSignal(false);
  const [deleting, setDeleting] = createSignal(false);
  const [controlError, setControlError] = createSignal<string>();
  let handoffTrigger: HTMLButtonElement | undefined;
  let controlsTrigger: HTMLButtonElement | undefined;
  let attachWrap: HTMLDivElement | undefined;
  let photoInput!: HTMLInputElement;
  let fileInput!: HTMLInputElement;
  let tape!: HTMLDivElement;
  let tapeRows!: HTMLOListElement;
  let reviewActions!: HTMLDivElement;
  let receiptsAtOpen = 0;
  let follow = true;
  let readingAnchor: { row: HTMLElement; offset: number } | undefined;
  let tapeWidth = 0;
  let tapeHeight = 0;
  let restoredScrollTop: number | undefined;
  let paging = false;
  let submitting = false;
  let restoredToken = 0;
  let queuedRestore: string[] = [];
  let attachmentSeq = 0;
  let uploadChain: Promise<void> = Promise.resolve();
  const uploadControllers = new Map<string, AbortController>();
  const connected = () => props.store.demo() || props.store.status() === "connected";
  const ready = () => connected() && chat.link() === "ready" && !chat.switchingRoute();
  const uploadingAttachments = () => attachments().some(item => item.status === "uploading");
  const readyAttachments = () => attachments().filter(item => item.status === "ready" && !!item.remotePath);
  const canSend = () => ready() && !chat.sending() && !uploadingAttachments()
    && (!!draft().trim() || readyAttachments().length > 0)
    && (!props.item.api || (chat.apiStatusFresh() && chat.apiStatus()?.state !== "stopping" && !chat.apiConfiguring()));
  const canResume = () => !props.item.peerLive;
  const pinLabel = () => props.item.pinned ? t("ピン解除", "Unpin") : t("ピン留め", "Pin");
  const historyLabel = () => t("履歴から以前の発言を読む", "Load earlier messages from history");
  const sendLabel = () => chat.sending() ? t("送信中…", "Sending…")
    : props.item.api && chat.apiStatus()?.state === "running" ? t("送信待ちに追加", "Queue message") : t("送信", "Send");
  const apiError = () => apiAgentError(chat.apiStatus()?.error);
  const handoffChannel = () => {
    if (props.store.status() !== "connected") return undefined;
    const socket = props.store.newSessionSocket();
    const version = props.store.hello()?.v;
    return socket && version ? { socket, version } : undefined;
  };
  const handoffAvailable = () => !props.store.demo() && props.item.agent === "claude" && isHandoffConversationId(props.item.sessionId)
    && props.item.cwd.startsWith("/");
  const handoffBlocked = () => props.item.peerLive || !!props.item.recovery || props.item.busy || props.item.turn || chat.sending()
    || chat.approvals().length > 0 || !!chat.question() || chat.apiConfiguring() || !!chat.apiAction()
    || (props.item.api && chat.link() !== "stopped"
      && (!chat.apiStatusFresh() || chat.apiStatus()?.state !== "idle" || (chat.apiStatus()?.queued ?? 0) > 0));
  const controlsIndicator = (): "caution" | "plan" | undefined => {
    if (props.item.agent === "codex") {
      const snapshot = chat.settings.confirmed();
      if (snapshot?.state === "confirmed" && !snapshot.profileKind && snapshot.sandboxType === "dangerFullAccess"
        && (chat.settings.sandboxLocked() || !chat.settings.codex().sandbox)) {
        return "caution";
      }
      if (chat.settings.codex().collaborationMode === "plan") return "plan";
    } else if (chat.settings.remoteMode() === "plan") {
      return "plan";
    }
    return undefined;
  };
  const showAgentSettingsSection = () => props.item.api
    ? Boolean(chat.apiStatus())
    : (chat.settings.supported() || handoffAvailable());
  const awaitingUser = () => ready() && !props.item.recovery && (!!props.pending || chat.approvals().length > 0 || !!chat.question());
  const terminalText = createMemo(() => {
    if (props.item.api) return "";
    return stripTerminalControls(chat.preview()?.text ?? (props.store.demo() ? props.item.snippet ?? "" : "")).trimEnd();
  });
  const showsLivePanel = () => props.item.api ? !!chat.apiStatus()
    : !!terminalText().trim() || (ready() && props.item.busy) || awaitingUser()
      || (ready() && !props.item.recovery && !!props.item.pendingKind);
  const liveDisplay = createSessionLiveDisplay(chat, () => ({
    item: props.item, ready: ready(), demo: props.store.demo(), pendingKind: props.pending?.kind,
  }));
  const liveWaiting = () => showsLivePanel() ? liveDisplay.state().waitingKind : undefined;
  const handoffLabel = () => props.item.api
    ? t("定額プランに戻す", "Switch back to subscription")
    : t("API 作業へ引き継ぐ", "Hand off to API workspace");
  const state = () => {
    if (props.store.demo()) return t("デモ", "Demo");
    if (chat.link() === "stopped") return t("停止中", "Stopped");
    if (props.item.recovery) return sessionRecoveryText(sessionStatus(props.item), props.item.recovery);
    const recovery = props.store.recovery();
    if (chat.link() === "offline") return recovery ? recoveryLabels[recovery] : t("接続を待っています…", "Waiting for connection…");
    if (chat.link() === "connecting" && recovery) return recoveryLabels.syncing;
    return sessionStatus(props.item);
  };

  let reviewKey: string | undefined;
  let seenReviewDeckId: string | undefined;
  createEffect(
    () => ({ key: props.item.key, summary: chat.review.summary() }),
    ({ key, summary }) => {
      const openDeckId = summary?.state === "open" ? summary.deckId : undefined;
      if (reviewKey !== key) {
        reviewKey = key;
        seenReviewDeckId = openDeckId;
        return;
      }
      if (openDeckId && openDeckId !== seenReviewDeckId) {
        props.onAudioEvent?.("reviewReady");
      }
      seenReviewDeckId = openDeckId;
    },
  );

  function currentTapeAnchor(): typeof readingAnchor {
    const top = tape.scrollTop;
    // 読み込み後に消えることがある履歴ボタンを飛ばし、最初の可視行を探す。
    let start = tapeRows.firstElementChild?.classList.contains("chat-older") ? 1 : 0;
    let end = tapeRows.children.length;
    while (start < end) {
      const middle = Math.floor((start + end) / 2);
      const row = tapeRows.children[middle] as HTMLElement;
      if (row.offsetTop + row.offsetHeight <= top + 1) start = middle + 1;
      else end = middle;
    }
    const row = tapeRows.children[start];
    if (row instanceof HTMLElement) return { row, offset: row.offsetTop - top };
  }

  function rememberTapePosition(): void {
    follow = tape.scrollHeight - tape.clientHeight - tape.scrollTop < 48;
    readingAnchor = follow ? undefined : currentTapeAnchor();
  }

  function restoreTapePosition(): void {
    if (follow) tape.scrollTop = tape.scrollHeight;
    else if (readingAnchor?.row.parentElement === tapeRows) {
      tape.scrollTop = readingAnchor.row.offsetTop - readingAnchor.offset;
    }
    restoredScrollTop = tape.scrollTop;
  }

  function onTapeScroll(): void {
    // リサイズに伴うブラウザーの補正で、利用者が選んでいた位置を上書きしない。
    if (paging || tape.clientWidth !== tapeWidth || tape.clientHeight !== tapeHeight
      || tape.scrollTop === restoredScrollTop) return;
    restoredScrollTop = undefined;
    rememberTapePosition();
  }

  let scrollRaf: number | undefined;
  createEffect(() => chat.rows(), () => {
    if (!follow || paging || scrollRaf !== undefined) return;
    scrollRaf = requestAnimationFrame(() => {
      scrollRaf = undefined;
      if (follow && !paging && tape?.isConnected) tape.scrollTop = tape.scrollHeight;
    });
  });
  onSettled(() => {
    tapeWidth = tape.clientWidth;
    tapeHeight = tape.clientHeight;
    const resize = new ResizeObserver(() => {
      const width = tape.clientWidth;
      const height = tape.clientHeight;
      if (!width || !height) return;
      tapeWidth = width;
      tapeHeight = height;
      if (!paging) restoreTapePosition();
    });
    resize.observe(tape);
    // 画面外の行が実際に描かれると、枠が同じ大きさでもログ全体の高さが変わる。
    resize.observe(tapeRows);
    return () => resize.disconnect();
  });

  createEffect(() => chat.apiRestore(), restored => {
    if (!restored || restored.token === restoredToken) return;
    restoredToken = restored.token;
    queuedRestore.push(...restored.texts);
    if (!submitting) restoreDraft();
  });

  function restoreDraft(): void {
    if (!queuedRestore.length) return;
    const texts = queuedRestore;
    queuedRestore = [];
    setDraft(current => [...texts, current].filter(Boolean).join("\n\n"));
  }

  async function loadOlder(): Promise<void> {
    if (!tape || paging) return;
    paging = true;
    const anchor = currentTapeAnchor();
    await chat.older();
    requestAnimationFrame(() => {
      paging = false;
      if (!tape.isConnected) return;
      if (anchor?.row.parentElement === tapeRows && tape.scrollHeight > tape.clientHeight) {
        follow = false;
        readingAnchor = anchor;
        restoreTapePosition();
      } else {
        restoredScrollTop = undefined;
        rememberTapePosition();
      }
    });
  }

  onCleanup(() => {
    if (scrollRaf !== undefined) cancelAnimationFrame(scrollRaf);
    props.insertPathRef?.(undefined);
    for (const controller of uploadControllers.values()) controller.abort();
    uploadControllers.clear();
    for (const item of attachments()) {
      revokeBlobUrl(item.previewUrl);
    }
  });

  createEffect(() => attachMenuOpen(), (open) => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (attachWrap && event.target instanceof Node && !attachWrap.contains(event.target)) {
        setAttachMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        setAttachMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  });

  function updateAttachment(id: string, patch: Partial<PendingChatAttachment>): boolean {
    let found = false;
    setAttachments(list => list.map(item => {
      if (item.id !== id) return item;
      found = true;
      if ("previewUrl" in patch && item.previewUrl !== patch.previewUrl) {
        revokeBlobUrl(item.previewUrl);
      }
      return { ...item, ...patch };
    }));
    return found;
  }

  function removeAttachment(id: string): void {
    uploadControllers.get(id)?.abort();
    uploadControllers.delete(id);
    setAttachments(list => {
      const target = list.find(item => item.id === id);
      revokeBlobUrl(target?.previewUrl);
      return list.filter(item => item.id !== id);
    });
    if (previewPasted()?.id === id) setPreviewPasted(undefined);
  }

  function enqueueFiles(files: readonly File[], pastedText?: string): void {
    if (!files.length) return;
    setAttachError(undefined);
    setAttachMenuOpen(false);
    const remaining = MAX_CHAT_ATTACHMENTS - attachments().length;
    if (remaining <= 0) {
      setAttachError(t(
        `添付は1回につき最大${MAX_CHAT_ATTACHMENTS}件までです。`,
        `You can attach up to ${MAX_CHAT_ATTACHMENTS} files at a time.`,
      ));
      return;
    }
    if (files.length > remaining) {
      setAttachError(t(
        `添付は最大${MAX_CHAT_ATTACHMENTS}件までのため、先頭${remaining}件を追加しました。`,
        `Up to ${MAX_CHAT_ATTACHMENTS} attachments allowed; added the first ${remaining}.`,
      ));
    }
    const accepted = files.slice(0, remaining);
    for (const rawFile of accepted) {
      if (!rawFile.size || rawFile.size > MAX_CHAT_UPLOAD_BYTES) {
        setAttachError(t(
          `${rawFile.name || "ファイル"}: 1バイト〜25MBのファイルを選んでください。`,
          `${rawFile.name || "File"}: Please choose a file between 1 byte and 25 MB.`,
        ));
        continue;
      }
      const id = `att-${++attachmentSeq}`;
      const image = pastedText === undefined && isImageFile(rawFile);
      const previewUrl = image && typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
        ? URL.createObjectURL(rawFile) : undefined;
      const entry: PendingChatAttachment = {
        id,
        name: rawFile.name || (image ? "image.jpg" : "file"),
        bytes: rawFile.size,
        kind: pastedText !== undefined ? "pastedText" : image ? "image" : "file",
        previewUrl,
        pastedText,
        status: "uploading",
        progress: 0,
      };
      setAttachments(list => [...list, entry]);
      const controller = new AbortController();
      uploadControllers.set(id, controller);
      uploadChain = uploadChain.then(async () => {
        if (controller.signal.aborted) return;
        try {
          const prepared = image ? await prepareChatImage(rawFile) : { uploadFile: rawFile, inlineImage: undefined };
          if (controller.signal.aborted) return;
          if (image && prepared.uploadFile !== rawFile && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
            const convertedUrl = URL.createObjectURL(prepared.uploadFile);
            if (!updateAttachment(id, { previewUrl: convertedUrl, bytes: prepared.uploadFile.size })) {
              revokeBlobUrl(convertedUrl);
              return;
            }
          }
          const uploaded = await chat.uploadAttachment(
            prepared.uploadFile, image, controller.signal,
            progress => updateAttachment(id, { progress }),
          );
          if (controller.signal.aborted) return;
          const serverPreviewUrl = uploaded.thumbnail ? decodeBase64ImageUrl(uploaded.thumbnail) : undefined;
          updateAttachment(id, {
            remotePath: uploaded.path,
            bytes: prepared.uploadFile.size,
            inlineImage: prepared.inlineImage,
            ...(serverPreviewUrl ? { previewUrl: serverPreviewUrl } : {}),
            status: "ready",
            progress: 1,
          });
        } catch (error) {
          if (controller.signal.aborted) return;
          updateAttachment(id, {
            status: "error",
            error: error instanceof Error ? error.message : t("添付のアップロードに失敗しました。", "Failed to upload attachment."),
          });
        } finally {
          uploadControllers.delete(id);
        }
      });
    }
  }

  function handlePaste(event: ClipboardEvent): void {
    const files = extractClipboardFiles(event.clipboardData);
    if (files.length) {
      event.preventDefault();
      enqueueFiles(files);
      return;
    }
    const text = event.clipboardData?.getData("text/plain") ?? "";
    if (text && isLargePastedText(text)) {
      event.preventDefault();
      enqueueFiles([makePastedTextFile(text)], text);
    }
  }

  props.insertPathRef?.((path) => {
    setDraft(current => current.trim() ? `${current.trimEnd()} ${path}` : path);
  });

  function openHostTargetPath(path: string, line?: number): void {
    const cat = classifyFileName(path);
    if (cat === "image" && props.onOpenImages) {
      props.onOpenImages([{ id: `path:${path}`, title: basenameFromPath(path), path }], 0);
    } else if ((cat === "video" || cat === "audio") && props.onOpenMedia) {
      props.onOpenMedia(path, basenameFromPath(path));
    } else if (cat === "html" && props.onOpenWebPreview) {
      props.onOpenWebPreview(path, "html");
    } else {
      props.onOpenFile?.(path, line);
    }
  }

  async function send(): Promise<void> {
    if (submitting) return;
    const raw = draft().trim();
    if (raw === "/diff" && readyAttachments().length === 0 && props.item.cwd) {
      setDraft("");
      props.onOpenDiff?.(props.item.cwd);
      return;
    }
    if (!canSend()) return;
    submitting = true;
    const text = draft();
    const attached = readyAttachments();
    const composed = composeAttachmentMessage(attached.map(item => item.remotePath!), text);
    const images = attached.flatMap(item => item.inlineImage ? [item.inlineImage] : []);
    follow = true;
    try {
      if (await chat.send(composed, undefined, images.length ? { images } : undefined)) {
        props.onAudioSfx?.("send");
        if (draft() === text) setDraft("");
        const sentIds = new Set(attached.map(item => item.id));
        setAttachments(list => {
          for (const item of list) {
            if (sentIds.has(item.id)) revokeBlobUrl(item.previewUrl);
          }
          return list.filter(item => !sentIds.has(item.id));
        });
        setAttachError(undefined);
      }
    } finally {
      submitting = false;
      restoreDraft();
    }
  }

  function openReview(): void {
    props.onOpenOverlay?.();
    props.onAudioSfx?.("sheetOpen");
    receiptsAtOpen = chat.rows().filter(row => row.kind === "review").length;
    setShowReview(true);
    void chat.review.open();
  }

  function openControls(): void {
    props.onOpenOverlay?.();
    props.onAudioSfx?.("sheetOpen");
    setConfirmKill(false);
    setConfirmDelete(false);
    setControlError(undefined);
    setShowControls(true);
  }

  function closeReview(): void {
    props.onAudioSfx?.("sheetClose");
    chat.review.close();
    setShowReview(false);
    requestAnimationFrame(() => {
      if (tape?.isConnected && chat.rows().filter(row => row.kind === "review").length > receiptsAtOpen) {
        follow = true;
        tape.scrollTop = tape.scrollHeight;
      }
      if (reviewActions?.isConnected && isSheetInteractive(reviewActions.closest("dialog"))) {
        reviewActions.querySelector<HTMLElement>(".chat-review-entry, .chat-review-request")?.focus({ preventScroll: true });
      }
    });
  }

  // 会話本体の履歴は、一覧から開いた時点で登録している。
  return (
    <>
    <Sheet
      class={`session-detail chat-sheet state-${sessionSpine(props.item)}${awaitingUser() ? " chat-awaiting-user" : ""}`}
      title={props.item.title}
      onClose={props.onClose}
      inPane={props.inPane}
      swipeToDismiss
      skipHistory
      origin={sessionOrigin}
      headerClass="sheet-header chat-topbar"
      header={(dismiss) => (
        <>
          <button
            type="button"
            class="chat-topbar-identity"
            aria-haspopup="dialog"
            aria-label={t(`${props.item.title}、会話メニューを開く`, `${props.item.title}, open session menu`)}
            onClick={openControls}
          >
            <h2 class="chat-topbar-title" data-morph-anchor="">{props.item.title}</h2>
            <span class="chat-topbar-meta" data-morph-fade="">
              <SessionAgentMark agent={props.item.agent} />
              <Show when={props.item.api}><span class="chat-topbar-api">API</span></Show>
              <Show when={props.item.cwd}>
                <span class="chat-topbar-cwd mono">{filterFolderName(props.item.cwd)}</span>
              </Show>
              <Show when={!showsLivePanel() || props.store.demo()}>
                <span class="chat-topbar-state" role="status">· {state()}</span>
              </Show>
            </span>
          </button>
          <div class="chat-topbar-actions" data-morph-fade="">
            <button type="button" class="action-button chat-pin" aria-pressed={props.item.pinned ? "true" : "false"}
              aria-label={pinLabel()} title={pinLabel()} onClick={() => {
                const pinned = props.store.togglePin(props.item);
                props.onAudioSfx?.(pinned ? "pin" : "tap");
              }}>
              <span class="chat-icon chat-pin-icon" aria-hidden="true" />
            </button>
            <button ref={controlsTrigger} type="button" class="icon-button chat-controls-trigger" aria-haspopup="dialog"
              data-indicator={controlsIndicator()}
              aria-label={t("会話ツール・設定", "Session tools & settings")}
              title={t("会話ツール・設定", "Session tools & settings")}
              onClick={openControls}>
              <ApiIcon name="adjustments-horizontal" size={20} />
              <Show when={controlsIndicator()}>
                {tone => <span class="chat-controls-dot" data-tone={tone()} aria-hidden="true" />}
              </Show>
            </button>
            <button type="button" class="icon-button" aria-label={t("閉じる", "Close")} title={t("閉じる", "Close")}
              autofocus={!props.inPane()} onClick={() => dismiss()}>
              <ApiIcon name="x" size={19} />
            </button>
          </div>
        </>
      )}
    >
      <WorkflowProgressBar
        workflow={chat.workflow}
        onOpen={() => {
          props.onOpenOverlay?.();
          props.onAudioSfx?.("sheetOpen");
          setShowWorkflow(true);
        }}
      />
      <div class="chat-tape" ref={tape} onScroll={onTapeScroll}>
        <ol class="chat-tape-rows" ref={tapeRows} aria-label={t("会話ログ", "Conversation log")}>
          <Show when={chat.hasMore()}>
            <li class="chat-older">
              <button class="action-button" type="button" disabled={chat.loadingMore() || !connected()}
                aria-label={historyLabel()} title={chat.loadingMore() ? t("読み込み中…", "Loading…") : historyLabel()}
                data-busy={chat.loadingMore() ? "" : undefined}
                onClick={() => void loadOlder()}>
                <span class="chat-icon chat-history-icon" aria-hidden="true" />
                <span aria-hidden="true">{t("履歴", "History")}</span>
              </button>
              <span class="visually-hidden" role="status">{chat.loadingMore() ? t("履歴を読み込み中…", "Loading history…") : ""}</span>
            </li>
          </Show>
          <Show when={chat.rows().length === 0}>
            <li class="chat-empty">
              {chat.link() === "connecting" ? t("会話を読み込んでいます…", "Loading conversation…")
                : chat.link() === "ready" ? t("発言はまだありません。", "No messages yet.")
                  : props.item.peerLive ? t("別の場所で開いている会話です。", "This session is open elsewhere.")
                    : props.item.lastMessage ? `${t("最後の発言", "Last message")} · ${props.item.lastMessage}` : t("会話の記録を表示できません。", "Unable to display conversation history.")}
            </li>
          </Show>
          <For each={chat.rows()} keyed={row => `${row.kind}:${row.id}`}>{row => {
            const cur = row();
            if (cur.kind === "tool") {
              return (
                <li class="chat-tool"><details><summary>
                  <span>{row().kind === "tool" ? (row() as Extract<typeof cur, { kind: "tool" }>).tool.label : ""}</span>
                  <Show when={(row() as Extract<typeof cur, { kind: "tool" }>).tool.addedLines || (row() as Extract<typeof cur, { kind: "tool" }>).tool.removedLines}>
                    <span class="mono chat-tool-diff-stat">
                      {(row() as Extract<typeof cur, { kind: "tool" }>).tool.addedLines ? ` +${(row() as Extract<typeof cur, { kind: "tool" }>).tool.addedLines}` : ""}
                      {(row() as Extract<typeof cur, { kind: "tool" }>).tool.removedLines ? ` −${(row() as Extract<typeof cur, { kind: "tool" }>).tool.removedLines}` : ""}
                    </span>
                  </Show>
                </summary>
                  <Show when={(row() as Extract<typeof cur, { kind: "tool" }>).tool.file}>
                    {file => (
                      <button type="button" class="chat-inline-link mono" onClick={() => openHostTargetPath(file())}>
                        {file()}
                      </button>
                    )}
                  </Show>
                  <Show when={(row() as Extract<typeof cur, { kind: "tool" }>).tool.url}>
                    {url => (
                      <button type="button" class="chat-inline-link mono" onClick={() => props.onOpenWebPreview?.(url(), "url")}>
                        {url()}
                      </button>
                    )}
                  </Show>
                  <Show when={(row() as Extract<typeof cur, { kind: "tool" }>).tool.files?.length}>
                    <div class="chat-delivered-files">
                      <For each={(row() as Extract<typeof cur, { kind: "tool" }>).tool.files}>{delivered => (
                        <button type="button" class="action-button chat-tool-pill" onClick={() => openHostTargetPath(delivered)}>
                          <ApiIcon name={classifyFileName(delivered) === "video" || classifyFileName(delivered) === "audio" ? "player-play" : "file-text"} size={14} />
                          <span>{basenameFromPath(delivered)}</span>
                        </button>
                      )}</For>
                    </div>
                  </Show>
                  <Show when={(row() as Extract<typeof cur, { kind: "tool" }>).tool.description}><p>{(row() as Extract<typeof cur, { kind: "tool" }>).tool.description}</p></Show>
                  <Show when={(row() as Extract<typeof cur, { kind: "tool" }>).tool.command}><pre>{(row() as Extract<typeof cur, { kind: "tool" }>).tool.command}</pre></Show>
                  <Show when={(row() as Extract<typeof cur, { kind: "tool" }>).tool.diff}>
                    {diff => (
                      <div class="chat-tool-diff">
                        <Show when={diff().oldString}><pre class="chat-delete">{diff().oldString}</pre></Show>
                        <Show when={diff().newString}><pre class="chat-add">{diff().newString}</pre></Show>
                      </div>
                    )}
                  </Show>
                </details></li>
              );
            }
            if (cur.kind === "image") {
              const img = () => (row() as Extract<typeof cur, { kind: "image" }>).image;
              return (
                <ChatInlineImageRow
                  image={img()}
                  onOpen={() => {
                    const all = chat.rows().flatMap(entry => entry.kind === "image" ? [{
                      id: entry.image.id,
                      title: basenameFromPath(entry.image.path),
                      imageId: entry.image.id,
                      path: entry.image.path,
                      mime: entry.image.mime,
                      thumbnailUrl: decodeBase64ImageUrl(entry.image.thumbnail, entry.image.mime),
                    }] : []);
                    const idx = Math.max(0, all.findIndex(entry => entry.id === img().id));
                    props.onOpenImages?.(all, idx, `chat:${props.item.key}`);
                  }}
                />
              );
            }
            if (cur.kind === "review") {
              return <ReviewReceiptRow receipt={(row() as Extract<typeof cur, { kind: "review" }>).receipt} />;
            }
            const textRow = () => row() as Extract<typeof cur, { kind: "text" }>;
            return (
              <li class="chat-line" data-role={textRow().role}>
                <span class={textRow().role === "system" ? "chat-speaker" : "visually-hidden"}>
                  {textRow().role === "user" ? t("あなた", "You") : textRow().role === "assistant" ? agentLabel(props.item.agent) : t("通知", "Notice")}
                </span>
                <MarkdownContent
                  text={textRow().text}
                  streaming={!textRow().eof}
                  streamingLabel={ready() && !props.item.recovery ? t("応答中", "Responding") : t("最後に受信した応答", "Last received response")}
                  onOpenUrl={props.onOpenWebPreview ? (url) => props.onOpenWebPreview?.(url, "url") : undefined}
                />
              </li>
            );
          }}</For>
        </ol>
      </div>
      <Show when={showsLivePanel()}>
        <SessionLiveView chat={chat} api={props.item.api} demo={props.store.demo()}
          terminalText={terminalText()} display={liveDisplay} />
      </Show>
      <div class="chat-actions">
        <Show when={ready() && !props.item.recovery && chat.approvals().length === 0 && !chat.question() && props.pending}>
          {pending => <p class="chat-waiting">
            <span class={liveWaiting() === pending().kind && pending().summary.trim() ? "visually-hidden" : undefined}>
              {pending().kind === "question" ? t("回答待ち", "Needs answer") : t("承認待ち", "Approval needed")} ·{" "}
            </span>{pending().summary}
          </p>}
        </Show>
        <For each={chat.approvals()}>{approval =>
          <ApprovalCard approval={approval} disabled={!ready() || !!chat.deciding()}
            showWaitLabel={liveWaiting() !== "approval" || !approval.tool.trim()}
            pending={chat.deciding() === approval.id} onDecision={decision => {
              props.onAudioSfx?.("tap");
              void chat.decide(approval.id, decision);
            }} />
        }</For>
        <Show when={chat.question()} keyed>
          {prompt => <QuestionCard prompt={prompt} disabled={!ready() || !!chat.answering()}
            showWaitLabel={liveWaiting() !== "question" || !prompt.questions.length}
            pending={chat.answering() === prompt.id} onAnswer={answers => {
              props.onAudioSfx?.("tap");
              void chat.answer(prompt.id, answers);
            }} />}
        </Show>
      </div>
      <div class="chat-footer">
        {props.previewAlert}
        <Show when={chat.review.supported()}>
          <div class="chat-review" ref={reviewActions}>
            <Show when={chat.review.summary()?.state === "open" || chat.review.retryAvailable()} fallback={
              <button type="button" class="action-button chat-review-request" disabled={!ready() || chat.review.requesting()}
                onClick={() => void chat.review.request()}>{chat.review.requesting() ? t("確認カードを準備中…", "Preparing review cards…") : t("確認カードを頼む", "Request Review Cards")}</button>
            }>
              <button type="button" class="chat-review-entry" onClick={openReview}>
                <span>{t("確認カード", "Review Cards")}</span>
                <span class="chat-review-count mono">{chat.review.summary()?.cards ?? chat.review.deck()?.cards.length ?? ""}</span>
              </button>
            </Show>
            <ReviewAutoSwitch review={chat.review} />
          </div>
          <span class="visually-hidden" role="status">{chat.review.summary()?.state === "open"
            ? t(`未回答の確認カードが${chat.review.summary()?.cards}枚あります。`, `${chat.review.summary()?.cards} unanswered review cards available.`) : ""}</span>
          <Show when={!showReview() && chat.review.error()}><p class="error-message" role="alert">{chat.review.error()}</p></Show>
        </Show>
        <Show when={!showResume() && (chat.error() || (ready() && (apiError() || props.item.error)))}>
          <p class="error-message" role="alert">{chat.error() || apiError() || props.item.error}</p>
        </Show>
        <Show when={chat.outcome()}><p class="chat-outcome" role="status">{chat.outcome()}</p></Show>
        <Show when={connected() && (chat.link() === "stopped" || chat.link() === "failed")}>
          <Show when={canResume()} fallback={<p class="muted">{t("元の端末で会話を続けられます。", "You can continue this session on the original terminal.")}</p>}>
            <button type="button" class="action-button chat-reconnect" onClick={() => {
              if (props.item.api && chat.link() === "stopped") setShowResume(true);
              else void chat.attach(chat.link() === "stopped");
            }}>
              <ApiIcon name={chat.link() === "stopped" ? "player-play" : "refresh"} size={17} />
              {chat.link() === "stopped"
                ? (props.item.api ? t("API 作業を再開", "Resume API Run") : t("会話を再開", "Resume Session"))
                : t("接続を再試行", "Retry Connection")}
            </button>
          </Show>
        </Show>
        <Show when={attachError()}><p class="error-message" role="alert">{attachError()}</p></Show>
        <Show when={attachments().length > 0}>
          <div class="chat-attachments" role="list" aria-label={t("添付ファイル", "Attachments")} data-sheet-no-swipe="">
            <For each={attachments().map(item => item.id)}>{attachmentId => {
              const item = () => attachments().find(entry => entry.id === attachmentId);
              return (
                <Show when={item()}>
                  {current => (
                    <div class="chat-attachment-chip" role="listitem" data-status={current().status} data-kind={current().kind}>
                      <button type="button" class="chat-attachment-body"
                        onClick={() => {
                          const entry = current();
                          if (entry.kind === "pastedText") setPreviewPasted(entry);
                          else if (entry.kind === "image" && props.onOpenImages) {
                            if (entry.remotePath) {
                              props.onOpenImages([{
                                id: `path:${entry.remotePath}`,
                                title: entry.name,
                                path: entry.remotePath,
                                thumbnailUrl: entry.previewUrl?.startsWith("data:") ? entry.previewUrl : undefined,
                              }], 0);
                            } else if (entry.previewUrl) {
                              props.onOpenImages([{ id: entry.id, title: entry.name, directUrl: entry.previewUrl }], 0);
                            }
                          }
                        }}
                        aria-label={current().kind === "pastedText"
                          ? t(`${current().name} の内容を確認`, `Inspect contents of ${current().name}`)
                          : current().name}
                        title={current().error ?? `${current().name} (${formatAttachmentBytes(current().bytes)})`}>
                        <AttachmentChipPreview item={current()} />
                        <Show when={current().status === "uploading"}>
                          <span class="chat-attachment-progress" style={{ transform: `scaleX(${Math.max(0.08, current().progress)})` }} />
                          <span class="chat-attachment-badge mono">{Math.round(current().progress * 100)}%</span>
                        </Show>
                        <Show when={current().status === "error"}>
                          <span class="chat-attachment-badge chat-attachment-badge-err">{t("失敗", "Failed")}</span>
                        </Show>
                      </button>
                      <button type="button" class="chat-attachment-remove"
                        aria-label={t(`${current().name} を外す`, `Remove ${current().name}`)}
                        onClick={() => removeAttachment(attachmentId)}>
                        <ApiIcon name="x" size={11} />
                      </button>
                    </div>
                  )}
                </Show>
              );
            }}</For>
          </div>
        </Show>
        <form class="chat-composer" data-drop={dropActive() ? "true" : undefined}
          onDragOver={event => {
            if (event.dataTransfer?.types?.includes("Files")) {
              event.preventDefault();
              setDropActive(true);
            }
          }}
          onDragLeave={() => setDropActive(false)}
          onDrop={event => {
            event.preventDefault();
            setDropActive(false);
            const files = event.dataTransfer?.files ? Array.from(event.dataTransfer.files) : [];
            if (files.length) enqueueFiles(files);
          }}
          onSubmit={event => { event.preventDefault(); void send(); }}>
          <input ref={photoInput} type="file" accept="image/*,video/*" multiple hidden
            onChange={event => {
              const files = event.currentTarget.files ? Array.from(event.currentTarget.files) : [];
              event.currentTarget.value = "";
              enqueueFiles(files);
            }} />
          <input ref={fileInput} type="file" multiple hidden
            onChange={event => {
              const files = event.currentTarget.files ? Array.from(event.currentTarget.files) : [];
              event.currentTarget.value = "";
              enqueueFiles(files);
            }} />
          <div class="chat-attach-wrap" ref={attachWrap}>
            <button type="button" class="chat-attach-button" disabled={!connected() || attachments().length >= MAX_CHAT_ATTACHMENTS}
              aria-label={t("画像やファイルを添付", "Attach images or files")} aria-expanded={attachMenuOpen() ? "true" : "false"}
              title={t("画像・ファイルを添付", "Attach media or files")} onClick={() => setAttachMenuOpen(open => !open)}>
              <ApiIcon name="paperclip" size={20} />
            </button>
            <Show when={attachMenuOpen()}>
              <div class="chat-attach-menu" role="menu" aria-label={t("添付の種類", "Attachment type")}>
                <button type="button" role="menuitem" onClick={() => { setAttachMenuOpen(false); photoInput.click(); }}>
                  <ApiIcon name="photo" size={16} /><span>{t("写真・動画", "Photos & Videos")}</span>
                </button>
                <button type="button" role="menuitem" onClick={() => { setAttachMenuOpen(false); fileInput.click(); }}>
                  <ApiIcon name="file-text" size={16} /><span>{t("ファイル", "Files")}</span>
                </button>
              </div>
            </Show>
          </div>
          <textarea aria-label={t("発言", "Message")} placeholder={t("発言を書く", "Write a message")} rows={2} value={draft()}
            onPaste={handlePaste}
            onInput={event => setDraft(event.currentTarget.value)} onKeyDown={event => {
              if (event.key === "Enter" && !event.isComposing && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void send();
              }
            }} />
          <div class="chat-composer-actions">
            <Show when={!props.item.api && props.onOpenDirectApi}>
              <button type="button" class="action-button chat-direct-api" aria-haspopup="dialog" aria-label={t("直接 API を開く", "Open Direct API")}
                title={t("直接 API を開く", "Open Direct API")} onClick={event => props.onOpenDirectApi?.(draft(), event.currentTarget)}>
                <ApiIcon name="bolt" size={21} /><span>{t("直接 API", "Direct API")}</span>
              </button>
            </Show>
            <button type="submit" class="chat-send" disabled={!canSend()} aria-label={sendLabel()} title={sendLabel()}
            data-busy={chat.sending() ? "" : undefined}>
              <span class="chat-icon chat-send-icon" aria-hidden="true" />
            </button>
          </div>
          <span class="visually-hidden" role="status">{chat.sending() ? sendLabel() : ""}</span>
        </form>
      </div>
    </Sheet>
    <Loading fallback={null}>
    <Show when={showReview()}>
      <ReviewDeckSheet item={props.item} store={props.store} onAudioSfx={props.onAudioSfx} onClose={closeReview} />
    </Show>
    <Show when={showResume()}>
      <ApiAgentResumeDialog chat={chat} connected={connected()} onClose={() => setShowResume(false)} />
    </Show>
    <Show when={showHandoff()}>
      <ApiAgentHandoff item={props.item} channel={handoffChannel} blocked={handoffBlocked()} switchRoute={chat.switchApiRoute} onClose={() => {
        setShowHandoff(false);
        requestAnimationFrame(() => {
          const target = handoffTrigger?.isConnected ? handoffTrigger : controlsTrigger;
          if (target?.isConnected && isSheetInteractive(target.closest("dialog"))) target.focus({ preventScroll: true });
        });
      }} />
    </Show>
    </Loading>
    <Show when={showWorkflow()}>
      <WorkflowProgressSheet
        workflow={chat.workflow}
        sessionAgent={props.item.agent}
        connected={connected()}
        onClose={() => {
          setShowWorkflow(false);
          props.onAudioSfx?.("sheetClose");
        }}
        onQuoteToComposer={(quote) => {
          setDraft(prev => prev.trim() ? `${prev.trimEnd()}\n\n${quote}\n` : `${quote}\n`);
        }}
        onOpenUrl={url => props.onOpenWebPreview?.(url, "url")}
      />
    </Show>
    <Show when={showControls()}>
      <Sheet
        class="chat-control-sheet"
        title={t("会話ツール・設定", "Session Tools & Settings")}
        preventClose={deleting() || killing()}
        swipeToDismiss
        swipeDownToDismiss="header"
        onClose={() => {
          setShowControls(false);
          setConfirmKill(false);
          setConfirmDelete(false);
          setControlError(undefined);
        }}
      >
        <div class="chat-control-sections">
          <section class="chat-control-hero">
            <div class="chat-control-hero-kanji" aria-hidden="true">操</div>
            <div class="chat-control-hero-copy">
              <div class="chat-identity">
                <SessionAgentMark agent={props.item.agent} />
                <span class="mono">{agentLabel(props.item.agent)}</span>
                <Show when={props.item.api}><span class="chat-api-route"><ApiIcon name="terminal-2" size={14} />API</span></Show>
                <span class="chat-state mono" role="status">{state()}</span>
              </div>
              <h3 class="chat-control-title">{props.item.title}</h3>
              <Show when={props.item.cwd}><p class="mono chat-control-cwd">{props.item.cwd}</p></Show>
            </div>
          </section>

          <Show when={(props.item.cwd && (props.onOpenFile || props.onOpenDiff)) || props.onOpenWebPreview || chat.workflow.hasNodes()}>
            <section class="chat-control-section">
              <div class="chat-control-tiles">
                <Show when={chat.workflow.hasNodes()}>
                  <button type="button" class="chat-control-tile" data-accent="run" onClick={() => {
                    setShowControls(false);
                    setShowWorkflow(true);
                  }}>
                    <span class="chat-control-idx mono" aria-hidden="true">01</span>
                    <ApiIcon name="bolt" size={22} />
                    <span>{chat.workflow.runningTaskCount() > 0
                      ? t(`タスク (${chat.workflow.runningTaskCount()})`, `Tasks (${chat.workflow.runningTaskCount()})`)
                      : t("タスク", "Tasks")}</span>
                  </button>
                </Show>
                <Show when={props.item.cwd && props.onOpenFile}>
                  <button type="button" class="chat-control-tile" data-accent="you" onClick={() => {
                    setShowControls(false);
                    props.onOpenFile?.(props.item.cwd);
                  }}>
                    <span class="chat-control-idx mono" aria-hidden="true">02</span>
                    <ApiIcon name="folder" size={22} />
                    <span>{t("ファイル", "Files")}</span>
                  </button>
                </Show>
                <Show when={props.item.cwd && props.onOpenDiff}>
                  <button type="button" class="chat-control-tile" data-accent="bone" onClick={() => {
                    setShowControls(false);
                    props.onOpenDiff?.(props.item.cwd);
                  }}>
                    <span class="chat-control-idx mono" aria-hidden="true">03</span>
                    <UiIcon name="branch" size={22} />
                    <span>{t("Git 差分", "Git Diff")}</span>
                  </button>
                </Show>
                <Show when={props.onOpenWebPreview}>
                  <button type="button" class="chat-control-tile" data-accent="ok" onClick={() => {
                    setShowControls(false);
                    props.onOpenWebPreview?.("", "url");
                  }}>
                    <span class="chat-control-idx mono" aria-hidden="true">04</span>
                    <UiIcon name="globe" size={22} />
                    <span>{t("Web プレビュー", "Preview")}</span>
                  </button>
                </Show>
              </div>
            </section>
          </Show>

          <Show when={showAgentSettingsSection()}>
            <section class="chat-control-section">
              <h4>{t("エージェント設定", "Agent Settings")}</h4>
              <Show when={props.item.api} fallback={<SessionSettings item={props.item} store={props.store} />}>
                <ApiAgentSessionSettings chat={chat} ready={ready()} />
              </Show>
              <Show when={handoffAvailable()}>
                <button type="button" class="action-button chat-control-action" ref={handoffTrigger} aria-haspopup="dialog"
                  disabled={!connected() || handoffBlocked() || chat.switchingRoute()} onClick={() => {
                    setShowControls(false);
                    setShowHandoff(true);
                  }}>
                  <ApiIcon name="arrows-exchange" size={17} />
                  <span>{handoffLabel()}</span>
                </button>
              </Show>
            </section>
          </Show>

          <section class="chat-control-section">
            <h4>{t("会話の管理", "Manage Session")}</h4>
            <Show when={controlError()}>{err => <p class="error-message" role="alert">{err()}</p>}</Show>
            <div class="chat-control-manage">
              <button type="button" class="action-button chat-control-action" disabled={deleting() || killing()} onClick={() => {
                props.store.clearSessionCache(props.item);
                props.onAudioSfx?.("tap");
                setShowControls(false);
              }}>
                <ApiIcon name="refresh" size={16} />
                <span>{t("キャッシュ消去", "Clear Cache")}</span>
              </button>
              <Show when={props.item.live && props.item.sessionName}>
                <Show when={!confirmKill()} fallback={
                  <div class="chat-control-confirm">
                    <p class="muted">{t("実行中のセッションを終了します。よろしいですか？", "End this live session?")}</p>
                    <div class="chat-control-confirm-row">
                      <button type="button" class="action-button" disabled={killing()} onClick={() => setConfirmKill(false)}>
                        {t("キャンセル", "Cancel")}
                      </button>
                      <button type="button" class="action-button chat-control-confirm-delete" disabled={killing()} onClick={() => {
                        setKilling(true);
                        setControlError(undefined);
                        props.onAudioSfx?.("tap");
                        void props.store.killSession(props.item).then(ok => {
                          setKilling(false);
                          if (ok) {
                            setConfirmKill(false);
                            setShowControls(false);
                          } else {
                            setControlError(t("セッションを終了できませんでした。", "Could not end session."));
                          }
                        });
                      }}>
                        {killing() ? t("終了中…", "Ending…") : t("終了する", "End")}
                      </button>
                    </div>
                  </div>
                }>
                  <button type="button" class="action-button chat-control-action chat-control-danger" disabled={deleting() || killing()} onClick={() => {
                    setControlError(undefined);
                    setConfirmDelete(false);
                    setConfirmKill(true);
                  }}>
                    <ApiIcon name="player-stop" size={16} />
                    <span>{t("セッションを終了", "End Session")}</span>
                  </button>
                </Show>
              </Show>
              <Show when={props.item.agent === "claude" || props.item.agent === "codex"}>
                <Show when={!confirmDelete()} fallback={
                  <div class="chat-control-confirm">
                    <p class="muted">{t("ホスト上の会話履歴を削除します。よろしいですか？", "Delete this conversation on the host?")}</p>
                    <div class="chat-control-confirm-row">
                      <button type="button" class="action-button" disabled={deleting()} onClick={() => setConfirmDelete(false)}>
                        {t("キャンセル", "Cancel")}
                      </button>
                      <button type="button" class="action-button chat-control-confirm-delete" disabled={deleting()} onClick={() => {
                        setDeleting(true);
                        setControlError(undefined);
                        void props.store.deleteConversation(props.item).then(result => {
                          setDeleting(false);
                          if (result.ok) {
                            setConfirmDelete(false);
                            setShowControls(false);
                          } else {
                            setControlError(result.error || t("会話を削除できませんでした。", "Could not delete conversation."));
                          }
                        });
                      }}>
                        {deleting() ? t("削除中…", "Deleting…") : t("削除する", "Delete")}
                      </button>
                    </div>
                  </div>
                }>
                  <button type="button" class="action-button chat-control-action chat-control-danger" disabled={deleting() || killing()} onClick={() => {
                    setControlError(undefined);
                    setConfirmKill(false);
                    setConfirmDelete(true);
                  }}>
                    <ApiIcon name="x" size={16} />
                    <span>{t("会話を削除", "Delete Conversation")}</span>
                  </button>
                </Show>
              </Show>
            </div>
          </section>
        </div>
      </Sheet>
    </Show>
    <Show when={previewPasted()} keyed>{item => (
      <Sheet title={item.name} class="session-settings-sheet" swipeToDismiss swipeDownToDismiss="header"
        onClose={() => setPreviewPasted(undefined)}>
        <p class="muted mono" style={{ "margin-bottom": "8px" }}>{formatAttachmentBytes(item.bytes)}</p>
        <pre class="chat-pasted-preview">{item.pastedText}</pre>
      </Sheet>
    )}</Show>
    </>
  );
}

function revokeBlobUrl(url?: string): void {
  if (url && url.startsWith("blob:")) URL.revokeObjectURL(url);
}

function ChatInlineImageRow(props: {
  image: Extract<ChatRow, { kind: "image" }>["image"];
  onOpen: () => void;
}) {
  const thumbUrl = createMemo(() => decodeBase64ImageUrl(props.image.thumbnail, props.image.mime));
  const [failed, setFailed] = createSignal(false);
  createEffect(() => thumbUrl(), () => {
    setFailed(false);
  });
  const visibleThumb = () => !failed() ? thumbUrl() : undefined;
  return (
    <li class="chat-inline-image-row">
      <button type="button" class="chat-inline-image-btn" onClick={props.onOpen}>
        <Show when={visibleThumb()} fallback={<ApiIcon name="photo" size={26} />}>
          {thumb => <img src={thumb()} alt={basenameFromPath(props.image.path)} onError={() => setFailed(true)} />}
        </Show>
        <span class="chat-inline-image-meta">
          <strong>{basenameFromPath(props.image.path)}</strong>
          <Show when={props.image.width && props.image.height}>
            <small class="mono">{props.image.width}×{props.image.height}</small>
          </Show>
        </span>
        <UiIcon name="expand" size={14} class="chat-inline-image-expand" />
      </button>
    </li>
  );
}

function AttachmentChipPreview(props: { item: PendingChatAttachment }) {
  const [failed, setFailed] = createSignal(false);
  createEffect(() => props.item.previewUrl, () => {
    setFailed(false);
  });
  const visibleUrl = () => !failed() ? props.item.previewUrl : undefined;
  return (
    <Show when={visibleUrl()} fallback={
      <div class="chat-attachment-file">
        <ApiIcon name={props.item.kind === "pastedText" ? "file-text" : props.item.kind === "image" ? "photo" : "paperclip"} size={18} />
        <span class="chat-attachment-name">{props.item.name}</span>
        <small class="mono">{formatAttachmentBytes(props.item.bytes)}</small>
      </div>
    }>
      {url => <img src={url()} alt={props.item.name} onError={() => setFailed(true)} />}
    </Show>
  );
}

function ApiAgentResumeDialog(props: { chat: AppStore["chat"]; connected: boolean; onClose: () => void }) {
  const previous = props.chat.apiStatus();
  const [config, setConfig] = createSignal<ApiAgentConfig>(previous ? configFromApiAgentStatus(previous) ?? initialApiAgentConfig : initialApiAgentConfig);
  const [resuming, setResuming] = createSignal(false);
  let working = false;
  async function resume() {
    const next = config();
    if (!props.connected || working || !validApiAgentConfig(next)) return;
    working = true;
    setResuming(true);
    try { if (await props.chat.attach(true, next)) props.onClose(); }
    finally { working = false; setResuming(false); }
  }
  return <Sheet title={t("API 作業を再開", "Resume API Run")} class="session-settings-sheet" onClose={props.onClose}>
    <form class="api-agent-settings-form" onSubmit={event => { event.preventDefault(); void resume(); }}>
      <ApiAgentConfigFields value={config()} onChange={setConfig} disabled={resuming()} preserveKeySource={!!previous} />
      <Show when={props.chat.apiPreparation()}>{text => <p class="muted" role="status">{text()}</p>}</Show>
      <Show when={props.chat.error()}>{error => <p class="error-message" role="alert">{error()}</p>}</Show>
      <button class="action-button action-primary chat-reconnect" type="submit"
        disabled={resuming() || !props.connected || !validApiAgentConfig(config())}>
        <ApiIcon name={resuming() ? "loader-2" : "player-play"} size={17} />{resuming() ? t("再開中", "Resuming") : t("再開", "Resume")}
      </button>
    </form>
  </Sheet>;
}

function ReviewReceiptRow(props: { receipt: ChatReviewReceipt }) {
  const entries = () => props.receipt.cards.map(card => ({
    title: card.title, answer: props.receipt.result.answers.find(answer => answer.cardId === card.id),
  }));
  const total = (verdict: "ok" | "fix" | "skip") => entries().filter(entry => (entry.answer?.verdict ?? "skip") === verdict).length;
  const fixes = () => entries().filter(entry => entry.answer?.verdict === "fix");
  const cleanNote = (note: string) => note
    .replace(
      /^手描き(?:画像|座標)（([^）]+)） [^\r\n]+$/gm,
      (_, target: string) => t(`手描きの指摘（${target}）`, `Drawn feedback (${target})`),
    )
    .replace(
      /^Hand-drawn annotation (?:image|coordinates) \(([^)]+)\) [^\r\n]+$/gm,
      (_, target: string) => t(`手描きの指摘（${target}）`, `Drawn feedback (${target})`),
    );
  const isDrawing = (line: string) => /^(?:手描き(?:の指摘|画像|座標)(?:（|$)|(?:Hand-drawn annotation|Drawn feedback)(?: \(|$))/.test(line);
  const hasDrawing = () => fixes().some(entry => (entry.answer?.note ?? "").split("\n").some(isDrawing));
  const firstFix = () => fixes()[0]?.answer;
  const preview = () => (firstFix()?.reasons?.[0] ? reviewReasonLabel(firstFix()!.reasons![0]!) : undefined)
    || cleanNote(firstFix()?.note ?? "").split("\n").map(line => line.trim()).find(line => line && !isDrawing(line));
  return (
    <li class="chat-review-receipt">
      <details>
        <summary>
          <span class="chat-receipt-title">{t("確認カードの回答", "Review Card Response")}</span>
          <span class="chat-receipt-counts">
            <span>OK {total("ok")}</span>
            <span>{t("指摘", "Issues")} {total("fix")}</span>
            <span>{t("未確認", "Skipped")} {total("skip")}</span>
          </span>
          <Show when={fixes().length}>
            <span class="chat-receipt-preview">
              {fixes()[0]?.title}{preview() ? " · " + preview() : ""}
              {fixes().length > 1 ? t(` ほか${fixes().length - 1}件`, ` +${fixes().length - 1} more`) : ""}
              {hasDrawing() ? t(" · 手描きあり", " · Includes drawing") : ""}
            </span>
          </Show>
        </summary>
        <ul>
          <For each={entries()}>{entry => (
            <li>
              <strong>{entry.title}</strong>
              <span class="chat-receipt-verdict" data-result={entry.answer?.verdict ?? "skip"}>
                {entry.answer?.verdict === "ok" ? "OK" : entry.answer?.verdict === "fix" ? t("指摘", "Issue") : t("未確認", "Skipped")}
              </span>
              <Show when={entry.answer?.reasons?.length}><p>{entry.answer?.reasons?.map(reviewReasonLabel).join(" / ")}</p></Show>
              <Show when={entry.answer?.note}>{note => <p>{cleanNote(note())}</p>}</Show>
            </li>
          )}</For>
        </ul>
        <Show when={props.receipt.result.note}>{note => <p class="chat-receipt-note">{cleanNote(note())}</p>}</Show>
      </details>
    </li>
  );
}

function ApprovalCard(props: {
  approval: MessageOf<"approval_request">; disabled: boolean; pending: boolean; showWaitLabel: boolean;
  onDecision: (decision: Decision) => void;
}) {
  return (
    <section class="chat-decision" aria-label={t("ツールの承認", "Tool approval")}>
      <h4>
        <span class={props.showWaitLabel ? undefined : "visually-hidden"}>{t("承認待ち", "Approval needed")}{" "}</span>
        <span class="mono">{props.approval.tool}</span>
      </h4>
      <p>{props.approval.summary}</p>
      <Show when={props.approval.diff}>{diff => <details><summary>{t("変更内容を確認", "View changes")}</summary>
        <p class="mono">{diff().path}</p>
        <Show when={diff().oldString}><pre class="chat-delete">{diff().oldString}</pre></Show>
        <pre class="chat-add">{diff().newText ?? diff().newString}</pre>
      </details>}</Show>
      <div class="chat-decision-buttons">
        <button type="button" class="action-button" disabled={props.disabled} onClick={() => props.onDecision("deny")}>{t("拒否", "Deny")}</button>
        <button type="button" class="chat-approval-seal" disabled={props.disabled}
          onClick={() => props.onDecision("allow")}>{props.pending ? t("確定中", "Confirming") : t("許可", "Allow")}</button>
      </div>
    </section>
  );
}

function QuestionCard(props: {
  prompt: MessageOf<"question_prompt">; disabled: boolean; pending: boolean; showWaitLabel: boolean;
  onAnswer: (answers: QuestionAnswer[]) => void;
}) {
  const [choices, setChoices] = createSignal<Record<number, number[]>>({});
  const [other, setOther] = createSignal<Record<number, string>>({});
  const selected = (question: number, option: number) => choices()[question]?.includes(option) ?? false;
  const toggle = (index: number, option: number, multi: boolean) => setChoices(values => ({ ...values,
    [index]: multi ? selected(index, option) ? (values[index] ?? []).filter(value => value !== option)
      : [...(values[index] ?? []), option] : [option],
  }));
  const answered = () => props.prompt.questions.every((question, index) => (choices()[index]?.length ?? 0) > 0
    && (!selected(index, question.options.length) || !!other()[index]?.trim()));
  return (
    <form class="chat-decision chat-question" onSubmit={event => {
      event.preventDefault();
      if (props.disabled || !answered()) return;
      props.onAnswer(props.prompt.questions.map((question, index) => ({
        questionIndex: index,
        selectedOptionIndexes: [...(choices()[index] ?? [])].sort((a, b) => a - b),
        ...(selected(index, question.options.length) ? { otherText: other()[index]?.trim() } : {}),
        multiSelect: question.multiSelect,
      })));
    }}>
      <h4 class={props.showWaitLabel ? undefined : "visually-hidden"}>{t("回答待ち", "Needs answer")}</h4>
      <For each={props.prompt.questions}>{(question, index) => <fieldset disabled={props.disabled}>
        <legend>{question.question}</legend>
        <For each={question.options}>{(option, position) => <div class="chat-option">
          <label><input type={question.multiSelect ? "checkbox" : "radio"} name={`${props.prompt.id}-${index()}`}
            checked={selected(index(), position())} onChange={() => toggle(index(), position(), question.multiSelect)} />
            <span>{option.label}<Show when={option.description}><small>{option.description}</small></Show></span>
          </label>
          <Show when={option.preview}><pre>{option.preview}</pre></Show>
        </div>}</For>
        <label class="chat-option chat-other"><input type={question.multiSelect ? "checkbox" : "radio"} name={`${props.prompt.id}-${index()}`}
          checked={selected(index(), question.options.length)} onChange={() => toggle(index(), question.options.length, question.multiSelect)} />
          {question.options.some(option => !!option.preview) && !question.multiSelect ? t("補足を書く", "Add note") : t("その他", "Other")}</label>
        <Show when={selected(index(), question.options.length)}>
          <textarea aria-label={t(`${question.header || question.question}への自由回答`, `Free-text answer for ${question.header || question.question}`)} rows={2} value={other()[index()] ?? ""}
            onInput={event => setOther(previous => ({ ...previous, [index()]: event.currentTarget.value }))} />
        </Show>
      </fieldset>}</For>
      <button class="action-button" type="submit" disabled={props.disabled || !answered()}>{props.pending ? t("回答を送信中…", "Sending answer…") : t("回答を送る", "Send Answer")}</button>
    </form>
  );
}
