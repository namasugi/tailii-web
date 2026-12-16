import { createEffect, createSignal, onCleanup } from "solid-js";
import { For, Show } from "@solidjs/web";
import { t } from "../i18n/locale";
import type { ImagePreviewStore } from "../stores/imagePreviewStore";
import { ApiIcon } from "./ApiIcon";
import { Sheet } from "./Sheet";
import { SignalSpinner, UiIcon } from "./UiIcon";
import "./imagePreview.css";

export { createImagePreviewStore } from "../stores/imagePreviewStore";

export interface ImagePreviewSheetProps {
  store: ImagePreviewStore;
  onMinimize: () => void;
}

function ImagePreviewTabThumb(props: { url?: string; title: string }) {
  const [failed, setFailed] = createSignal(false);
  createEffect(() => props.url, () => {
    setFailed(false);
  });
  const visibleUrl = () => !failed() ? props.url : undefined;
  return (
    <Show when={visibleUrl()} fallback={<ApiIcon name="photo" size={15} />}>
      {url => <img src={url()} alt={props.title} onError={() => setFailed(true)} />}
    </Show>
  );
}

export function ImagePreviewSheet(props: ImagePreviewSheetProps) {
  const [scale, setScale] = createSignal(1);
  const [offset, setOffset] = createSignal({ x: 0, y: 0 });
  const [decodeFailed, setDecodeFailed] = createSignal(false);
  const [gesturing, setGesturing] = createSignal(false);
  const [minimizing, setMinimizing] = createSignal(false);
  const pointers = new Map<number, { x: number; y: number }>();
  let minimizeTimer: number | undefined;
  let imgEl: HTMLImageElement | undefined;
  let liveScale = 1;
  let liveOffset = { x: 0, y: 0 };
  let transformRaf: number | undefined;
  let pinchStart: { dist: number; scale: number } | undefined;
  let dragStart: { x: number; y: number; ox: number; oy: number } | undefined;
  let swipeStart: { x: number; y: number } | undefined;
  let lastTapAt = 0;

  const tab = () => props.store.activeTab();
  const item = () => props.store.activeItem();
  const state = () => props.store.stateFor(item());
  const displayUrl = () => state().url ?? item()?.thumbnailUrl;

  function applyDirectTransform(): void {
    if (imgEl) {
      imgEl.style.transform = `translate3d(${liveOffset.x}px, ${liveOffset.y}px, 0) scale(${liveScale})`;
    }
  }

  function scheduleDirectTransform(): void {
    if (transformRaf !== undefined) return;
    transformRaf = requestAnimationFrame(() => {
      transformRaf = undefined;
      applyDirectTransform();
    });
  }

  function commitZoom(nextScale: number, nextOffset = nextScale <= 1.02 ? { x: 0, y: 0 } : liveOffset): void {
    if (transformRaf !== undefined) {
      cancelAnimationFrame(transformRaf);
      transformRaf = undefined;
    }
    liveScale = nextScale;
    liveOffset = nextOffset;
    applyDirectTransform();
    setScale(nextScale);
    setOffset(nextOffset);
  }

  function resetZoom(): void {
    commitZoom(1, { x: 0, y: 0 });
  }

  createEffect(() => item()?.id, () => {
    resetZoom();
  });

  createEffect(() => displayUrl(), () => {
    setDecodeFailed(false);
  });

  onCleanup(() => {
    window.clearTimeout(minimizeTimer);
    if (transformRaf !== undefined) cancelAnimationFrame(transformRaf);
    pointers.clear();
  });

  function cancelMinimize(): void {
    if (minimizeTimer !== undefined) {
      window.clearTimeout(minimizeTimer);
      minimizeTimer = undefined;
    }
    setMinimizing(false);
  }

  function triggerMinimize(): void {
    const reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      cancelMinimize();
      props.onMinimize();
      return;
    }
    if (minimizing()) return;
    setMinimizing(true);
    window.clearTimeout(minimizeTimer);
    minimizeTimer = window.setTimeout(() => {
      minimizeTimer = undefined;
      props.onMinimize();
    }, 185);
  }

  function clampScale(next: number): number {
    return Math.max(1, Math.min(5, next));
  }

  function toggleZoom(): void {
    if (liveScale > 1.05) resetZoom();
    else commitZoom(2.5, { x: 0, y: 0 });
  }

  function downloadCurrent(): void {
    const url = displayUrl();
    const cur = item();
    if (!url || !cur) return;
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = cur.title || "image";
    anchor.rel = "noopener";
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
  }

  function onPointerDown(event: PointerEvent): void {
    if ((event.target as Element | null)?.closest("button")) return;
    try { (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId); } catch {}
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinchStart = { dist: Math.hypot(a!.x - b!.x, a!.y - b!.y) || 1, scale: liveScale };
      dragStart = undefined;
      swipeStart = undefined;
      setGesturing(true);
    } else if (pointers.size === 1) {
      if (liveScale > 1.02) {
        dragStart = { x: event.clientX, y: event.clientY, ox: liveOffset.x, oy: liveOffset.y };
        setGesturing(true);
      } else {
        swipeStart = { x: event.clientX, y: event.clientY };
      }
    }
  }

  function onPointerMove(event: PointerEvent): void {
    if (!pointers.has(event.pointerId)) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size === 2 && pinchStart) {
      const iter = pointers.values();
      const a = iter.next().value!;
      const b = iter.next().value!;
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      liveScale = clampScale(pinchStart.scale * (dist / pinchStart.dist));
      if (liveScale <= 1.02) liveOffset = { x: 0, y: 0 };
      scheduleDirectTransform();
    } else if (pointers.size === 1 && dragStart && liveScale > 1.02) {
      liveOffset = {
        x: dragStart.ox + (event.clientX - dragStart.x),
        y: dragStart.oy + (event.clientY - dragStart.y),
      };
      scheduleDirectTransform();
    }
  }

  function onPointerUp(event: PointerEvent): void {
    const start = swipeStart;
    const wasGesturing = gesturing();
    pointers.delete(event.pointerId);
    if (pointers.size < 2) pinchStart = undefined;
    if (pointers.size === 0) {
      if (transformRaf !== undefined) {
        cancelAnimationFrame(transformRaf);
        transformRaf = undefined;
      }
      dragStart = undefined;
      swipeStart = undefined;
      if (wasGesturing) {
        setGesturing(false);
        commitZoom(liveScale, liveScale <= 1.02 ? { x: 0, y: 0 } : liveOffset);
      }
      if (start && liveScale <= 1.02) {
        const dx = event.clientX - start.x;
        const dy = event.clientY - start.y;
        if (Math.abs(dx) >= 52 && Math.abs(dx) > Math.abs(dy) * 1.4) {
          props.store.stepGallery(dx < 0 ? 1 : -1);
          return;
        }
        if (dy >= 90 && dy > Math.abs(dx) * 1.4) {
          triggerMinimize();
          return;
        }
        if (Math.hypot(dx, dy) < 10) {
          const now = Date.now();
          if (now - lastTapAt < 300) {
            toggleZoom();
            lastTapAt = 0;
          } else {
            lastTapAt = now;
          }
        }
      }
    }
  }

  function onPointerCancel(event: PointerEvent): void {
    pointers.delete(event.pointerId);
    if (pointers.size < 2) pinchStart = undefined;
    if (pointers.size === 0) {
      dragStart = undefined;
      swipeStart = undefined;
      if (gesturing()) {
        setGesturing(false);
        commitZoom(liveScale, liveScale <= 1.02 ? { x: 0, y: 0 } : liveOffset);
      } else if (transformRaf !== undefined) {
        cancelAnimationFrame(transformRaf);
        transformRaf = undefined;
        applyDirectTransform();
      }
    }
  }

  function onWheel(event: WheelEvent): void {
    event.preventDefault();
    const next = clampScale(liveScale * (event.deltaY < 0 ? 1.15 : 0.87));
    commitZoom(next, next <= 1.02 ? { x: 0, y: 0 } : liveOffset);
  }

  const counterText = () => {
    const t = tab();
    if (!t || t.items.length <= 1) return undefined;
    return `${t.index + 1}/${t.items.length}`;
  };

  return (
    <Sheet
      title={item()?.title ?? t("画像", "Image")}
      class={`image-preview-sheet${minimizing() ? " image-preview-minimizing" : ""}`}
      preventClose={minimizing()}
      swipeToDismiss="header"
      swipeDownToDismiss="header"
      onClose={() => {
        cancelMinimize();
        if (props.store.tabs().length > 1) props.onMinimize();
        else props.store.closeAll();
      }}
      header={(dismiss) => (
        <>
          <button type="button" class="icon-button" aria-label={t("最小化", "Minimize")} title={t("最小化", "Minimize")}
            onClick={triggerMinimize}>
            <ApiIcon name="chevron-down" size={20} />
          </button>
          <div class="image-preview-title">
            <h2>{item()?.title ?? t("画像", "Image")}</h2>
            <Show when={counterText()}>{text => <small class="mono">{text()}</small>}</Show>
          </div>
          <div class="sheet-actions">
            <button type="button" class="icon-button" aria-label={t("縮小", "Zoom out")} title={t("縮小", "Zoom out")}
              disabled={scale() <= 1.02} onClick={() => {
                const next = clampScale(liveScale / 1.4);
                commitZoom(next, next <= 1.02 ? { x: 0, y: 0 } : liveOffset);
              }}>
              <UiIcon name="zoom-out" size={18} />
            </button>
            <button type="button" class="icon-button" aria-label={t("拡大", "Zoom in")} title={t("拡大", "Zoom in")}
              disabled={scale() >= 5} onClick={() => commitZoom(clampScale(liveScale * 1.4))}>
              <UiIcon name="zoom-in" size={18} />
            </button>
            <button type="button" class="icon-button" aria-label={t("保存", "Download")} title={t("保存", "Download")}
              disabled={!displayUrl()} onClick={downloadCurrent}>
              <ApiIcon name="download" size={18} />
            </button>
            <button type="button" class="icon-button" aria-label={t("閉じる", "Close")} title={t("閉じる", "Close")}
              onClick={() => {
                cancelMinimize();
                const active = tab();
                if (active && props.store.tabs().length > 1) props.store.closeTab(active.id);
                else dismiss();
              }}>
              <ApiIcon name="x" size={18} />
            </button>
          </div>
        </>
      )}
    >
      <Show when={props.store.tabs().length > 1}>
        <div class="image-preview-tabs" role="tablist" aria-label={t("開いている画像", "Open images")} data-sheet-no-swipe="">
          <For each={props.store.tabs()}>{entry => {
            const active = () => entry.id === props.store.activeTabId();
            const entryItem = () => entry.items[entry.index];
            const thumb = () => props.store.stateFor(entryItem()).url ?? entryItem()?.thumbnailUrl;
            return (
              <div class="image-preview-tab" data-active={active() ? "true" : undefined}>
                <button type="button" role="tab" aria-selected={active() ? "true" : "false"}
                  onClick={() => props.store.selectTab(entry.id)}>
                  <ImagePreviewTabThumb url={thumb()} title={entry.title} />
                  <span>{entry.title}</span>
                </button>
                <button type="button" class="image-preview-tab-close" aria-label={t(`${entry.title} を閉じる`, `Close ${entry.title}`)}
                  onClick={() => props.store.closeTab(entry.id)}>
                  <ApiIcon name="x" size={13} />
                </button>
              </div>
            );
          }}</For>
        </div>
      </Show>
      <div class="image-preview-stage" data-sheet-no-swipe=""
        onPointerDown={onPointerDown} onPointerMove={onPointerMove}
        onPointerUp={onPointerUp} onPointerCancel={onPointerCancel}
        onLostPointerCapture={onPointerCancel} onWheel={onWheel}>
        <Show when={state().loading && displayUrl()}>
          <div class="image-preview-hd-bar" role="status" aria-label={t("高解像度を取得中", "Loading full resolution")} />
        </Show>
        <Show when={state().error}>
          {error => (
            <div class="image-preview-fallback">
              <ApiIcon name="alert-triangle" size={28} />
              <p class="error-message" role="alert">{error()}</p>
              <button type="button" class="action-button" onClick={() => props.store.retryActive()}>
                <ApiIcon name="refresh" size={15} /><span>{t("再試行", "Retry")}</span>
              </button>
            </div>
          )}
        </Show>
        <Show when={!decodeFailed() ? displayUrl() : undefined} fallback={
          <div class="image-preview-fallback">
            <Show when={state().loading} fallback={
              <>
                <ApiIcon name="photo" size={32} />
                <Show when={displayUrl()}>
                  <button type="button" class="action-button" onClick={downloadCurrent}>
                    <ApiIcon name="download" size={15} /><span>{t("保存", "Download")}</span>
                  </button>
                </Show>
              </>
            }>
              <SignalSpinner size={28} />
              <span class="visually-hidden" role="status">{t("読み込み中", "Loading")}</span>
            </Show>
          </div>
        }>
          {url => (
            <img
              ref={imgEl}
              class="image-preview-img"
              data-gesturing={gesturing() ? "true" : undefined}
              src={url()}
              alt={item()?.title ?? ""}
              draggable={false}
              onError={() => setDecodeFailed(true)}
              style={{ transform: `translate3d(${offset().x}px, ${offset().y}px, 0) scale(${scale()})` }}
            />
          )}
        </Show>
        <Show when={scale() > 1.05}>
          <button type="button" class="image-preview-zoom-pill mono" aria-label={t("等倍に戻す", "Reset zoom")} onClick={resetZoom}>
            {scale().toFixed(1)}×
          </button>
        </Show>
        <Show when={(tab()?.items.length ?? 0) > 1}>
          <button type="button" class="image-preview-nav image-preview-prev" aria-label={t("前の画像", "Previous image")}
            disabled={(tab()?.index ?? 0) <= 0} onClick={() => props.store.stepGallery(-1)}>
            <UiIcon name="chevron-left" size={20} />
          </button>
          <button type="button" class="image-preview-nav image-preview-next" aria-label={t("次の画像", "Next image")}
            disabled={(tab()?.index ?? 0) >= (tab()?.items.length ?? 1) - 1} onClick={() => props.store.stepGallery(1)}>
            <ApiIcon name="chevron-right" size={20} />
          </button>
        </Show>
      </div>
    </Sheet>
  );
}
