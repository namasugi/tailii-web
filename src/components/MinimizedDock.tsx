import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { For, Portal, Show } from "@solidjs/web";
import { t } from "../i18n/locale";
import type { MinimizedCardGroup, MinimizedKind, MinimizeStore, TuckSide } from "../stores/minimizeStore";
import { ApiIcon } from "./ApiIcon";
import { topSheetElement } from "./Sheet";
import { UiIcon, WaveMeter } from "./UiIcon";
import "./minimizedDock.css";

export interface MinimizedItemSummary {
  kind: MinimizedKind;
  badge: string;
  title: string;
  count: number;
  active: boolean;
  playing?: boolean;
  thumbnailUrl?: string;
  phase?: "loading" | "ready" | "error";
  onRestore: () => void;
  onClose: () => void;
}

export interface MinimizedDockProps {
  store: MinimizeStore;
  summaries: () => Record<MinimizedKind, MinimizedItemSummary>;
}

function DockKindGlyph(props: {
  kind: MinimizedKind;
  badge: string;
  playing?: boolean;
  thumbnailUrl?: string;
  phase?: "loading" | "ready" | "error";
  size?: number;
}) {
  const size = () => props.size ?? 15;
  return (
    <Show when={props.kind === "images" && props.thumbnailUrl} fallback={
      <Show when={props.kind === "web" && props.phase === "error"} fallback={
        <Show when={props.kind === "media" && props.playing} fallback={
          props.kind === "web" ? <UiIcon name="globe" size={size()} />
            : props.kind === "files" ? <ApiIcon name="folder" size={size()} />
              : props.kind === "images" ? <ApiIcon name="photo" size={size()} />
                : props.badge === "VID" ? <UiIcon name="video" size={size()} />
                  : <UiIcon name="audio" size={size()} />
        }>
          <WaveMeter active={true} class="min-wave" />
        </Show>
      }>
        <ApiIcon name="alert-triangle" size={size()} />
      </Show>
    }>
      {src => <img class="min-thumb-img" src={src()} alt="" draggable="false" />}
    </Show>
  );
}

export function MinimizedDock(props: MinimizedDockProps) {
  let drag: {
    groupId: string;
    el: HTMLElement;
    pointerId: number;
    startX: number;
    startY: number;
    startTime: number;
    originY: number;
    minY: number;
    maxY: number;
    cardHeight: number;
    currentX: number;
    currentY: number;
    tucked?: TuckSide;
    moved: boolean;
  } | undefined;
  let dragRaf: number | undefined;
  let suppressNextClick = false;
  let suppressTimer: number | undefined;
  let dockLayerEl: HTMLDivElement | undefined;
  const tuckTimers = new Map<string, number>();
  const [settledEntries, setSettledEntries] = createSignal<ReadonlySet<string>>(new Set());
  const [tuckingOut, setTuckingOut] = createSignal<{ id: string; side: TuckSide; exitX: number; y: number }>();
  const [viewportH, setViewportH] = createSignal(
    typeof window !== "undefined" ? (window.visualViewport?.height ?? window.innerHeight) : 760,
  );

  const supportsPopover = typeof HTMLElement !== "undefined" && typeof HTMLElement.prototype.showPopover === "function";
  // モーダル <dialog> 表示中はその子孫にマウントしないとブラウザーの inert で操作不能になるため、
  // topSheetElement() 配下にマウントした上で popover="manual" でトップレイヤー（viewport 基準）へ昇格させる。
  const portalHost = () => {
    if (typeof document === "undefined") return undefined;
    return topSheetElement() ?? document.body;
  };
  const groupIds = createMemo(() => props.store.groups().map(g => g.id));
  const groupById = (id: string) => props.store.groups().find(g => g.id === id);

  function markSettled(key: string): void {
    setSettledEntries(prev => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  }

  function markSuppressClick(): void {
    suppressNextClick = true;
    if (suppressTimer !== undefined) window.clearTimeout(suppressTimer);
    suppressTimer = window.setTimeout(() => {
      suppressNextClick = false;
      suppressTimer = undefined;
    }, 420);
  }

  function clearSuppressClick(): void {
    suppressNextClick = false;
    if (suppressTimer !== undefined) {
      window.clearTimeout(suppressTimer);
      suppressTimer = undefined;
    }
  }

  // popover="manual" 対応ブラウザでは dialog.sheet の外に独立トップレイヤーで配置し、
  // topSheet が切り替わるたびに再昇格させる（下寄せシートの overflow/transform による欠けを防止）。
  createEffect(
    () => ({ hasGroups: groupIds().length > 0, topSheet: topSheetElement() }),
    ({ hasGroups }) => {
      if (!supportsPopover || !hasGroups) return;
      const promote = () => {
        const el = dockLayerEl;
        if (!el || !el.isConnected) return;
        try {
          if (el.matches(":popover-open")) el.hidePopover();
          el.showPopover();
        } catch {
          // ignore if browser disallows popover in detached/transitioning state
        }
      };
      queueMicrotask(promote);
    },
  );

  function safeTop(): number {
    if (typeof document === "undefined" || typeof getComputedStyle === "undefined") return 0;
    const probe = document.querySelector<HTMLElement>(".app-shell") ?? document.body;
    const parsed = Number.parseFloat(getComputedStyle(probe).paddingTop);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }

  function boundsFor(cardHeight: number, isTucked = false): { minY: number; maxY: number } {
    const minY = Math.max(56, Math.ceil(safeTop()) + 12);
    const bottomReserve = isTucked ? 116 : Math.max(176, cardHeight + 178);
    const maxY = Math.max(minY, viewportH() - bottomReserve);
    return { minY, maxY };
  }

  function clampedDisplayY(y: number, rowCount: number, isTucked: boolean): number {
    const estimatedHeight = isTucked ? 74 : Math.max(64, 24 + rowCount * 42);
    const { minY, maxY } = boundsFor(estimatedHeight, isTucked);
    return Math.max(minY, Math.min(maxY, y));
  }

  if (typeof window !== "undefined") {
    const onViewportChange = () => setViewportH(window.visualViewport?.height ?? window.innerHeight);
    window.addEventListener("resize", onViewportChange);
    window.visualViewport?.addEventListener("resize", onViewportChange);
    onCleanup(() => {
      window.removeEventListener("resize", onViewportChange);
      window.visualViewport?.removeEventListener("resize", onViewportChange);
    });
  }

  onCleanup(() => {
    if (dragRaf !== undefined) cancelAnimationFrame(dragRaf);
    clearSuppressClick();
    for (const timer of tuckTimers.values()) window.clearTimeout(timer);
    tuckTimers.clear();
  });

  function visibleKinds(group: MinimizedCardGroup): MinimizedItemSummary[] {
    const map = props.summaries();
    return group.kinds.map(kind => map[kind]).filter(item => item.active);
  }

  function startDrag(group: MinimizedCardGroup, event: PointerEvent): void {
    if (event.button !== 0 || tuckingOut()?.id === group.id) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest(".min-row-close, .min-dock-tuck")) return;
    const el = event.currentTarget as HTMLElement;
    const shell = el.closest<HTMLElement>(".min-floating-shell") ?? el;
    const cardHeight = shell.offsetHeight || 96;
    const { minY, maxY } = boundsFor(cardHeight, Boolean(group.tucked));
    const startYPos = Math.max(minY, Math.min(maxY, group.y));
    clearSuppressClick();
    drag = {
      groupId: group.id,
      el: shell,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startTime: event.timeStamp,
      originY: startYPos,
      minY,
      maxY,
      cardHeight,
      currentX: 0,
      currentY: startYPos,
      tucked: group.tucked,
      moved: false,
    };
  }

  function moveDrag(event: PointerEvent): void {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.hypot(dx, dy) < 7) return;
      drag.moved = true;
      markSuppressClick();
      drag.el.dataset.dragging = "true";
      try { (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId); } catch {}
    }
    drag.currentY = Math.max(drag.minY, Math.min(drag.maxY, Math.round(drag.originY + dy)));
    drag.currentX = drag.tucked
      ? (drag.tucked === "left" ? Math.max(0, Math.min(96, dx)) : Math.min(0, Math.max(-96, dx)))
      : dx;

    if (dragRaf === undefined) {
      dragRaf = requestAnimationFrame(() => {
        dragRaf = undefined;
        if (!drag?.el.isConnected) return;
        const tilt = drag.tucked ? 0 : Math.max(-3, Math.min(3, drag.currentX * 0.02));
        drag.el.style.transform = `translate3d(${drag.currentX}px, ${drag.currentY}px, 0) rotate(${tilt}deg)`;
        if (!drag.tucked) {
          const edgeProgress = Math.min(1, Math.abs(drag.currentX) / 140);
          drag.el.style.opacity = String(1 - edgeProgress * 0.28);
        }
      });
    }
  }

  function cancelDrag(): void {
    clearSuppressClick();
    if (dragRaf !== undefined) {
      cancelAnimationFrame(dragRaf);
      dragRaf = undefined;
    }
    if (drag) {
      delete drag.el.dataset.dragging;
      drag.el.style.opacity = "";
      drag.el.style.transform = `translate3d(0, ${drag.originY}px, 0)`;
    }
    drag = undefined;
  }

  function animateTuck(groupId: string, side: TuckSide, el: HTMLElement, y: number): void {
    const prevTimer = tuckTimers.get(groupId);
    if (prevTimer !== undefined) {
      window.clearTimeout(prevTimer);
      tuckTimers.delete(groupId);
    }
    const reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      el.style.opacity = "";
      props.store.tuckGroup(groupId, side);
      return;
    }
    const exitX = side === "left" ? -Math.max(240, window.innerWidth * 0.6) : Math.max(240, window.innerWidth * 0.6);
    setTuckingOut({ id: groupId, side, exitX, y });
    const timer = window.setTimeout(() => {
      tuckTimers.delete(groupId);
      setTuckingOut(cur => cur?.id === groupId ? undefined : cur);
      if (props.store.groups().some(g => g.id === groupId)) {
        props.store.tuckGroup(groupId, side);
      }
    }, 210);
    tuckTimers.set(groupId, timer);
  }

  function endDrag(group: MinimizedCardGroup, event: PointerEvent): void {
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (dragRaf !== undefined) {
      cancelAnimationFrame(dragRaf);
      dragRaf = undefined;
    }
    const dx = event.clientX - drag.startX;
    const dt = Math.max(16, event.timeStamp - drag.startTime);
    const velocityX = dx / dt;
    const moved = drag.moved;
    const nextY = drag.currentY;
    const cardHeight = drag.cardHeight;
    const el = drag.el;
    delete el.dataset.dragging;
    drag = undefined;

    if (nextY !== group.y) {
      props.store.moveGroupY(group.id, nextY, cardHeight);
    }

    if (!moved) {
      el.style.opacity = "";
      return;
    }

    const willUntuck = (group.tucked === "left" && (dx >= 40 || velocityX > 0.45))
      || (group.tucked === "right" && (dx <= -40 || velocityX < -0.45));

    if (!group.tucked && (Math.abs(dx) >= 72 || Math.abs(velocityX) >= 0.55)) {
      animateTuck(group.id, dx < 0 ? "left" : "right", el, nextY);
    } else if (willUntuck) {
      el.style.opacity = "";
      el.style.transform = `translate3d(0, ${nextY}px, 0)`;
      props.store.untuckGroup(group.id);
    } else {
      el.style.opacity = "";
      el.style.transform = `translate3d(0, ${nextY}px, 0)`;
    }
  }

  return (
    <Show when={groupIds().length > 0 && portalHost()}>
      {host => (
        <Portal mount={host()}>
          <div
            ref={el => { dockLayerEl = el; }}
            popover={supportsPopover ? "manual" : undefined}
            class="min-dock-layer"
            aria-label={t("最小化中のウィンドウ", "Minimized windows")}
            data-sheet-no-swipe=""
          >
            <For each={groupIds()}>{groupId => {
              const group = () => groupById(groupId);
              const items = () => {
                const cur = group();
                return cur ? visibleKinds(cur) : [];
              };
              const yPos = () => {
                const cur = group();
                return clampedDisplayY(cur?.y ?? 520, items().length, Boolean(cur?.tucked));
              };
              return (
                <Show when={items().length > 0 ? group() : undefined}>
                  {curGroup => (
                    <Show when={curGroup().tucked} fallback={
                      <div
                        class="min-floating-shell min-floating-card"
                        data-emerge={curGroup().emergeFrom}
                        data-settled={settledEntries().has(`card:${groupId}`) && !curGroup().emergeFrom ? "true" : undefined}
                        data-tucking={tuckingOut()?.id === groupId ? tuckingOut()?.side : undefined}
                        style={(() => {
                          const tuck = tuckingOut();
                          if (tuck?.id === groupId) {
                            return {
                              transition: "transform 220ms cubic-bezier(.4, 0, .2, 1), opacity 200ms ease-out",
                              transform: `translate3d(${tuck.exitX}px, ${tuck.y}px, 0) scale(.86)`,
                              opacity: "0",
                            };
                          }
                          return { transform: `translate3d(0, ${yPos()}px, 0)` };
                        })()}
                      >
                        <section
                          class="min-card"
                          aria-label={t("最小化バー（ドラッグで移動、端へ払うと格納）", "Minimized bar (drag to move, flick to edge to tuck)")}
                          onAnimationEnd={(e) => {
                            if (e.target !== e.currentTarget) return;
                            markSettled(`card:${groupId}`);
                            if (curGroup().emergeFrom) props.store.clearEmerge(groupId);
                          }}
                          onPointerDown={e => startDrag(curGroup(), e)}
                          onPointerMove={moveDrag}
                          onPointerUp={e => endDrag(curGroup(), e)}
                          onPointerCancel={cancelDrag}
                          onLostPointerCapture={e => {
                            if (e.target !== e.currentTarget || !drag || drag.pointerId !== e.pointerId) return;
                            cancelDrag();
                          }}
                        >
                          <div class="min-dock-head">
                            <span class="min-dock-grip" aria-hidden="true"><i /><i /></span>
                            <span class="min-dock-label mono">DOCK · {items().length}</span>
                            <button
                              type="button"
                              class="min-dock-tuck"
                              aria-label={t("端へ格納", "Tuck to edge")}
                              title={t("端へ格納", "Tuck to edge")}
                              onClick={() => props.store.tuckGroup(groupId, "right")}
                            >
                              <ApiIcon name="chevron-right" size={13} />
                            </button>
                          </div>
                          <For each={items()} keyed={item => item.kind}>{item => (
                            <div class="min-row">
                              <button
                                type="button"
                                class="min-row-open"
                                onClick={(event) => {
                                  if (tuckingOut()?.id === groupId) return;
                                  if (suppressNextClick && event.detail !== 0) {
                                    clearSuppressClick();
                                    return;
                                  }
                                  clearSuppressClick();
                                  item().onRestore();
                                }}
                              >
                                <span
                                  class="min-icon-chip"
                                  data-kind={item().kind}
                                  data-thumb={item().kind === "images" && item().thumbnailUrl ? "true" : undefined}
                                  data-playing={item().playing ? "true" : undefined}
                                  data-error={item().phase === "error" ? "true" : undefined}
                                >
                                  <DockKindGlyph
                                    kind={item().kind}
                                    badge={item().badge}
                                    playing={item().playing}
                                    thumbnailUrl={item().thumbnailUrl}
                                    phase={item().phase}
                                    size={15}
                                  />
                                  <Show when={item().kind === "web" && item().phase === "loading"}>
                                    <span class="min-loading-dot" aria-hidden="true" />
                                  </Show>
                                </span>
                                <span class="min-row-copy">
                                  <span class="min-kind-tag mono" data-kind={item().kind}>{item().badge}</span>
                                  <span class="min-title">{item().title}</span>
                                </span>
                                <Show when={item().count > 1}>
                                  <span class="min-count mono">{item().count}</span>
                                </Show>
                                <span class="min-expand-glyph" aria-hidden="true">
                                  <ApiIcon name="arrow-up-right" size={14} />
                                </span>
                              </button>
                              <button
                                type="button"
                                class="min-row-close"
                                title={t("閉じる", "Close")}
                                aria-label={t(`${item().title} を閉じる`, `Close ${item().title}`)}
                                onClick={() => {
                                  if (tuckingOut()?.id === groupId) return;
                                  item().onClose();
                                  props.store.removeKind(item().kind);
                                }}
                              >
                                <ApiIcon name="x" size={15} />
                              </button>
                            </div>
                          )}</For>
                        </section>
                      </div>
                    }>
                      {side => (
                        <div
                          class="min-floating-shell min-floating-edge"
                          data-side={side()}
                          data-settled={settledEntries().has(`edge:${groupId}:${side()}`) ? "true" : undefined}
                          style={{ transform: `translate3d(0, ${yPos()}px, 0)` }}
                        >
                          <button
                            type="button"
                            class="min-edge-tab"
                            data-side={side()}
                            aria-label={t("最小化バーを開く", "Open minimized bar")}
                            title={items().map(i => i.title).join(" / ")}
                            onAnimationEnd={(e) => {
                              if (e.target === e.currentTarget) markSettled(`edge:${groupId}:${side()}`);
                            }}
                            onPointerDown={e => startDrag(curGroup(), e)}
                            onPointerMove={moveDrag}
                            onPointerUp={e => endDrag(curGroup(), e)}
                            onPointerCancel={cancelDrag}
                            onLostPointerCapture={e => {
                              if (e.target !== e.currentTarget || !drag || drag.pointerId !== e.pointerId) return;
                              cancelDrag();
                            }}
                            onClick={(event) => {
                              if (suppressNextClick && event.detail !== 0) {
                                clearSuppressClick();
                                return;
                              }
                              clearSuppressClick();
                              props.store.untuckGroup(groupId);
                            }}
                          >
                            <span class="min-edge-arrow" aria-hidden="true">
                              <Show when={side() === "left"} fallback={<UiIcon name="chevron-left" size={13} />}>
                                <ApiIcon name="chevron-right" size={13} />
                              </Show>
                            </span>
                            <For each={items()} keyed={item => item.kind}>{item => (
                              <span
                                class="min-edge-icon"
                                data-kind={item().kind}
                                data-thumb={item().kind === "images" && item().thumbnailUrl ? "true" : undefined}
                                data-playing={item().playing ? "true" : undefined}
                              >
                                <DockKindGlyph
                                  kind={item().kind}
                                  badge={item().badge}
                                  playing={item().playing}
                                  thumbnailUrl={item().thumbnailUrl}
                                  phase={item().phase}
                                  size={13}
                                />
                              </span>
                            )}</For>
                          </button>
                        </div>
                      )}
                    </Show>
                  )}
                </Show>
              );
            }}</For>
          </div>
        </Portal>
      )}
    </Show>
  );
}
