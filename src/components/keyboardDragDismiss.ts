export const KEYBOARD_COMPOSER_SELECTOR = ".chat-composer, .direct-api-composer, [data-keyboard-composer]";

export const KEYBOARD_DRAG_IGNORE_SELECTOR =
  "[data-sheet-no-swipe], [data-review-no-swipe], canvas, input[type='range'], [role='slider']";

export const KEYBOARD_DRAG_CONFIG = {
  maxDragOffset: 72,
  dragDamping: 0.65,
  startSlop: 8,
  horizontalAbortSlop: 12,
  composerRatio: 1.25,
  contentRatio: 1.1,
  horizontalRatio: 1.15,
  logCancelMargin: 8,
  composerDismissPull: 36,
  composerReleaseMinPull: 28,
  composerCancelPull: 24,
  flickVelocity: 0.45,
  flickMinPull: 18,
  focusedInputDismissPull: 32,
  focusedInputReleaseMinPull: 24,
  bottomBandHeight: 56,
  bottomBandMinDy: 24,
  overscrollDismissDy: 48,
  overscrollReleaseMinDy: 36,
  reversalPx: 14,
  reversalVelocity: -0.2,
  velocityWindowMs: 60,
  velocityStaleMs: 120,
  returnDurationMs: 210,
} as const;

const EDITABLE_INPUT_TYPES = new Set([
  "",
  "text",
  "search",
  "url",
  "email",
  "tel",
  "password",
  "number",
]);

export type KeyboardDragMode =
  | "log-to-composer"
  | "composer"
  | "focused-input"
  | "no-composer-content";

export interface KeyboardDragStartInput {
  x: number;
  y: number;
  time: number;
  /** Resting top edge (`clientY`) of the bottom composer if the focused input is inside one. */
  composerTop?: number | null;
  /** Whether the touch started inside the bottom composer. */
  startedInComposer?: boolean;
  /** Whether the touch started directly on/inside the focused editable element. */
  startedInFocusedInput?: boolean;
  /** `scrollTop` of the touched `<textarea>`, if the touch started inside a textarea. */
  textareaScrollTop?: number;
  /** Visual viewport bottom in layout viewport (`clientY`) coordinates. */
  viewportBottom: number;
  /** `scrollTop` of the nearest vertical scroll container at touchstart (`0` if none / at top). */
  scrollerScrollTop?: number;
  /** Whether `prefers-reduced-motion: reduce` is active. */
  reducedMotion?: boolean;
}

export interface KeyboardDragMoveInput {
  x: number;
  y: number;
  time: number;
  viewportBottom?: number;
  scrollerScrollTop?: number;
}

export interface KeyboardDragEndInput {
  x: number;
  y: number;
  time: number;
  viewportBottom?: number;
  scrollerScrollTop?: number;
}

export interface KeyboardDragSnapshot {
  active: boolean;
  mode: KeyboardDragMode | null;
  engaged: boolean;
  armed: boolean;
  dragY: number;
}

export interface KeyboardDragEndResult {
  dismiss: boolean;
  hadVisualDrag: boolean;
  mode: KeyboardDragMode | null;
}

export interface KeyboardDragTracker {
  start(input: KeyboardDragStartInput): KeyboardDragSnapshot;
  move(input: KeyboardDragMoveInput): KeyboardDragSnapshot;
  end(input: KeyboardDragEndInput): KeyboardDragEndResult;
  cancel(): { hadVisualDrag: boolean };
  snapshot(): KeyboardDragSnapshot;
}

interface Sample {
  y: number;
  time: number;
}

interface ActiveGesture {
  mode: KeyboardDragMode;
  startX: number;
  startY: number;
  composerTop: number | null;
  viewportBottom: number;
  scrollerStartedAtTop: boolean;
  reducedMotion: boolean;
  engaged: boolean;
  armed: boolean;
  dragY: number;
  hadVisualDrag: boolean;
  peakY: number;
  troughY: number;
  peakPull: number;
  reversingUp: boolean;
  samples: Sample[];
}

const INACTIVE_SNAPSHOT: KeyboardDragSnapshot = {
  active: false,
  mode: null,
  engaged: false,
  armed: false,
  dragY: 0,
};

export function isEditableElement(el: unknown): el is HTMLElement {
  if (!el || typeof el !== "object") return false;
  const candidate = el as Partial<HTMLInputElement & HTMLTextAreaElement & HTMLElement>;
  if (typeof candidate.tagName !== "string") return false;
  const tag = candidate.tagName.toUpperCase();
  if (tag === "TEXTAREA") {
    return !candidate.disabled && !candidate.readOnly;
  }
  if (tag === "INPUT") {
    if (candidate.disabled || candidate.readOnly) return false;
    const rawType = typeof candidate.type === "string"
      ? candidate.type
      : candidate.getAttribute?.("type") ?? "";
    return EDITABLE_INPUT_TYPES.has(rawType.toLowerCase());
  }
  if (candidate.isContentEditable === true) return true;
  const contentEditable = candidate.getAttribute?.("contenteditable");
  if (typeof contentEditable === "string") {
    const normalized = contentEditable.toLowerCase();
    return normalized === "" || normalized === "true" || normalized === "plaintext-only";
  }
  return false;
}

export function computeKeyboardDragOffset(pullPx: number): number {
  return Math.min(KEYBOARD_DRAG_CONFIG.maxDragOffset, Math.max(0, pullPx * KEYBOARD_DRAG_CONFIG.dragDamping));
}

export function isSheetSwipeActive(target?: Element | null, root?: ParentNode | null): boolean {
  if (target?.closest?.("dialog[data-swipe]")) return true;
  return Boolean(root?.querySelector?.("dialog[data-swipe]"));
}

export function shouldIgnoreKeyboardDragTarget(
  target: Element | null | undefined,
  root?: ParentNode | null,
): boolean {
  if (!target) return true;
  if (target.closest?.(KEYBOARD_DRAG_IGNORE_SELECTOR)) return true;
  if (isSheetSwipeActive(target, root)) return true;
  const header = target.closest?.("[data-sheet-header]");
  if (header) {
    const dialog = header.closest?.("dialog");
    if (dialog ? dialog.hasAttribute("data-swipe-down") : Boolean(header.closest?.("[data-swipe-down]"))) {
      return true;
    }
  }
  return false;
}

function computeVelocity(samples: ReadonlyArray<Sample>, y: number, time: number): number {
  const latest = samples[samples.length - 1];
  if (!latest) return 0;
  // Finger paused motionless before release — do not treat an earlier flick as active velocity.
  if (time - latest.time > KEYBOARD_DRAG_CONFIG.velocityStaleMs && Math.abs(y - latest.y) < 1) {
    return 0;
  }
  let ref: Sample | undefined;
  for (let i = samples.length - 1; i >= 0; i--) {
    const sample = samples[i];
    if (!sample) continue;
    const dt = time - sample.time;
    if (dt <= 0) continue;
    if (dt <= KEYBOARD_DRAG_CONFIG.velocityWindowMs) {
      ref = sample;
    } else {
      if (!ref) ref = sample;
      break;
    }
  }
  if (!ref) return 0;
  const dt = time - ref.time;
  return dt > 0 ? (y - ref.y) / dt : 0;
}

function recordSample(samples: Sample[], y: number, time: number): void {
  const last = samples[samples.length - 1];
  if (last && time <= last.time) {
    last.y = y;
    return;
  }
  samples.push({ y, time });
  const cutoff = time - 200;
  while (samples.length > 2) {
    const second = samples[1];
    if (!second || second.time >= cutoff) break;
    samples.shift();
  }
}

function updateReversal(gesture: ActiveGesture, y: number): void {
  if (y > gesture.peakY) {
    gesture.peakY = y;
    gesture.troughY = y;
    gesture.reversingUp = false;
  } else if (gesture.reversingUp) {
    if (y < gesture.troughY) {
      gesture.troughY = y;
    } else if (y - gesture.troughY >= KEYBOARD_DRAG_CONFIG.reversalPx) {
      gesture.reversingUp = false;
      gesture.peakY = y;
    }
  } else if (gesture.peakY - y >= KEYBOARD_DRAG_CONFIG.reversalPx) {
    gesture.reversingUp = true;
    gesture.troughY = y;
  }
}

function snapshotOf(gesture: ActiveGesture | null): KeyboardDragSnapshot {
  if (!gesture) return INACTIVE_SNAPSHOT;
  return {
    active: true,
    mode: gesture.mode,
    engaged: gesture.engaged,
    armed: gesture.armed,
    dragY: gesture.dragY,
  };
}

export function createKeyboardDragTracker(): KeyboardDragTracker {
  let gesture: ActiveGesture | null = null;

  function evaluate(
    current: ActiveGesture,
    x: number,
    y: number,
    time: number,
    viewportBottom?: number,
    scrollerScrollTop?: number,
    record = true,
  ): boolean {
    if (viewportBottom !== undefined && Number.isFinite(viewportBottom)) {
      current.viewportBottom = viewportBottom;
    }
    const velocity = computeVelocity(current.samples, y, time);
    if (record) recordSample(current.samples, y, time);

    const dx = x - current.startX;
    const dy = y - current.startY;
    const absDx = Math.abs(dx);
    const absDy = Math.abs(dy);

    if (current.mode === "log-to-composer") {
      const composerTop = current.composerTop!;
      if (!current.engaged) {
        if (absDx >= KEYBOARD_DRAG_CONFIG.horizontalAbortSlop && absDx > absDy * KEYBOARD_DRAG_CONFIG.horizontalRatio) {
          return false;
        }
        if (
          y >= composerTop
          && dy >= KEYBOARD_DRAG_CONFIG.startSlop
          && dy > absDx * KEYBOARD_DRAG_CONFIG.contentRatio
        ) {
          current.engaged = true;
          current.peakY = y;
          current.troughY = y;
          current.reversingUp = false;
        } else {
          return true;
        }
      } else {
        updateReversal(current, y);
      }

      const pull = Math.max(0, y - composerTop);
      current.dragY = current.reducedMotion ? 0 : computeKeyboardDragOffset(pull);
      if (current.dragY > 0) current.hadVisualDrag = true;

      const activelyReversingUp = current.reversingUp || velocity <= KEYBOARD_DRAG_CONFIG.reversalVelocity;
      const pastThreshold = y >= composerTop + KEYBOARD_DRAG_CONFIG.logCancelMargin;
      const isFlick = y >= composerTop
        && velocity >= KEYBOARD_DRAG_CONFIG.flickVelocity
        && dy >= KEYBOARD_DRAG_CONFIG.flickMinPull;
      current.armed = !activelyReversingUp && (pastThreshold || isFlick);
      return true;
    }

    if (current.mode === "composer") {
      if (!current.engaged) {
        if (Math.max(absDx, absDy) < KEYBOARD_DRAG_CONFIG.startSlop) return true;
        if (dy <= 0 || dy <= absDx * KEYBOARD_DRAG_CONFIG.composerRatio) return false;
        current.engaged = true;
        current.peakY = y;
        current.troughY = y;
        current.peakPull = dy;
        current.reversingUp = false;
      } else {
        updateReversal(current, y);
      }

      const pull = Math.max(0, dy);
      if (pull < KEYBOARD_DRAG_CONFIG.composerCancelPull) {
        current.peakPull = pull;
      } else if (pull > current.peakPull) {
        current.peakPull = pull;
      }

      current.dragY = current.reducedMotion ? 0 : computeKeyboardDragOffset(pull);
      if (current.dragY > 0) current.hadVisualDrag = true;

      const activelyReversingUp = current.reversingUp || velocity <= KEYBOARD_DRAG_CONFIG.reversalVelocity;
      const isFlick = velocity >= KEYBOARD_DRAG_CONFIG.flickVelocity && pull >= KEYBOARD_DRAG_CONFIG.flickMinPull;
      const pulledBack = pull < KEYBOARD_DRAG_CONFIG.composerCancelPull && !isFlick;
      const pastDistance = current.peakPull >= KEYBOARD_DRAG_CONFIG.composerDismissPull
        && pull >= KEYBOARD_DRAG_CONFIG.composerReleaseMinPull;
      current.armed = !activelyReversingUp && !pulledBack && (pastDistance || isFlick);
      return true;
    }

    if (current.mode === "focused-input") {
      if (!current.engaged) {
        if (Math.max(absDx, absDy) < KEYBOARD_DRAG_CONFIG.startSlop) return true;
        if (dy <= 0 || dy <= absDx * KEYBOARD_DRAG_CONFIG.composerRatio) return false;
        current.engaged = true;
        current.peakY = y;
        current.troughY = y;
        current.peakPull = dy;
        current.reversingUp = false;
      } else {
        updateReversal(current, y);
      }

      const pull = Math.max(0, dy);
      if (pull < KEYBOARD_DRAG_CONFIG.focusedInputReleaseMinPull) {
        current.peakPull = pull;
      } else if (pull > current.peakPull) {
        current.peakPull = pull;
      }

      current.dragY = 0;
      const activelyReversingUp = current.reversingUp || velocity <= KEYBOARD_DRAG_CONFIG.reversalVelocity;
      const isFlick = velocity >= KEYBOARD_DRAG_CONFIG.flickVelocity && pull >= KEYBOARD_DRAG_CONFIG.flickMinPull;
      const pastDistance = current.peakPull >= KEYBOARD_DRAG_CONFIG.focusedInputDismissPull
        && pull >= KEYBOARD_DRAG_CONFIG.focusedInputReleaseMinPull;
      current.armed = !activelyReversingUp && (pastDistance || isFlick);
      return true;
    }

    // Mode 3B: "no-composer-content"
    const scrollerAtTop = current.scrollerStartedAtTop && (scrollerScrollTop ?? 0) <= 1;
    const verticalDominant = dy > absDx * KEYBOARD_DRAG_CONFIG.contentRatio;
    const bandTop = current.viewportBottom - KEYBOARD_DRAG_CONFIG.bottomBandHeight;

    if (!current.engaged) {
      if (absDx >= KEYBOARD_DRAG_CONFIG.horizontalAbortSlop && absDx > absDy * KEYBOARD_DRAG_CONFIG.horizontalRatio) {
        return false;
      }
      if (dy >= KEYBOARD_DRAG_CONFIG.startSlop && verticalDominant) {
        const inBottomBand = y >= bandTop && dy >= KEYBOARD_DRAG_CONFIG.bottomBandMinDy;
        const overscrolled = scrollerAtTop && dy >= KEYBOARD_DRAG_CONFIG.overscrollDismissDy;
        if (inBottomBand || overscrolled) {
          current.engaged = true;
          current.peakY = y;
          current.troughY = y;
          current.peakPull = dy;
          current.reversingUp = false;
        } else {
          return true;
        }
      } else {
        return true;
      }
    } else {
      updateReversal(current, y);
    }

    const pull = Math.max(0, dy);
    if (pull < KEYBOARD_DRAG_CONFIG.overscrollReleaseMinDy) {
      current.peakPull = pull;
    } else if (pull > current.peakPull) {
      current.peakPull = pull;
    }

    current.dragY = 0;
    const activelyReversingUp = current.reversingUp || velocity <= KEYBOARD_DRAG_CONFIG.reversalVelocity;
    const inBottomBand = verticalDominant && y >= bandTop && dy >= KEYBOARD_DRAG_CONFIG.bottomBandMinDy;
    const overscrolled = verticalDominant
      && scrollerAtTop
      && current.peakPull >= KEYBOARD_DRAG_CONFIG.overscrollDismissDy
      && dy >= KEYBOARD_DRAG_CONFIG.overscrollReleaseMinDy;
    current.armed = !activelyReversingUp && (inBottomBand || overscrolled);
    return true;
  }

  return {
    start(input) {
      gesture = null;
      if (input.textareaScrollTop !== undefined && input.textareaScrollTop > 1) {
        return INACTIVE_SNAPSHOT;
      }

      const hasComposer = typeof input.composerTop === "number" && Number.isFinite(input.composerTop);
      let mode: KeyboardDragMode;
      if (hasComposer) {
        if (input.startedInComposer || input.startedInFocusedInput) {
          mode = "composer";
        } else if (input.y < input.composerTop!) {
          mode = "log-to-composer";
        } else {
          mode = "no-composer-content";
        }
      } else if (input.startedInFocusedInput) {
        mode = "focused-input";
      } else {
        mode = "no-composer-content";
      }

      gesture = {
        mode,
        startX: input.x,
        startY: input.y,
        composerTop: hasComposer ? input.composerTop! : null,
        viewportBottom: input.viewportBottom,
        scrollerStartedAtTop: (input.scrollerScrollTop ?? 0) <= 1,
        reducedMotion: Boolean(input.reducedMotion),
        engaged: false,
        armed: false,
        dragY: 0,
        hadVisualDrag: false,
        peakY: input.y,
        troughY: input.y,
        peakPull: 0,
        reversingUp: false,
        samples: [{ y: input.y, time: input.time }],
      };
      return snapshotOf(gesture);
    },

    move(input) {
      if (!gesture) return INACTIVE_SNAPSHOT;
      const keepGoing = evaluate(
        gesture,
        input.x,
        input.y,
        input.time,
        input.viewportBottom,
        input.scrollerScrollTop,
        true,
      );
      if (!keepGoing) {
        gesture = null;
        return INACTIVE_SNAPSHOT;
      }
      return snapshotOf(gesture);
    },

    end(input) {
      if (!gesture) {
        return { dismiss: false, hadVisualDrag: false, mode: null };
      }
      const current = gesture;
      gesture = null;
      const keepGoing = evaluate(
        current,
        input.x,
        input.y,
        input.time,
        input.viewportBottom,
        input.scrollerScrollTop,
        false,
      );
      return {
        dismiss: keepGoing && current.engaged && current.armed,
        hadVisualDrag: current.hadVisualDrag,
        mode: current.mode,
      };
    },

    cancel() {
      const hadVisualDrag = gesture?.hadVisualDrag ?? false;
      gesture = null;
      return { hadVisualDrag };
    },

    snapshot() {
      return snapshotOf(gesture);
    },
  };
}

function isElementLike(value: unknown): value is Element {
  if (!value || typeof value !== "object") return false;
  if (typeof Element !== "undefined" && value instanceof Element) return true;
  const candidate = value as Partial<Element>;
  return typeof candidate.closest === "function" && typeof candidate.contains === "function";
}

function findTouchById(list: TouchList | ArrayLike<Touch> | undefined, id: number): Touch | undefined {
  if (!list) return undefined;
  for (let i = 0; i < list.length; i++) {
    const touch = list[i];
    if (touch && touch.identifier === id) return touch;
  }
  return undefined;
}

function findVerticalScroller(target: Element, win?: Window | null): Element | null {
  let current: Element | null = target;
  while (current) {
    if (current.scrollHeight > current.clientHeight + 1) {
      if (win?.getComputedStyle) {
        const overflowY = win.getComputedStyle(current).overflowY;
        if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") {
          return current;
        }
      } else {
        return current;
      }
    }
    current = current.parentElement;
  }
  return null;
}

function getViewportBottom(win?: Window | null): number {
  const vv = win?.visualViewport;
  if (vv && typeof vv.height === "number") {
    return (typeof vv.offsetTop === "number" ? vv.offsetTop : 0) + vv.height;
  }
  return win?.innerHeight ?? 0;
}

function isPinchZoomed(win?: Window | null): boolean {
  const scale = win?.visualViewport?.scale;
  return typeof scale === "number" && Math.abs(scale - 1) >= 0.05;
}

function prefersReducedMotion(win?: Window | null): boolean {
  return Boolean(win?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
}

export function bindKeyboardDragDismiss(root?: Document | HTMLElement): () => void {
  const targetRoot = root ?? (typeof document !== "undefined" ? document : undefined);
  if (!targetRoot) return () => {};

  const doc = "activeElement" in targetRoot ? targetRoot : targetRoot.ownerDocument;
  if (!doc) return () => {};
  const win = doc.defaultView ?? (typeof window !== "undefined" ? window : null);

  const tracker = createKeyboardDragTracker();
  let styledComposer: HTMLElement | null = null;
  let returnTimer: ReturnType<typeof setTimeout> | undefined;
  let session: {
    touchId: number;
    activeElement: HTMLElement;
    composer: HTMLElement | null;
    scroller: Element | null;
    reducedMotion: boolean;
  } | null = null;

  function clearReturnTimer(): void {
    if (returnTimer !== undefined) {
      clearTimeout(returnTimer);
      returnTimer = undefined;
    }
  }

  function clearComposerImmediately(el?: HTMLElement | null): void {
    clearReturnTimer();
    const target = el ?? styledComposer;
    if (target) {
      if (target.dataset) delete target.dataset.keyboardDrag;
      target.style?.removeProperty("--keyboard-drag-y");
      if (target === styledComposer) styledComposer = null;
    }
  }

  function applyComposerDrag(composer: HTMLElement, dragY: number): void {
    clearReturnTimer();
    if (styledComposer && styledComposer !== composer) {
      clearComposerImmediately(styledComposer);
    }
    styledComposer = composer;
    composer.dataset.keyboardDrag = "active";
    composer.style.setProperty("--keyboard-drag-y", `${Math.round(dragY * 10) / 10}px`);
  }

  function springComposerBack(composer: HTMLElement | null, reduced: boolean): void {
    clearReturnTimer();
    if (!composer) return;
    if (reduced || composer.dataset?.keyboardDrag !== "active") {
      clearComposerImmediately(composer);
      return;
    }
    styledComposer = composer;
    composer.dataset.keyboardDrag = "return";
    composer.style.setProperty("--keyboard-drag-y", "0px");
    returnTimer = setTimeout(() => {
      returnTimer = undefined;
      clearComposerImmediately(composer);
    }, KEYBOARD_DRAG_CONFIG.returnDurationMs);
  }

  function cancelSession(): void {
    const current = session;
    session = null;
    const { hadVisualDrag } = tracker.cancel();
    if (current?.composer && hadVisualDrag) {
      springComposerBack(current.composer, current.reducedMotion);
    } else if (current?.composer) {
      clearComposerImmediately(current.composer);
    }
  }

  function onTouchStart(event: TouchEvent): void {
    if (event.touches.length !== 1) {
      if (session) cancelSession();
      return;
    }
    if (session) cancelSession();
    if (isPinchZoomed(win)) return;

    const activeElement = doc.activeElement;
    if (!isEditableElement(activeElement)) return;

    const target = event.target;
    if (!isElementLike(target)) return;
    if (shouldIgnoreKeyboardDragTarget(target, doc)) return;

    const touch = event.touches[0];
    if (!touch) return;

    const composer = (activeElement.closest?.(KEYBOARD_COMPOSER_SELECTOR) as HTMLElement | null) ?? null;
    if (composer && composer.dataset?.keyboardDrag === "return") {
      clearComposerImmediately(composer);
    }

    const startedInComposer = Boolean(composer && composer.contains(target));
    const startedInFocusedInput = activeElement === target || Boolean(activeElement.contains?.(target));
    const touchedTextarea = target.closest?.("textarea") as HTMLTextAreaElement | null;
    const textareaScrollTop = touchedTextarea ? touchedTextarea.scrollTop : undefined;
    const composerTop = composer ? composer.getBoundingClientRect().top : null;
    const needsScroller = !startedInFocusedInput
      && (!composer || (!startedInComposer && !(composerTop !== null && touch.clientY < composerTop)));
    const scroller = needsScroller ? findVerticalScroller(target, win) : null;
    const reducedMotion = prefersReducedMotion(win);

    const snap = tracker.start({
      x: touch.clientX,
      y: touch.clientY,
      time: event.timeStamp,
      composerTop,
      startedInComposer,
      startedInFocusedInput,
      textareaScrollTop,
      viewportBottom: getViewportBottom(win),
      scrollerScrollTop: scroller?.scrollTop ?? 0,
      reducedMotion,
    });
    if (!snap.active) return;

    session = {
      touchId: touch.identifier,
      activeElement,
      composer,
      scroller,
      reducedMotion,
    };
  }

  function onTouchMove(event: TouchEvent): void {
    if (!session) return;
    if (event.touches.length !== 1 || isPinchZoomed(win)) {
      cancelSession();
      return;
    }
    if (isSheetSwipeActive(session.activeElement, doc) || doc.activeElement !== session.activeElement) {
      cancelSession();
      return;
    }
    const touch = findTouchById(event.touches, session.touchId);
    if (!touch) {
      cancelSession();
      return;
    }

    const snap = tracker.move({
      x: touch.clientX,
      y: touch.clientY,
      time: event.timeStamp,
      viewportBottom: getViewportBottom(win),
      scrollerScrollTop: session.scroller?.scrollTop ?? 0,
    });
    if (!snap.active) {
      cancelSession();
      return;
    }

    if (session.composer && !session.reducedMotion) {
      if (snap.engaged) {
        applyComposerDrag(session.composer, snap.dragY);
      } else if (session.composer.dataset?.keyboardDrag === "active") {
        springComposerBack(session.composer, session.reducedMotion);
      }
    }
  }

  function onTouchEnd(event: TouchEvent): void {
    if (!session) return;
    const touch = findTouchById(event.changedTouches, session.touchId);
    if (!touch) {
      cancelSession();
      return;
    }
    const current = session;
    session = null;

    if (isSheetSwipeActive(current.activeElement, doc) || doc.activeElement !== current.activeElement) {
      const { hadVisualDrag } = tracker.cancel();
      if (current.composer && hadVisualDrag) {
        springComposerBack(current.composer, current.reducedMotion);
      } else if (current.composer) {
        clearComposerImmediately(current.composer);
      }
      return;
    }

    const result = tracker.end({
      x: touch.clientX,
      y: touch.clientY,
      time: event.timeStamp,
      viewportBottom: getViewportBottom(win),
      scrollerScrollTop: current.scroller?.scrollTop ?? 0,
    });

    if (result.dismiss) {
      if (current.composer) clearComposerImmediately(current.composer);
      current.activeElement.blur();
    } else if (current.composer && result.hadVisualDrag) {
      springComposerBack(current.composer, current.reducedMotion);
    } else if (current.composer) {
      clearComposerImmediately(current.composer);
    }
  }

  function onTouchCancel(): void {
    if (session) cancelSession();
  }

  const passiveCapture: AddEventListenerOptions = { capture: true, passive: true };
  targetRoot.addEventListener("touchstart", onTouchStart as EventListener, passiveCapture);
  targetRoot.addEventListener("touchmove", onTouchMove as EventListener, passiveCapture);
  targetRoot.addEventListener("touchend", onTouchEnd as EventListener, passiveCapture);
  targetRoot.addEventListener("touchcancel", onTouchCancel as EventListener, passiveCapture);

  return () => {
    targetRoot.removeEventListener("touchstart", onTouchStart as EventListener, passiveCapture);
    targetRoot.removeEventListener("touchmove", onTouchMove as EventListener, passiveCapture);
    targetRoot.removeEventListener("touchend", onTouchEnd as EventListener, passiveCapture);
    targetRoot.removeEventListener("touchcancel", onTouchCancel as EventListener, passiveCapture);
    session = null;
    tracker.cancel();
    clearComposerImmediately();
  };
}
