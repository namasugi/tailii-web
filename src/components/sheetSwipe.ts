import { springCurve } from "../motion/spring";
import { bindSheetEdgeSwipe, sheetEdgeSwipeWidth } from "./sheetEdgeSwipe";

const directionSlop = 10;
const velocitySampleMs = 40;
const controls = "a, button, input, textarea, select, label, summary, [contenteditable], [tabindex], [role=button], [role=switch], [role=slider]";
const inputControls = "input:not([data-sheet-swipe-target]), textarea, select, [contenteditable], [role=slider]";

type SwipeDirection = "right" | "down";

export function sheetSwipeDirection(dx: number, dy: number, canSwipeDown = false): "pending" | SwipeDirection | "other" {
  if (Math.max(Math.abs(dx), Math.abs(dy)) < directionSlop) return "pending";
  if (canSwipeDown && dy >= directionSlop && dy > Math.abs(dx) * 1.3) return "down";
  return dx >= directionSlop && dx > Math.abs(dy) * 1.3 ? "right" : "other";
}

export function shouldDismissSheetSwipe(
  forward: number, across: number, size: number, velocity: number, direction: SwipeDirection = "right",
): boolean {
  const distance = direction === "down" ? Math.min(118, Math.max(72, size * .2)) : Math.min(132, Math.max(80, size * .3));
  if (forward < 44 || forward <= Math.abs(across) * 1.3) return false;
  return forward >= distance || velocity >= .65;
}

interface Sample { x: number; y: number; time: number }

export function bindSheetSwipe(
  dialog: HTMLDialogElement, surface: HTMLElement, canSwipe: () => boolean, dismiss: () => boolean,
  onPreview: (progress?: number) => void, canStartDown?: (target: Element) => boolean,
) {
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let gesture: {
    id: number;
    startX: number;
    startY: number;
    width: number;
    height: number;
    acceptsDown: boolean;
    latest: Sample;
    previous: Sample;
    direction?: SwipeDirection;
  } | undefined;
  let returnTimer: number | undefined;
  let suppressClick = false;
  const stopEdgeSwipe = bindSheetEdgeSwipe(dialog, {
    canSwipe: () => !!gesture && gesture.direction !== "down" && canSwipe()
      && document.getSelection()?.isCollapsed !== false,
    canBlockStart: (target) => !target.closest(controls) && !target.closest("[data-sheet-no-swipe]"),
  });

  function resetMotion(): void {
    delete dialog.dataset.swipe;
    delete dialog.dataset.swipeDirection;
    dialog.style.removeProperty("--sheet-swipe-x");
    dialog.style.removeProperty("--sheet-swipe-y");
    dialog.style.removeProperty("--sheet-swipe-shade");
  }

  function updatePosition(offset: number, size: number, direction: SwipeDirection): void {
    const slide = Math.max(0, offset);
    const exposed = Math.min(slide / Math.max(1, size * .8), 1);
    dialog.style.setProperty(direction === "down" ? "--sheet-swipe-y" : "--sheet-swipe-x", `${slide}px`);
    dialog.style.setProperty("--sheet-swipe-shade", String((1 - exposed) ** 2));
    onPreview(exposed);
  }

  function cancelGesture(): void {
    gesture = undefined;
    if (dialog.dataset.swipe !== "drag") return;
    onPreview();
    if (reducedMotion.matches) {
      resetMotion();
      return;
    }
    dialog.dataset.swipe = "return";
    dialog.style.setProperty(dialog.dataset.swipeDirection === "down" ? "--sheet-swipe-y" : "--sheet-swipe-x", "0px");
    returnTimer = window.setTimeout(resetMotion, springCurve("glide").duration + 30);
  }

  function pointerDown(event: PointerEvent): void {
    if (event.isPrimary) suppressClick = false;
    if (event.pointerType !== "touch" || !event.isPrimary || event.button !== 0 || dialog.dataset.swipe || !canSwipe()) return;
    const target = event.target;
    if (!(target instanceof Element) || !surface.contains(target) || target.closest("dialog") !== dialog
      || target.closest("[data-sheet-no-swipe]")) return;
    // ダイアログの外側にある ::backdrop のイベントもダイアログに届く。
    // 画面左端に張り付いたシートではベゼル跨ぎのわずかな負座標も許容する。
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    const minLeft = left <= 0 ? left - 8 : left;
    if (event.clientX < minLeft || event.clientX > right || event.clientY < top || event.clientY > bottom) return;
    const fromLeftEdge = event.clientX - left < sheetEdgeSwipeWidth;
    const control = target.closest(controls);
    // 行全体がボタンの場合や左端からのスワイプ開始は、入力欄を除き右スワイプを受け付ける。
    if (control && !control.hasAttribute("data-sheet-swipe-target")) {
      if (!fromLeftEdge || target.closest(inputControls)) return;
    }
    const sample = { x: event.clientX, y: event.clientY, time: event.timeStamp };
    gesture = {
      id: event.pointerId, startX: event.clientX, startY: event.clientY,
      width: dialog.offsetWidth, height: dialog.offsetHeight,
      acceptsDown: (!control || control.hasAttribute("data-sheet-swipe-target")) && (canStartDown?.(target) ?? false),
      latest: sample, previous: sample,
    };
  }

  function pointerMove(event: PointerEvent): void {
    if (gesture?.id !== event.pointerId) return;
    if (!canSwipe() || document.getSelection()?.isCollapsed === false) {
      cancelGesture();
      return;
    }
    const dx = event.clientX - gesture.startX;
    const dy = event.clientY - gesture.startY;
    if (!gesture.direction) {
      const direction = sheetSwipeDirection(dx, dy, gesture.acceptsDown);
      if (direction === "pending") return;
      if (direction === "other") { cancelGesture(); return; }
      gesture.direction = direction;
      suppressClick = true;
      try { dialog.setPointerCapture(event.pointerId); } catch {}
      if (dialog.dataset.motion === "enter") delete dialog.dataset.motion;
      dialog.dataset.swipeDirection = direction;
      dialog.dataset.swipe = "drag";
    }
    if (event.timeStamp - gesture.latest.time >= velocitySampleMs) {
      gesture.previous = gesture.latest;
      gesture.latest = { x: event.clientX, y: event.clientY, time: event.timeStamp };
    }
    const down = gesture.direction === "down";
    updatePosition(down ? dy : dx, down ? gesture.height : gesture.width, gesture.direction);
  }

  function pointerUp(event: PointerEvent): void {
    if (gesture?.id !== event.pointerId) return;
    const { startX, startY, width, height, direction, latest, previous } = gesture;
    const dx = event.clientX - startX;
    const dy = event.clientY - startY;
    if (direction && canSwipe()) {
      const down = direction === "down";
      const forward = down ? dy : dx;
      const across = down ? dx : dy;
      const size = down ? height : width;
      const sample = event.timeStamp - latest.time < velocitySampleMs ? previous : latest;
      const velocity = (down ? event.clientY - sample.y : event.clientX - sample.x) / Math.max(1, event.timeStamp - sample.time);
      if (shouldDismissSheetSwipe(forward, across, size, velocity, direction)) {
        updatePosition(forward, size, direction);
        if (dismiss()) return;
      }
    }
    cancelGesture();
  }

  function pointerCancel(event: PointerEvent): void {
    if (event.pointerId === gesture?.id) cancelGesture();
  }

  function lostPointerCapture(event: PointerEvent): void {
    if (event.target === dialog) pointerCancel(event);
  }

  function cancelWhenAnotherTouchStarts(event: PointerEvent): void {
    if (gesture && event.pointerType === "touch" && !event.isPrimary) cancelGesture();
  }

  function preventDragClick(event: MouseEvent): void {
    if (!suppressClick || event.detail === 0) return;
    suppressClick = false;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  dialog.addEventListener("pointerdown", pointerDown);
  dialog.addEventListener("pointermove", pointerMove);
  dialog.addEventListener("pointerup", pointerUp);
  dialog.addEventListener("pointercancel", pointerCancel);
  dialog.addEventListener("lostpointercapture", lostPointerCapture);
  dialog.addEventListener("click", preventDragClick, true);
  // 次の指がシートの外に触れた場合も、進行中の操作だけを取り消す。
  document.addEventListener("pointerdown", cancelWhenAnotherTouchStarts, { capture: true, passive: true });

  return {
    reset(): void {
      const active = gesture;
      gesture = undefined;
      if (active && dialog.hasPointerCapture(active.id)) dialog.releasePointerCapture(active.id);
      window.clearTimeout(returnTimer);
      if (dialog.dataset.swipe === "drag") onPreview();
      resetMotion();
    },
    startExit(): boolean {
      if (!dialog.dataset.swipe) return false;
      gesture = undefined;
      window.clearTimeout(returnTimer);
      // 最後の移動と指を離すイベントが同じフレームでも、現在位置から続ける。
      dialog.getBoundingClientRect();
      dialog.dataset.swipe = "exit";
      return true;
    },
    dispose(): void {
      stopEdgeSwipe();
      window.clearTimeout(returnTimer);
      dialog.removeEventListener("pointerdown", pointerDown);
      dialog.removeEventListener("pointermove", pointerMove);
      dialog.removeEventListener("pointerup", pointerUp);
      dialog.removeEventListener("pointercancel", pointerCancel);
      dialog.removeEventListener("lostpointercapture", lostPointerCapture);
      dialog.removeEventListener("click", preventDragClick, true);
      document.removeEventListener("pointerdown", cancelWhenAnotherTouchStarts, true);
    },
  };
}
