const EDITING_SELECTOR = "textarea, input:not([type=radio], [type=checkbox], [type=button]), [contenteditable=true]";
const FIXED_COMPOSER_SELECTOR = ".chat-composer, .direct-api-composer";
const SKIP_SCROLL_INTO_VIEW_SELECTOR = ".session-search input, .chat-composer *, .direct-api-composer *";
const OFFSET_PROBE_DELAYS_MS = [80, 200] as const;
const BLUR_SETTLE_DELAY_MS = 480;

export interface SplitLayoutInput {
  matches: boolean;
  currentSplit: boolean;
  keyboardOpen: boolean;
  viewportWidth: number;
}

/**
 * タッチ端末の 720px 以上で仮想キーボードが開いたときは、高さ縮小だけで split を落とさない。
 * キーボードが閉じたタイミングで再同期する。
 */
export function resolveSplitLayout(input: SplitLayoutInput): boolean {
  if (!input.matches && input.currentSplit && input.keyboardOpen && input.viewportWidth >= 720) {
    return true;
  }
  return input.matches;
}

export interface KeyboardViewportOptions {
  win?: Window;
  doc?: Document;
  onKeyboardChange?: (open: boolean) => void;
}

export interface KeyboardViewportController {
  sync: () => void;
  isOpen: () => boolean;
  dispose: () => void;
}

function shouldSkipScrollIntoView(element: Element): boolean {
  if (element.matches?.(SKIP_SCROLL_INTO_VIEW_SELECTOR)) return true;
  if (element.closest?.(FIXED_COMPOSER_SELECTOR)) return true;
  return false;
}

export function createKeyboardViewport(options: KeyboardViewportOptions = {}): KeyboardViewportController {
  const win = options.win ?? window;
  const doc = options.doc ?? document;
  const viewport = win.visualViewport;
  const root = doc.documentElement;
  if (!viewport || !root) {
    return {
      sync: () => {},
      isOpen: () => false,
      dispose: () => {},
    };
  }

  const touch = win.matchMedia?.("(pointer: coarse)") ?? { matches: false };
  let restingHeight = win.innerHeight;
  let layoutWidth = win.innerWidth;
  let visibleHeight = Math.floor(viewport.height);
  let keyboardOpen = false;
  let settleTimer: number | undefined;
  let offsetProbeRaf: number | undefined;
  const offsetProbeTimers = new Set<number>();
  let disposed = false;

  const setCssVar = (name: string, value: string) => {
    if (value) root.style.setProperty(name, value);
    else root.style.removeProperty(name);
  };

  const clearOffsetProbes = () => {
    if (offsetProbeRaf !== undefined) {
      win.cancelAnimationFrame?.(offsetProbeRaf);
      offsetProbeRaf = undefined;
    }
    for (const id of offsetProbeTimers) {
      win.clearTimeout(id);
    }
    offsetProbeTimers.clear();
  };

  const syncViewportVars = () => {
    if (!keyboardOpen) {
      setCssVar("--tailii-app-top", "");
      setCssVar("--tailii-app-height", "");
      setCssVar("--tailii-keyboard-inset", "");
      setCssVar("--tailii-search-top", "");
      return;
    }
    const height = win.innerHeight;
    const visible = Math.floor(viewport.height);
    const top = Math.max(0, Math.round(viewport.offsetTop));
    const needsViewportBox = visible < height || top > 0;
    setCssVar("--tailii-app-top", needsViewportBox ? `${top}px` : "");
    setCssVar("--tailii-app-height", needsViewportBox ? `${visible}px` : "");
    setCssVar(
      "--tailii-keyboard-inset",
      needsViewportBox ? `${Math.max(0, Math.round(height - visible - top))}px` : "",
    );
    setCssVar("--tailii-search-top", `${top}px`);
    if (top > 0) clearOffsetProbes();
  };

  const scheduleOffsetProbe = () => {
    clearOffsetProbes();
    if (typeof win.requestAnimationFrame === "function") {
      offsetProbeRaf = win.requestAnimationFrame(() => {
        offsetProbeRaf = undefined;
        if (!disposed && keyboardOpen) syncViewportVars();
      });
    }
    for (const delay of OFFSET_PROBE_DELAYS_MS) {
      const id = win.setTimeout(() => {
        offsetProbeTimers.delete(id);
        if (!disposed && keyboardOpen) syncViewportVars();
      }, delay);
      offsetProbeTimers.add(id);
    }
  };

  const fitKeyboard = (forceClose = false) => {
    if (disposed) return;
    win.clearTimeout(settleTimer);
    settleTimer = undefined;
    const focused = doc.activeElement;
    const editing = Boolean(focused?.matches?.(EDITING_SELECTOR));
    const height = win.innerHeight;
    const width = win.innerWidth;
    const visible = Math.floor(viewport.height);
    const top = Math.max(0, Math.round(viewport.offsetTop));
    const resized = visible !== visibleHeight || width !== layoutWidth;
    if (width !== layoutWidth || (!editing && (!keyboardOpen || forceClose)) || height > restingHeight) {
      restingHeight = height;
    }
    layoutWidth = width;
    visibleHeight = visible;
    // ブラウザーの拡大中は通常のレイアウトを保つ。
    const atNormalScale = Math.abs(viewport.scale - 1) < 0.01;
    const keyboardResized = visible < height - 75
      || (touch.matches && height < restingHeight - 1)
      || (editing && top > 2);
    const prevOpen = keyboardOpen;
    keyboardOpen = !forceClose && atNormalScale && keyboardResized && (editing || keyboardOpen);
    root.toggleAttribute("data-tailii-keyboard", keyboardOpen);
    syncViewportVars();
    if (keyboardOpen && top === 0) {
      // WebKit は resize の 50〜150ms 後に通知なしで offsetTop を更新することがある。
      scheduleOffsetProbe();
    } else {
      clearOffsetProbes();
    }
    // 検索欄と固定コンポーザーは可視領域に合わせて配置済みのため、外側のスクロールを誘発しない。
    if (focused && editing && resized && atNormalScale && !shouldSkipScrollIntoView(focused)) {
      focused.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
    // フォーカスが先に外れても、キーボードが閉じ切るまで下の帯を待たせる。
    if (!editing && keyboardOpen) {
      settleTimer = win.setTimeout(() => {
        settleTimer = undefined;
        if (disposed) return;
        fitKeyboard(true);
      }, BLUR_SETTLE_DELAY_MS);
    }
    if (keyboardOpen !== prevOpen) {
      options.onKeyboardChange?.(keyboardOpen);
    }
  };

  const onFitEvent = () => {
    fitKeyboard(false);
  };

  const onViewportScroll = () => {
    if (disposed) return;
    const height = win.innerHeight;
    const visible = Math.floor(viewport.height);
    const top = Math.max(0, Math.round(viewport.offsetTop));
    if (!keyboardOpen && (visible !== visibleHeight || top > 2)) {
      fitKeyboard(false);
      return;
    }
    if (keyboardOpen && top <= 2 && visible >= height - 75 && !(touch.matches && height < restingHeight - 1)) {
      fitKeyboard(false);
      return;
    }
    syncViewportVars();
  };

  const afterFocusChange = () => {
    queueMicrotask(() => {
      if (!disposed) fitKeyboard(false);
    });
  };

  viewport.addEventListener("resize", onFitEvent);
  viewport.addEventListener("scroll", onViewportScroll);
  win.addEventListener("resize", onFitEvent);
  win.addEventListener("pageshow", onFitEvent);
  doc.addEventListener("focusin", onFitEvent);
  doc.addEventListener("focusout", afterFocusChange);

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    keyboardOpen = false;
    viewport.removeEventListener("resize", onFitEvent);
    viewport.removeEventListener("scroll", onViewportScroll);
    win.removeEventListener("resize", onFitEvent);
    win.removeEventListener("pageshow", onFitEvent);
    doc.removeEventListener("focusin", onFitEvent);
    doc.removeEventListener("focusout", afterFocusChange);
    win.clearTimeout(settleTimer);
    settleTimer = undefined;
    clearOffsetProbes();
    root.style.removeProperty("--tailii-app-top");
    root.style.removeProperty("--tailii-app-height");
    root.style.removeProperty("--tailii-keyboard-inset");
    root.style.removeProperty("--tailii-search-top");
    root.removeAttribute("data-tailii-keyboard");
  };

  return {
    sync: onFitEvent,
    isOpen: () => keyboardOpen,
    dispose,
  };
}

export function bindKeyboardViewport(options?: KeyboardViewportOptions): () => void {
  return createKeyboardViewport(options).dispose;
}
