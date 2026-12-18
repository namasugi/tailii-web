export const sheetEdgeSwipeWidth = 36;
const bezelBlockWidth = 8;
const minBezelX = -8;
const browserEdgeExcludedSelector = [
  "button",
  "input",
  "textarea",
  "label",
  "select",
  "a",
  "summary",
  "[contenteditable]",
  "pre",
  ".md-table-wrap",
  ".diff-lines",
  ".filter-tab-ribbon",
  ".usage-dial",
  ".image-preview-canvas",
  ".review-drawing-viewport",
  "[data-sheet-no-swipe]",
].join(", ");

function resolveTargetElement(target: EventTarget | null): Element | null {
  if (typeof Element !== "undefined" && target instanceof Element) return target;
  if (typeof Node !== "undefined" && target instanceof Node) return target.parentElement;
  return null;
}

export function bindBrowserEdgeGuard(doc: Document = document, win: Window = window): () => void {
  function touchStart(event: TouchEvent): void {
    const touch = event.touches[0];
    if (!touch || event.touches.length !== 1 || !event.cancelable || event.defaultPrevented) return;
    if (win.visualViewport && Math.abs(win.visualViewport.scale - 1) >= 0.02) return;
    if (doc.getSelection?.()?.isCollapsed === false) return;
    const target = resolveTargetElement(event.target);
    if (!target) return;
    const mobileWidth = win.matchMedia?.("(max-width: 760px)").matches ?? false;
    const inAppSurface = Boolean(target.closest(".app-shell, dialog[open]"));
    const standalone = (win.matchMedia?.("(display-mode: standalone)").matches ?? false)
      || (win.navigator as { standalone?: boolean } | undefined)?.standalone === true;
    const edge = mobileWidth && inAppSurface ? (standalone ? 4 : 8) : 18;
    const x = touch.clientX;
    if (x >= edge && x <= win.innerWidth - edge) return;
    if (target.closest(browserEdgeExcludedSelector)) return;
    event.preventDefault();
  }

  const activeCapture: AddEventListenerOptions = { capture: true, passive: false };
  doc.addEventListener("touchstart", touchStart, activeCapture);
  return () => {
    doc.removeEventListener("touchstart", touchStart, activeCapture);
  };
}

export interface SheetEdgeSwipeGuard {
  canSwipe: () => boolean;
  canBlockStart?: (target: Element) => boolean;
}

export function bindSheetEdgeSwipe(
  dialog: HTMLDialogElement,
  guard: (() => boolean) | SheetEdgeSwipeGuard,
): () => void {
  // iOS WebKit は touch-action: pan-y の面でも画面左端から履歴をさかのぼれる。
  if (!CSS.supports("-webkit-touch-callout", "none")) return () => {};

  const canSwipe = typeof guard === "function" ? guard : guard.canSwipe;
  const canBlockStart = typeof guard === "function" ? undefined : guard.canBlockStart;
  const document = dialog.ownerDocument;
  let start: { id: number; x: number; y: number; locked: boolean } | undefined;

  function touchStart(event: TouchEvent): void {
    const touch = event.touches[0];
    const target = resolveTargetElement(event.target);
    const insideEdge = !!touch && event.touches.length === 1
      && touch.clientX >= minBezelX && touch.clientX < sheetEdgeSwipeWidth
      && !!target && target.closest("dialog") === dialog;
    if (!insideEdge) {
      start = undefined;
      return;
    }
    start = { id: touch.identifier, x: touch.clientX, y: touch.clientY, locked: false };
    // WKWebView / Safari は touchstart 時点で物理画面端の履歴ジェスチャーを評価するため、
    // 操作部品でない最左端（< 8px）のみ touchstart 段階で抑止し、それより内側の縦スクロールは妨げない。
    if (touch.clientX < bezelBlockWidth && event.cancelable && canSwipe() && canBlockStart?.(target)) {
      event.preventDefault();
    }
  }

  function touchMove(event: TouchEvent): void {
    const touch = event.touches[0];
    if (!start || !touch || event.touches.length !== 1 || touch.identifier !== start.id
      || !event.cancelable || !canSwipe()) return;
    if (start.locked) {
      event.preventDefault();
      return;
    }
    const dx = touch.clientX - start.x;
    const dy = Math.abs(touch.clientY - start.y);
    // 縦スクロールが明確になった場合は左端監視を解く。
    if (dy >= 8 && dy > Math.max(0, dx) * 1.4) {
      start = undefined;
      return;
    }
    // 履歴の静止画が出る前に、右へ進む最初の移動をシートに渡す。
    if (dx > 0 && dx >= dy * 0.8) {
      start.locked = true;
      event.preventDefault();
    }
  }

  function touchEnd(): void {
    start = undefined;
  }

  const passiveCapture = { capture: true, passive: true };
  const activeCapture = { capture: true, passive: false };
  document.addEventListener("touchstart", touchStart, activeCapture);
  document.addEventListener("touchmove", touchMove, activeCapture);
  document.addEventListener("touchend", touchEnd, passiveCapture);
  document.addEventListener("touchcancel", touchEnd, passiveCapture);
  return () => {
    document.removeEventListener("touchstart", touchStart, activeCapture);
    document.removeEventListener("touchmove", touchMove, activeCapture);
    document.removeEventListener("touchend", touchEnd, passiveCapture);
    document.removeEventListener("touchcancel", touchEnd, passiveCapture);
  };
}
