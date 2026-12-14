import { createMemo, onCleanup } from "solid-js";
import { For, Portal, Show } from "@solidjs/web";
import { t } from "../i18n/locale";
import type { MinimizedCardGroup, MinimizedKind, MinimizeStore } from "../stores/minimizeStore";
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
  onRestore: () => void;
  onClose: () => void;
}

export interface MinimizedDockProps {
  store: MinimizeStore;
  summaries: () => Record<MinimizedKind, MinimizedItemSummary>;
}

function DockKindGlyph(props: { kind: MinimizedKind; badge: string; playing?: boolean; size?: number }) {
  const size = () => props.size ?? 15;
  return (
    <Show when={props.kind === "media" && props.playing} fallback={
      props.kind === "web" ? <UiIcon name="globe" size={size()} />
        : props.kind === "files" ? <ApiIcon name="folder" size={size()} />
          : props.kind === "images" ? <ApiIcon name="photo" size={size()} />
            : props.badge === "VID" ? <UiIcon name="video" size={size()} />
              : <UiIcon name="audio" size={size()} />
    }>
      <WaveMeter active={true} class="min-wave" />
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
    originY: number;
    maxY: number;
    currentY: number;
    moved: boolean;
  } | undefined;
  let dragRaf: number | undefined;
  let suppressNextClick = false;

  const portalHost = () => topSheetElement() ?? (typeof document !== "undefined" ? document.body : undefined);
  const groupIds = createMemo(() => props.store.groups().map(g => g.id));
  const groupById = (id: string) => props.store.groups().find(g => g.id === id);

  onCleanup(() => {
    if (dragRaf !== undefined) cancelAnimationFrame(dragRaf);
  });

  function visibleKinds(group: MinimizedCardGroup): MinimizedItemSummary[] {
    const map = props.summaries();
    return group.kinds.map(kind => map[kind]).filter(item => item.active);
  }

  function startDrag(group: MinimizedCardGroup, event: PointerEvent): void {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    const closestButton = target?.closest("button");
    if (closestButton && closestButton !== event.currentTarget) return;
    const el = event.currentTarget as HTMLElement;
    const shell = el.closest<HTMLElement>(".min-floating-shell") ?? el;
    suppressNextClick = false;
    try { el.setPointerCapture(event.pointerId); } catch {}
    shell.dataset.dragging = "true";
    drag = {
      groupId: group.id,
      el: shell,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originY: group.y,
      maxY: Math.max(120, window.innerHeight - 140),
      currentY: group.y,
      moved: false,
    };
  }

  function moveDrag(event: PointerEvent): void {
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (Math.hypot(dx, dy) > 6) drag.moved = true;
    if (Math.abs(dy) > 4) {
      drag.currentY = Math.max(56, Math.min(drag.maxY, Math.round(drag.originY + dy)));
      if (dragRaf === undefined) {
        dragRaf = requestAnimationFrame(() => {
          dragRaf = undefined;
          if (drag?.el.isConnected) {
            drag.el.style.transform = `translate3d(0, ${drag.currentY}px, 0)`;
          }
        });
      }
    }
  }

  function cancelDrag(): void {
    if (dragRaf !== undefined) {
      cancelAnimationFrame(dragRaf);
      dragRaf = undefined;
    }
    if (drag) {
      delete drag.el.dataset.dragging;
      drag.el.style.transform = `translate3d(0, ${drag.originY}px, 0)`;
    }
    drag = undefined;
  }

  function endDrag(group: MinimizedCardGroup, event: PointerEvent): void {
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (dragRaf !== undefined) {
      cancelAnimationFrame(dragRaf);
      dragRaf = undefined;
    }
    const dx = event.clientX - drag.startX;
    const moved = drag.moved;
    const nextY = drag.currentY;
    const el = drag.el;
    delete el.dataset.dragging;
    drag = undefined;
    el.style.transform = `translate3d(0, ${nextY}px, 0)`;
    if (nextY !== group.y) {
      props.store.moveGroupY(group.id, nextY);
    }
    const willUntuck = (group.tucked === "left" && dx >= 48) || (group.tucked === "right" && dx <= -48);
    if (moved && group.tucked && !willUntuck) suppressNextClick = true;
    if (!group.tucked && Math.abs(dx) >= 68) {
      props.store.tuckGroup(group.id, dx < 0 ? "left" : "right");
    } else if (willUntuck) {
      props.store.untuckGroup(group.id);
    }
  }

  return (
    <Show when={groupIds().length > 0 && portalHost()}>
      {host => (
        <Portal mount={host()}>
          <div class="min-dock-layer" aria-label={t("最小化中のウィンドウ", "Minimized windows")} data-sheet-no-swipe="">
            <For each={groupIds()}>{groupId => {
              const group = () => groupById(groupId);
              const items = () => {
                const cur = group();
                return cur ? visibleKinds(cur) : [];
              };
              const yPos = () => group()?.y ?? 120;
              return (
                <Show when={group() && items().length > 0}>
                  <Show when={group()!.tucked} fallback={
                    <div
                      class="min-floating-shell min-floating-card"
                      style={{ transform: `translate3d(0, ${yPos()}px, 0)` }}
                    >
                      <section
                        class="min-card"
                        onPointerDown={e => { const cur = group(); if (cur) startDrag(cur, e); }}
                        onPointerMove={moveDrag}
                        onPointerUp={e => { const cur = group(); if (cur) endDrag(cur, e); }}
                        onPointerCancel={cancelDrag}
                        onLostPointerCapture={cancelDrag}
                      >
                      <div class="min-card-grip">
                        <span class="min-grip-bar" aria-hidden="true" />
                        <div class="min-card-grip-actions">
                          <Show when={props.store.groups().length > 1}>
                            <button type="button" title={t("統合", "Merge")} aria-label={t("最小化カードを統合", "Merge minimized cards")}
                              onClick={() => props.store.mergeAll()}>
                              <UiIcon name="merge" size={14} />
                            </button>
                          </Show>
                          <button type="button" title={t("左へ格納", "Tuck left")} aria-label={t("左端へ格納", "Tuck to left edge")}
                            onClick={() => props.store.tuckGroup(groupId, "left")}>
                            <UiIcon name="tuck-left" size={14} />
                          </button>
                          <button type="button" title={t("右へ格納", "Tuck right")} aria-label={t("右端へ格納", "Tuck to right edge")}
                            onClick={() => props.store.tuckGroup(groupId, "right")}>
                            <UiIcon name="tuck-right" size={14} />
                          </button>
                        </div>
                      </div>
                      <For each={items()}>{item => (
                        <div class="min-row">
                          <button type="button" class="min-row-open" onClick={() => item.onRestore()}>
                            <span class="min-icon-chip" data-kind={item.kind} data-playing={item.playing ? "true" : undefined}>
                              <DockKindGlyph kind={item.kind} badge={item.badge} playing={item.playing} size={15} />
                            </span>
                            <span class="min-title">{item.title}</span>
                            <Show when={item.count > 1}>
                              <span class="min-count mono">{item.count}</span>
                            </Show>
                          </button>
                          <Show when={items().length > 1}>
                            <button type="button" class="min-row-btn" title={t("分離", "Split")} aria-label={t(`${item.title} を分離`, `Split ${item.title}`)}
                              onClick={() => props.store.splitKind(item.kind)}>
                              <UiIcon name="split" size={14} />
                            </button>
                          </Show>
                          <button type="button" class="min-row-btn" title={t("閉じる", "Close")} aria-label={t(`${item.title} を閉じる`, `Close ${item.title}`)}
                            onClick={() => { item.onClose(); props.store.removeKind(item.kind); }}>
                            <ApiIcon name="x" size={14} />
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
                        style={{ transform: `translate3d(0, ${yPos()}px, 0)` }}
                      >
                        <button
                          type="button"
                          class="min-edge-tab"
                          data-side={side()}
                          aria-label={t("最小化カードを開く", "Open minimized card")}
                          title={items().map(i => i.title).join(" / ")}
                          onPointerDown={e => { const cur = group(); if (cur) startDrag(cur, e); }}
                          onPointerMove={moveDrag}
                          onPointerUp={e => { const cur = group(); if (cur) endDrag(cur, e); }}
                          onPointerCancel={cancelDrag}
                          onLostPointerCapture={cancelDrag}
                          onClick={() => {
                            if (suppressNextClick) {
                              suppressNextClick = false;
                              return;
                            }
                            const list = items();
                            props.store.untuckGroup(groupId);
                            if (list.length === 1) list[0]!.onRestore();
                          }}
                        >
                          <span class="min-edge-arrow" aria-hidden="true">
                            <Show when={side() === "left"} fallback={<UiIcon name="chevron-left" size={14} />}>
                              <ApiIcon name="chevron-right" size={14} />
                            </Show>
                          </span>
                          <For each={items()}>{item => (
                            <span class="min-edge-icon" data-kind={item.kind} data-playing={item.playing ? "true" : undefined}>
                              <DockKindGlyph kind={item.kind} badge={item.badge} playing={item.playing} size={13} />
                            </span>
                          )}</For>
                        </button>
                      </div>
                    )}
                  </Show>
                </Show>
              );
            }}</For>
          </div>
        </Portal>
      )}
    </Show>
  );
}
