export const BOTTOM_ANCHORED_SHEET_SELECTOR = ".session-action-sheet, .folder-filter-sheet";

export interface BackdropOutsideInput {
  targetIsDialog: boolean;
  clientX: number;
  clientY: number;
  rect: Pick<DOMRect, "left" | "right" | "top" | "bottom" | "width">;
  viewportWidth: number;
  keyboardOpen: boolean;
  isBottomAnchored: boolean;
}

/**
 * 背景タップでシートを閉じるべきかを判定する。
 * 仮想キーボード表示中は、キーボード領域や 1 フレームの offsetTop ずれで誤って閉じない。
 */
export function isBackdropOutsideSheet(input: BackdropOutsideInput): boolean {
  if (!input.targetIsDialog) return false;
  const { clientX, clientY, rect, viewportWidth, keyboardOpen, isBottomAnchored } = input;
  if (keyboardOpen && clientY > rect.bottom) return false;
  if (clientX < rect.left || clientX > rect.right) return true;
  if (keyboardOpen) {
    const isFullWidth = rect.width >= viewportWidth - 2;
    if (clientY < rect.top) {
      return !(isFullWidth && !isBottomAnchored);
    }
    return false;
  }
  return clientY < rect.top || clientY > rect.bottom;
}

export interface CancelGuardKeyEvent {
  key?: string;
  isComposing?: boolean;
  keyCode?: number;
}

export interface SheetCancelGuardScheduler {
  schedule: (fn: () => void) => number;
  cancel: (handle: number) => void;
}

export interface SheetCancelGuard {
  onCompositionStart: () => void;
  onCompositionEnd: () => void;
  onFocusOut: () => void;
  onKeyDown: (event: CancelGuardKeyEvent) => void;
  shouldSuppressCancel: () => boolean;
  dispose: () => void;
}

function defaultScheduler(): SheetCancelGuardScheduler {
  if (typeof requestAnimationFrame === "function" && typeof cancelAnimationFrame === "function") {
    return {
      schedule: (fn) => requestAnimationFrame(fn),
      cancel: (handle) => cancelAnimationFrame(handle),
    };
  }
  return {
    schedule: (fn) => Number(setTimeout(fn, 0)),
    cancel: (handle) => clearTimeout(handle),
  };
}

export function createSheetCancelGuard(scheduler: SheetCancelGuardScheduler = defaultScheduler()): SheetCancelGuard {
  let composing = false;
  let postCompositionGuard = false;
  let imeEscapeGuard = false;
  let clearHandle: number | undefined;

  const cancelClear = () => {
    if (clearHandle !== undefined) {
      scheduler.cancel(clearHandle);
      clearHandle = undefined;
    }
  };

  const scheduleClear = () => {
    cancelClear();
    clearHandle = scheduler.schedule(() => {
      clearHandle = undefined;
      postCompositionGuard = false;
      imeEscapeGuard = false;
    });
  };

  const onCompositionStart = () => {
    composing = true;
    postCompositionGuard = false;
    cancelClear();
  };

  const onCompositionEnd = () => {
    composing = false;
    postCompositionGuard = true;
    scheduleClear();
  };

  const onKeyDown = (event: CancelGuardKeyEvent) => {
    const isEscape = event.key === "Escape" || event.keyCode === 27;
    const isEscapeOrProcess = isEscape
      || event.key === "Process"
      || event.keyCode === 229;
    if (!isEscapeOrProcess) return;
    if (isEscape && event.isComposing === false && event.keyCode !== 229 && !postCompositionGuard) {
      composing = false;
      imeEscapeGuard = false;
      return;
    }
    if (event.isComposing || event.keyCode === 229 || composing || postCompositionGuard) {
      imeEscapeGuard = true;
      scheduleClear();
    } else if (isEscape) {
      imeEscapeGuard = false;
    }
  };

  const shouldSuppressCancel = () => composing || postCompositionGuard || imeEscapeGuard;

  const reset = () => {
    cancelClear();
    composing = false;
    postCompositionGuard = false;
    imeEscapeGuard = false;
  };

  return {
    onCompositionStart,
    onCompositionEnd,
    onFocusOut: reset,
    onKeyDown,
    shouldSuppressCancel,
    dispose: reset,
  };
}

export interface CancelGuardTarget {
  addEventListener: (type: string, listener: EventListener, options?: boolean | AddEventListenerOptions) => void;
  removeEventListener: (type: string, listener: EventListener, options?: boolean | EventListenerOptions) => void;
}

export function bindSheetCancelGuard(
  target: CancelGuardTarget,
  scheduler?: SheetCancelGuardScheduler,
): Pick<SheetCancelGuard, "shouldSuppressCancel" | "dispose"> {
  const guard = createSheetCancelGuard(scheduler);
  const handleCompositionStart: EventListener = () => guard.onCompositionStart();
  const handleCompositionEnd: EventListener = () => guard.onCompositionEnd();
  const handleFocusOut: EventListener = () => guard.onFocusOut();
  const handleKeyDown: EventListener = (event) => guard.onKeyDown(event as KeyboardEvent);

  target.addEventListener("compositionstart", handleCompositionStart, true);
  target.addEventListener("compositionend", handleCompositionEnd, true);
  target.addEventListener("focusout", handleFocusOut, true);
  target.addEventListener("keydown", handleKeyDown, true);

  return {
    shouldSuppressCancel: guard.shouldSuppressCancel,
    dispose: () => {
      target.removeEventListener("compositionstart", handleCompositionStart, true);
      target.removeEventListener("compositionend", handleCompositionEnd, true);
      target.removeEventListener("focusout", handleFocusOut, true);
      target.removeEventListener("keydown", handleKeyDown, true);
      guard.dispose();
    },
  };
}
