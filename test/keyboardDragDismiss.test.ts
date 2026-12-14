import { afterEach, describe, expect, it, vi } from "vitest";
import {
  bindKeyboardDragDismiss,
  computeKeyboardDragOffset,
  createKeyboardDragTracker,
  isEditableElement,
  KEYBOARD_COMPOSER_SELECTOR,
  shouldIgnoreKeyboardDragTarget,
} from "../src/components/keyboardDragDismiss";

describe("isEditableElement", () => {
  it("recognizes editable inputs, textareas, and contenteditable elements", () => {
    expect(isEditableElement({ tagName: "TEXTAREA" })).toBe(true);
    expect(isEditableElement({ tagName: "INPUT", type: "text" })).toBe(true);
    expect(isEditableElement({ tagName: "INPUT", type: "search" })).toBe(true);
    expect(isEditableElement({ tagName: "INPUT", type: "url" })).toBe(true);
    expect(isEditableElement({ tagName: "INPUT", type: "email" })).toBe(true);
    expect(isEditableElement({ tagName: "INPUT", type: "tel" })).toBe(true);
    expect(isEditableElement({ tagName: "INPUT", type: "password" })).toBe(true);
    expect(isEditableElement({ tagName: "INPUT", type: "number" })).toBe(true);
    expect(isEditableElement({ tagName: "INPUT", type: "" })).toBe(true);
    expect(isEditableElement({ tagName: "DIV", isContentEditable: true })).toBe(true);
    expect(isEditableElement({
      tagName: "DIV",
      getAttribute: (name: string) => (name === "contenteditable" ? "true" : null),
    })).toBe(true);
  });

  it("rejects non-editable controls, disabled/readOnly inputs, and non-elements", () => {
    expect(isEditableElement(null)).toBe(false);
    expect(isEditableElement(undefined)).toBe(false);
    expect(isEditableElement({ tagName: "DIV" })).toBe(false);
    expect(isEditableElement({ tagName: "BUTTON" })).toBe(false);
    expect(isEditableElement({ tagName: "INPUT", type: "checkbox" })).toBe(false);
    expect(isEditableElement({ tagName: "INPUT", type: "radio" })).toBe(false);
    expect(isEditableElement({ tagName: "INPUT", type: "range" })).toBe(false);
    expect(isEditableElement({ tagName: "INPUT", type: "button" })).toBe(false);
    expect(isEditableElement({ tagName: "INPUT", type: "file" })).toBe(false);
    expect(isEditableElement({ tagName: "INPUT", type: "text", disabled: true })).toBe(false);
    expect(isEditableElement({ tagName: "TEXTAREA", readOnly: true })).toBe(false);
  });
});

describe("computeKeyboardDragOffset", () => {
  it("applies gentle damping and clamps between 0 and 72px", () => {
    expect(computeKeyboardDragOffset(-10)).toBe(0);
    expect(computeKeyboardDragOffset(0)).toBe(0);
    expect(computeKeyboardDragOffset(40)).toBeCloseTo(26, 5);
    expect(computeKeyboardDragOffset(200)).toBe(72);
  });
});

describe("createKeyboardDragTracker — Mode 1: log dragging into composer", () => {
  it("does not engage or dismiss while scrolling downward above the composer", () => {
    const tracker = createKeyboardDragTracker();
    const s0 = tracker.start({
      x: 180, y: 120, time: 0, composerTop: 420, startedInComposer: false, viewportBottom: 500,
    });
    expect(s0.active).toBe(true);
    expect(s0.mode).toBe("log-to-composer");
    expect(s0.engaged).toBe(false);

    const s1 = tracker.move({ x: 182, y: 360, time: 140 });
    expect(s1.engaged).toBe(false);
    expect(s1.armed).toBe(false);
    expect(s1.dragY).toBe(0);

    const end = tracker.end({ x: 182, y: 380, time: 180 });
    expect(end.dismiss).toBe(false);
    expect(end.hadVisualDrag).toBe(false);
  });

  it("engages when crossing composer top, follows finger, and dismisses on release", () => {
    const tracker = createKeyboardDragTracker();
    tracker.start({
      x: 180, y: 200, time: 0, composerTop: 420, startedInComposer: false, viewportBottom: 500,
    });
    const above = tracker.move({ x: 180, y: 380, time: 100 });
    expect(above.engaged).toBe(false);

    const crossed = tracker.move({ x: 180, y: 450, time: 200 });
    expect(crossed.engaged).toBe(true);
    expect(crossed.armed).toBe(true);
    expect(crossed.dragY).toBeCloseTo(30 * 0.65, 5);

    const result = tracker.end({ x: 180, y: 450, time: 220 });
    expect(result.dismiss).toBe(true);
    expect(result.hadVisualDrag).toBe(true);
  });

  it("cancels dismissal when pulled back above threshold before release", () => {
    const tracker = createKeyboardDragTracker();
    tracker.start({
      x: 180, y: 200, time: 0, composerTop: 420, startedInComposer: false, viewportBottom: 500,
    });
    const armed = tracker.move({ x: 180, y: 460, time: 150 });
    expect(armed.armed).toBe(true);

    // Pull back above composer top edge + cancel margin
    const pulledBack = tracker.move({ x: 180, y: 410, time: 260 });
    expect(pulledBack.armed).toBe(false);
    expect(pulledBack.dragY).toBe(0);

    const result = tracker.end({ x: 180, y: 410, time: 280 });
    expect(result.dismiss).toBe(false);
    expect(result.hadVisualDrag).toBe(true);
  });

  it("cancels dismissal when reversing direction upward even while still inside composer", () => {
    const tracker = createKeyboardDragTracker();
    tracker.start({
      x: 180, y: 200, time: 0, composerTop: 420, startedInComposer: false, viewportBottom: 500,
    });
    expect(tracker.move({ x: 180, y: 490, time: 150 }).armed).toBe(true);
    const reversed = tracker.move({ x: 180, y: 465, time: 230 });
    expect(reversed.armed).toBe(false);

    expect(tracker.end({ x: 180, y: 465, time: 250 }).dismiss).toBe(false);
  });

  it("re-arms if user reverses upward then drags downward again", () => {
    const tracker = createKeyboardDragTracker();
    tracker.start({
      x: 180, y: 200, time: 0, composerTop: 420, startedInComposer: false, viewportBottom: 500,
    });
    expect(tracker.move({ x: 180, y: 470, time: 100 }).armed).toBe(true);
    expect(tracker.move({ x: 180, y: 440, time: 180 }).armed).toBe(false);
    expect(tracker.move({ x: 180, y: 465, time: 260 }).armed).toBe(true);
    expect(tracker.end({ x: 180, y: 465, time: 280 }).dismiss).toBe(true);
  });

  it("dismisses on fast downward flick crossing into composer", () => {
    const tracker = createKeyboardDragTracker();
    tracker.start({
      x: 180, y: 360, time: 0, composerTop: 420, startedInComposer: false, viewportBottom: 500,
    });
    const flick = tracker.move({ x: 180, y: 422, time: 40 });
    expect(flick.engaged).toBe(true);
    expect(flick.armed).toBe(true);
    expect(tracker.end({ x: 180, y: 422, time: 45 }).dismiss).toBe(true);
  });

  it("ignores horizontal swipes in the log even if finger crosses composer top", () => {
    const tracker = createKeyboardDragTracker();
    tracker.start({
      x: 40, y: 380, time: 0, composerTop: 420, startedInComposer: false, viewportBottom: 500,
    });
    const horiz = tracker.move({ x: 120, y: 390, time: 40 });
    expect(horiz.active).toBe(false);
    expect(tracker.move({ x: 180, y: 450, time: 80 }).active).toBe(false);
    expect(tracker.end({ x: 180, y: 450, time: 100 }).dismiss).toBe(false);
  });

  it("skips dragY offset under reduced motion while still dismissing", () => {
    const tracker = createKeyboardDragTracker();
    tracker.start({
      x: 180, y: 200, time: 0, composerTop: 420, startedInComposer: false, viewportBottom: 500, reducedMotion: true,
    });
    const crossed = tracker.move({ x: 180, y: 460, time: 150 });
    expect(crossed.engaged).toBe(true);
    expect(crossed.armed).toBe(true);
    expect(crossed.dragY).toBe(0);
    expect(tracker.end({ x: 180, y: 460, time: 170 }).dismiss).toBe(true);
  });
});

describe("createKeyboardDragTracker — Mode 2: direct drag on composer", () => {
  it("engages on downward drag and dismisses when pulled past 36px", () => {
    const tracker = createKeyboardDragTracker();
    tracker.start({
      x: 180, y: 440, time: 0, composerTop: 420, startedInComposer: true, textareaScrollTop: 0, viewportBottom: 500,
    });
    const shortPull = tracker.move({ x: 180, y: 464, time: 150 });
    expect(shortPull.engaged).toBe(true);
    expect(shortPull.armed).toBe(false);
    expect(shortPull.dragY).toBeCloseTo(24 * 0.65, 5);

    const pastThreshold = tracker.move({ x: 180, y: 480, time: 300 });
    expect(pastThreshold.armed).toBe(true);

    expect(tracker.end({ x: 180, y: 480, time: 320 }).dismiss).toBe(true);
  });

  it("does not dismiss when dragged slowly under 36px", () => {
    const tracker = createKeyboardDragTracker();
    tracker.start({
      x: 180, y: 440, time: 0, composerTop: 420, startedInComposer: true, viewportBottom: 500,
    });
    tracker.move({ x: 180, y: 470, time: 250 });
    const res = tracker.end({ x: 180, y: 470, time: 300 });
    expect(res.dismiss).toBe(false);
    expect(res.hadVisualDrag).toBe(true);
  });

  it("cancels if user pulls back below 24px before releasing", () => {
    const tracker = createKeyboardDragTracker();
    tracker.start({
      x: 180, y: 440, time: 0, composerTop: 420, startedInComposer: true, viewportBottom: 500,
    });
    expect(tracker.move({ x: 180, y: 492, time: 180 }).armed).toBe(true);
    expect(tracker.move({ x: 180, y: 458, time: 300 }).armed).toBe(false);
    expect(tracker.end({ x: 180, y: 458, time: 320 }).dismiss).toBe(false);
  });

  it("dismisses on fast downward flick (>= 0.45 px/ms with dy >= 18px)", () => {
    const tracker = createKeyboardDragTracker();
    tracker.start({
      x: 180, y: 440, time: 0, composerTop: 420, startedInComposer: true, viewportBottom: 500,
    });
    const mid = tracker.move({ x: 180, y: 462, time: 32 });
    expect(mid.engaged).toBe(true);
    expect(mid.armed).toBe(true);
    expect(tracker.end({ x: 180, y: 462, time: 36 }).dismiss).toBe(true);
  });

  it("does not count an earlier fast drag as a flick if user pauses before lifting", () => {
    const tracker = createKeyboardDragTracker();
    tracker.start({
      x: 180, y: 440, time: 0, composerTop: 420, startedInComposer: true, viewportBottom: 500,
    });
    tracker.move({ x: 180, y: 462, time: 30 });
    // User holds still for 200ms (pull is 22px < 36px)
    const result = tracker.end({ x: 180, y: 462, time: 230 });
    expect(result.dismiss).toBe(false);
  });

  it("does not hijack a scrolled textarea (scrollTop > 1)", () => {
    const tracker = createKeyboardDragTracker();
    const s0 = tracker.start({
      x: 180, y: 440, time: 0, composerTop: 420, startedInComposer: true, textareaScrollTop: 24, viewportBottom: 500,
    });
    expect(s0.active).toBe(false);
    expect(tracker.move({ x: 180, y: 500, time: 40 }).active).toBe(false);
    expect(tracker.end({ x: 180, y: 500, time: 50 }).dismiss).toBe(false);
  });

  it("ignores horizontal and upward drags on the composer", () => {
    const horiz = createKeyboardDragTracker();
    horiz.start({ x: 180, y: 440, time: 0, composerTop: 420, startedInComposer: true, viewportBottom: 500 });
    expect(horiz.move({ x: 220, y: 452, time: 30 }).active).toBe(false);

    const up = createKeyboardDragTracker();
    up.start({ x: 180, y: 440, time: 0, composerTop: 420, startedInComposer: true, viewportBottom: 500 });
    expect(up.move({ x: 180, y: 420, time: 30 }).active).toBe(false);
  });
});

describe("createKeyboardDragTracker — Mode 3: screens without a bottom composer", () => {
  it("dismisses when dragging down >= 32px on the focused input itself, and cancels on pull-back", () => {
    const dismissTracker = createKeyboardDragTracker();
    dismissTracker.start({
      x: 180, y: 64, time: 0, composerTop: null, startedInFocusedInput: true, viewportBottom: 460,
    });
    expect(dismissTracker.move({ x: 180, y: 88, time: 150 }).armed).toBe(false);
    const armed = dismissTracker.move({ x: 180, y: 100, time: 260 });
    expect(armed.armed).toBe(true);
    expect(armed.dragY).toBe(0);
    expect(dismissTracker.end({ x: 180, y: 100, time: 280 }).dismiss).toBe(true);

    const cancelTracker = createKeyboardDragTracker();
    cancelTracker.start({
      x: 180, y: 64, time: 0, composerTop: null, startedInFocusedInput: true, viewportBottom: 460,
    });
    expect(cancelTracker.move({ x: 180, y: 108, time: 180 }).armed).toBe(true);
    expect(cancelTracker.move({ x: 180, y: 80, time: 280 }).armed).toBe(false);
    expect(cancelTracker.end({ x: 180, y: 80, time: 300 }).dismiss).toBe(false);
  });

  it("dismisses when content drag reaches the bottom dismiss band and cancels when pulled back", () => {
    const tracker = createKeyboardDragTracker();
    // visualViewport.offsetTop = 40, visualViewport.height = 420 => viewportBottom = 460, band >= 404
    tracker.start({
      x: 180, y: 300, time: 0, composerTop: null, scrollerScrollTop: 120, viewportBottom: 460,
    });
    expect(tracker.move({ x: 180, y: 390, time: 100, scrollerScrollTop: 30 }).armed).toBe(false);
    expect(tracker.move({ x: 180, y: 416, time: 160, scrollerScrollTop: 10 }).armed).toBe(true);
    expect(tracker.end({ x: 180, y: 416, time: 180, scrollerScrollTop: 10 }).dismiss).toBe(true);

    // Pull back above bottom band before release cancels
    const cancel = createKeyboardDragTracker();
    cancel.start({
      x: 180, y: 300, time: 0, composerTop: null, scrollerScrollTop: 120, viewportBottom: 460,
    });
    expect(cancel.move({ x: 180, y: 420, time: 120, scrollerScrollTop: 20 }).armed).toBe(true);
    expect(cancel.move({ x: 180, y: 390, time: 200, scrollerScrollTop: 50 }).armed).toBe(false);
    expect(cancel.end({ x: 180, y: 390, time: 220, scrollerScrollTop: 50 }).dismiss).toBe(false);
  });

  it("dismisses when overscrolling downward >= 48px at scrollTop <= 0, but not when list is scrolled", () => {
    const atTop = createKeyboardDragTracker();
    atTop.start({
      x: 180, y: 150, time: 0, composerTop: null, scrollerScrollTop: 0, viewportBottom: 460,
    });
    expect(atTop.move({ x: 180, y: 190, time: 120, scrollerScrollTop: 0 }).armed).toBe(false);
    expect(atTop.move({ x: 180, y: 204, time: 180, scrollerScrollTop: 0 }).armed).toBe(true);
    expect(atTop.end({ x: 180, y: 204, time: 200, scrollerScrollTop: 0 }).dismiss).toBe(true);

    // Pull back cancels overscroll
    const atTopCancel = createKeyboardDragTracker();
    atTopCancel.start({
      x: 180, y: 150, time: 0, composerTop: null, scrollerScrollTop: 0, viewportBottom: 460,
    });
    expect(atTopCancel.move({ x: 180, y: 206, time: 140, scrollerScrollTop: 0 }).armed).toBe(true);
    expect(atTopCancel.move({ x: 180, y: 175, time: 220, scrollerScrollTop: 0 }).armed).toBe(false);
    expect(atTopCancel.end({ x: 180, y: 175, time: 240, scrollerScrollTop: 0 }).dismiss).toBe(false);

    // Scrolled list (> 1) does NOT dismiss via overscroll when above bottom band
    const scrolled = createKeyboardDragTracker();
    scrolled.start({
      x: 180, y: 150, time: 0, composerTop: null, scrollerScrollTop: 80, viewportBottom: 460,
    });
    expect(scrolled.move({ x: 180, y: 240, time: 160, scrollerScrollTop: 10 }).armed).toBe(false);
    expect(scrolled.end({ x: 180, y: 240, time: 180, scrollerScrollTop: 10 }).dismiss).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// DOM binding integration tests (pure Node fake DOM)
// ---------------------------------------------------------------------------

class FakeStyle {
  private values = new Map<string, string>();
  setProperty(name: string, value: string): void {
    this.values.set(name, value);
  }
  getPropertyValue(name: string): string {
    return this.values.get(name) ?? "";
  }
  removeProperty(name: string): void {
    this.values.delete(name);
  }
}

class FakeNode extends EventTarget {
  tagName: string;
  type?: string;
  disabled?: boolean;
  readOnly?: boolean;
  scrollTop = 0;
  scrollHeight = 100;
  clientHeight = 100;
  parentElement: FakeNode | null = null;
  children: FakeNode[] = [];
  dataset: Record<string, string | undefined> = {};
  style = new FakeStyle();
  private attrs = new Map<string, string>();
  private classes = new Set<string>();
  private rectTop = 0;
  blurred = 0;

  constructor(tagName: string, opts?: {
    classes?: string[];
    attrs?: Record<string, string>;
    type?: string;
    rectTop?: number;
    scrollHeight?: number;
    clientHeight?: number;
    scrollTop?: number;
  }) {
    super();
    this.tagName = tagName.toUpperCase();
    this.type = opts?.type;
    if (opts?.type !== undefined) this.attrs.set("type", opts.type);
    this.rectTop = opts?.rectTop ?? 0;
    if (opts?.scrollHeight !== undefined) this.scrollHeight = opts.scrollHeight;
    if (opts?.clientHeight !== undefined) this.clientHeight = opts.clientHeight;
    if (opts?.scrollTop !== undefined) this.scrollTop = opts.scrollTop;
    for (const cls of opts?.classes ?? []) this.classes.add(cls);
    for (const [k, v] of Object.entries(opts?.attrs ?? {})) this.attrs.set(k, v);
  }

  appendChild(child: FakeNode): FakeNode {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
    if (name.startsWith("data-")) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[key] = value;
    }
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
    if (name.startsWith("data-")) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      delete this.dataset[key];
    }
  }

  hasAttribute(name: string): boolean {
    if (this.attrs.has(name)) return true;
    if (name.startsWith("data-")) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      return this.dataset[key] !== undefined;
    }
    return false;
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  contains(other: unknown): boolean {
    let cur = other as FakeNode | null;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  matches(selector: string): boolean {
    return selector.split(",").map((s) => s.trim()).some((part) => this.matchesSingle(part));
  }

  private matchesSingle(sel: string): boolean {
    let remaining = sel;
    // Handle tag prefix (e.g. dialog[data-swipe], input[type='range'], textarea)
    const tagMatch = /^[a-zA-Z]+/.exec(remaining);
    if (tagMatch) {
      if (this.tagName !== tagMatch[0].toUpperCase()) return false;
      remaining = remaining.slice(tagMatch[0].length);
    }
    // Handle classes
    const classMatches = remaining.match(/\.[a-zA-Z0-9_-]+/g) ?? [];
    for (const cls of classMatches) {
      if (!this.classes.has(cls.slice(1))) return false;
      remaining = remaining.replace(cls, "");
    }
    // Handle attributes [attr] or [attr='val'] or [attr="val"]
    const attrRegex = /\[([a-zA-Z0-9_-]+)(?:=['"]?([^'"\]]+)['"]?)?\]/g;
    let match: RegExpExecArray | null;
    while ((match = attrRegex.exec(remaining)) !== null) {
      const attrName = match[1]!;
      const attrVal = match[2];
      if (!this.hasAttribute(attrName)) return false;
      if (attrVal !== undefined) {
        const actual = attrName === "type" && this.type !== undefined ? this.type : this.getAttribute(attrName);
        if (actual !== attrVal) return false;
      }
    }
    return true;
  }

  closest(selector: string): FakeNode | null {
    let cur: FakeNode | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelector(selector: string): FakeNode | null {
    for (const child of this.children) {
      if (child.matches(selector)) return child;
      const found = child.querySelector(selector);
      if (found) return found;
    }
    return null;
  }

  getBoundingClientRect(): { top: number } {
    return { top: this.rectTop };
  }

  blur(): void {
    this.blurred += 1;
  }
}

class FakeDocument extends EventTarget {
  activeElement: FakeNode | null = null;
  body = new FakeNode("body");
  defaultView: {
    innerHeight: number;
    visualViewport?: { offsetTop: number; height: number; scale?: number };
    matchMedia: (query: string) => { matches: boolean };
    getComputedStyle: (el: FakeNode) => { overflowY: string };
  };
  listenerOptions: Array<{ type: string; options?: AddEventListenerOptions | boolean }> = [];

  constructor(opts?: { reducedMotion?: boolean; visualViewport?: { offsetTop: number; height: number; scale?: number } }) {
    super();
    this.defaultView = {
      innerHeight: 600,
      visualViewport: opts?.visualViewport ?? { offsetTop: 0, height: 500, scale: 1 },
      matchMedia: (query: string) => ({
        matches: query.includes("prefers-reduced-motion") && Boolean(opts?.reducedMotion),
      }),
      getComputedStyle: (el: FakeNode) => ({
        overflowY: el.scrollHeight > el.clientHeight ? "auto" : "visible",
      }),
    };
  }

  override addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: AddEventListenerOptions | boolean,
  ): void {
    this.listenerOptions.push({ type, options });
    super.addEventListener(type, listener, options);
  }

  querySelector(selector: string): FakeNode | null {
    return this.body.querySelector(selector);
  }
}

interface TouchPoint {
  identifier: number;
  clientX: number;
  clientY: number;
}

function dispatchTouch(
  doc: FakeDocument,
  type: "touchstart" | "touchmove" | "touchend" | "touchcancel",
  target: FakeNode,
  opts: { touches: TouchPoint[]; changedTouches?: TouchPoint[]; timeStamp: number },
): Event {
  const event = new Event(type, { cancelable: true });
  Object.defineProperties(event, {
    target: { value: target },
    touches: { value: opts.touches },
    changedTouches: { value: opts.changedTouches ?? opts.touches },
    timeStamp: { value: opts.timeStamp },
  });
  doc.dispatchEvent(event);
  return event;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("shouldIgnoreKeyboardDragTarget", () => {
  it("ignores protected controls, active sheet swipes, and swipe-down headers", () => {
    const doc = new FakeDocument();
    const noSwipe = new FakeNode("div", { attrs: { "data-sheet-no-swipe": "" } });
    const child = noSwipe.appendChild(new FakeNode("span"));
    const reviewNoSwipe = new FakeNode("div", { attrs: { "data-review-no-swipe": "" } });
    const canvas = new FakeNode("canvas");
    const slider = new FakeNode("input", { type: "range" });
    const ariaSlider = new FakeNode("div", { attrs: { role: "slider" } });

    expect(shouldIgnoreKeyboardDragTarget(child as unknown as Element, doc as unknown as Document)).toBe(true);
    expect(shouldIgnoreKeyboardDragTarget(reviewNoSwipe as unknown as Element, doc as unknown as Document)).toBe(true);
    expect(shouldIgnoreKeyboardDragTarget(canvas as unknown as Element, doc as unknown as Document)).toBe(true);
    expect(shouldIgnoreKeyboardDragTarget(slider as unknown as Element, doc as unknown as Document)).toBe(true);
    expect(shouldIgnoreKeyboardDragTarget(ariaSlider as unknown as Element, doc as unknown as Document)).toBe(true);

    // Swipe-down sheet header
    const swipeDownDialog = doc.body.appendChild(new FakeNode("dialog", { attrs: { "data-swipe-down": "" } }));
    const header = swipeDownDialog.appendChild(new FakeNode("header", { attrs: { "data-sheet-header": "" } }));
    const headerTitle = header.appendChild(new FakeNode("h2"));
    expect(shouldIgnoreKeyboardDragTarget(headerTitle as unknown as Element, doc as unknown as Document)).toBe(true);

    // Regular sheet header (without data-swipe-down) is allowed
    const normalDialog = doc.body.appendChild(new FakeNode("dialog"));
    const normalHeader = normalDialog.appendChild(new FakeNode("header", { attrs: { "data-sheet-header": "" } }));
    expect(shouldIgnoreKeyboardDragTarget(normalHeader as unknown as Element, doc as unknown as Document)).toBe(false);

    // Active sheet swipe blocks everywhere
    normalDialog.setAttribute("data-swipe", "drag");
    const normalLog = normalDialog.appendChild(new FakeNode("div"));
    expect(shouldIgnoreKeyboardDragTarget(normalLog as unknown as Element, doc as unknown as Document)).toBe(true);
  });
});

describe("bindKeyboardDragDismiss DOM integration", () => {
  it("uses passive capture touch listeners and never calls preventDefault()", () => {
    const doc = new FakeDocument();
    const stop = bindKeyboardDragDismiss(doc as unknown as Document);

    expect(doc.listenerOptions.map((item) => item.type)).toEqual([
      "touchstart",
      "touchmove",
      "touchend",
      "touchcancel",
    ]);
    for (const item of doc.listenerOptions) {
      expect(item.options).toEqual({ capture: true, passive: true });
    }

    const composer = doc.body.appendChild(new FakeNode("form", { classes: ["chat-composer"], rectTop: 420 }));
    const textarea = composer.appendChild(new FakeNode("textarea"));
    const log = doc.body.appendChild(new FakeNode("div"));
    doc.activeElement = textarea;

    const e1 = dispatchTouch(doc, "touchstart", log, { touches: [{ identifier: 1, clientX: 150, clientY: 200 }], timeStamp: 0 });
    const e2 = dispatchTouch(doc, "touchmove", log, { touches: [{ identifier: 1, clientX: 150, clientY: 460 }], timeStamp: 120 });
    const e3 = dispatchTouch(doc, "touchend", log, {
      touches: [],
      changedTouches: [{ identifier: 1, clientX: 150, clientY: 460 }],
      timeStamp: 140,
    });

    expect(e1.defaultPrevented).toBe(false);
    expect(e2.defaultPrevented).toBe(false);
    expect(e3.defaultPrevented).toBe(false);
    expect(textarea.blurred).toBe(1);
    expect(composer.dataset.keyboardDrag).toBeUndefined();
    expect(composer.style.getPropertyValue("--keyboard-drag-y")).toBe("");
    stop();
  });

  it("animates composer transform on drag and springs back smoothly on pull-back cancel", () => {
    vi.useFakeTimers();
    const doc = new FakeDocument();
    const stop = bindKeyboardDragDismiss(doc as unknown as Document);

    const composer = doc.body.appendChild(new FakeNode("form", { classes: ["chat-composer"], rectTop: 420 }));
    const textarea = composer.appendChild(new FakeNode("textarea"));
    const log = doc.body.appendChild(new FakeNode("div"));
    doc.activeElement = textarea;

    dispatchTouch(doc, "touchstart", log, { touches: [{ identifier: 7, clientX: 150, clientY: 200 }], timeStamp: 0 });
    dispatchTouch(doc, "touchmove", log, { touches: [{ identifier: 7, clientX: 150, clientY: 460 }], timeStamp: 100 });
    expect(composer.dataset.keyboardDrag).toBe("active");
    expect(composer.style.getPropertyValue("--keyboard-drag-y")).toBe("26px");

    // Pull back above threshold before lifting
    dispatchTouch(doc, "touchmove", log, { touches: [{ identifier: 7, clientX: 150, clientY: 400 }], timeStamp: 180 });
    dispatchTouch(doc, "touchend", log, {
      touches: [],
      changedTouches: [{ identifier: 7, clientX: 150, clientY: 400 }],
      timeStamp: 200,
    });

    expect(textarea.blurred).toBe(0);
    expect(composer.dataset.keyboardDrag).toBe("return");
    expect(composer.style.getPropertyValue("--keyboard-drag-y")).toBe("0px");

    vi.advanceTimersByTime(220);
    expect(composer.dataset.keyboardDrag).toBeUndefined();
    expect(composer.style.getPropertyValue("--keyboard-drag-y")).toBe("");
    stop();
  });

  it("cancels cleanly on multi-touch and touchcancel without blurring", () => {
    const doc = new FakeDocument();
    const stop = bindKeyboardDragDismiss(doc as unknown as Document);

    const composer = doc.body.appendChild(new FakeNode("div", { classes: ["direct-api-composer"], rectTop: 400 }));
    const textarea = composer.appendChild(new FakeNode("textarea"));
    doc.activeElement = textarea;

    // Multi-touch during drag
    dispatchTouch(doc, "touchstart", composer, { touches: [{ identifier: 1, clientX: 120, clientY: 420 }], timeStamp: 0 });
    dispatchTouch(doc, "touchmove", composer, { touches: [{ identifier: 1, clientX: 120, clientY: 470 }], timeStamp: 80 });
    expect(composer.dataset.keyboardDrag).toBe("active");

    dispatchTouch(doc, "touchmove", composer, {
      touches: [
        { identifier: 1, clientX: 120, clientY: 475 },
        { identifier: 2, clientX: 220, clientY: 450 },
      ],
      timeStamp: 100,
    });
    expect(textarea.blurred).toBe(0);
    expect(composer.dataset.keyboardDrag).toBe("return");

    // touchcancel during drag
    dispatchTouch(doc, "touchstart", composer, { touches: [{ identifier: 3, clientX: 120, clientY: 420 }], timeStamp: 500 });
    dispatchTouch(doc, "touchmove", composer, { touches: [{ identifier: 3, clientX: 120, clientY: 470 }], timeStamp: 580 });
    dispatchTouch(doc, "touchcancel", composer, { touches: [], changedTouches: [{ identifier: 3, clientX: 120, clientY: 470 }], timeStamp: 600 });
    expect(textarea.blurred).toBe(0);
    stop();
  });

  it("cancels when a sheet swipe becomes active mid-drag", () => {
    const doc = new FakeDocument();
    const stop = bindKeyboardDragDismiss(doc as unknown as Document);

    const dialog = doc.body.appendChild(new FakeNode("dialog"));
    const composer = dialog.appendChild(new FakeNode("form", { classes: ["chat-composer"], rectTop: 400 }));
    const textarea = composer.appendChild(new FakeNode("textarea"));
    doc.activeElement = textarea;

    dispatchTouch(doc, "touchstart", composer, { touches: [{ identifier: 1, clientX: 120, clientY: 420 }], timeStamp: 0 });
    dispatchTouch(doc, "touchmove", composer, { touches: [{ identifier: 1, clientX: 120, clientY: 465 }], timeStamp: 80 });
    expect(composer.dataset.keyboardDrag).toBe("active");

    dialog.setAttribute("data-swipe", "drag");
    dispatchTouch(doc, "touchend", composer, {
      touches: [],
      changedTouches: [{ identifier: 1, clientX: 120, clientY: 465 }],
      timeStamp: 100,
    });
    expect(textarea.blurred).toBe(0);
    stop();
  });

  it("uses visualViewport.offsetTop + height for non-composer bottom dismiss band", () => {
    const doc = new FakeDocument({ visualViewport: { offsetTop: 50, height: 400, scale: 1 } });
    const stop = bindKeyboardDragDismiss(doc as unknown as Document);

    const searchInput = doc.body.appendChild(new FakeNode("input", { type: "search" }));
    const scroller = doc.body.appendChild(new FakeNode("div", { scrollHeight: 900, clientHeight: 400, scrollTop: 150 }));
    const row = scroller.appendChild(new FakeNode("div"));
    doc.activeElement = searchInput;

    // viewportBottom = 450 => dismiss band starts at 394
    dispatchTouch(doc, "touchstart", row, { touches: [{ identifier: 1, clientX: 160, clientY: 320 }], timeStamp: 0 });
    dispatchTouch(doc, "touchmove", row, { touches: [{ identifier: 1, clientX: 160, clientY: 410 }], timeStamp: 100 });
    dispatchTouch(doc, "touchend", row, {
      touches: [],
      changedTouches: [{ identifier: 1, clientX: 160, clientY: 410 }],
      timeStamp: 120,
    });
    expect(searchInput.blurred).toBe(1);
    stop();
  });

  it("honors prefers-reduced-motion by skipping composer transform while still blurring", () => {
    const doc = new FakeDocument({ reducedMotion: true });
    const stop = bindKeyboardDragDismiss(doc as unknown as Document);

    const composer = doc.body.appendChild(new FakeNode("div", { attrs: { "data-keyboard-composer": "" }, rectTop: 420 }));
    const textarea = composer.appendChild(new FakeNode("textarea"));
    doc.activeElement = textarea;

    expect(KEYBOARD_COMPOSER_SELECTOR).toContain("[data-keyboard-composer]");

    dispatchTouch(doc, "touchstart", composer, { touches: [{ identifier: 1, clientX: 120, clientY: 430 }], timeStamp: 0 });
    dispatchTouch(doc, "touchmove", composer, { touches: [{ identifier: 1, clientX: 120, clientY: 480 }], timeStamp: 120 });
    expect(composer.dataset.keyboardDrag).toBeUndefined();
    expect(composer.style.getPropertyValue("--keyboard-drag-y")).toBe("");

    dispatchTouch(doc, "touchend", composer, {
      touches: [],
      changedTouches: [{ identifier: 1, clientX: 120, clientY: 480 }],
      timeStamp: 140,
    });
    expect(textarea.blurred).toBe(1);
    stop();
  });

  it("cleans up listeners on dispose", () => {
    const doc = new FakeDocument();
    const stop = bindKeyboardDragDismiss(doc as unknown as Document);

    const composer = doc.body.appendChild(new FakeNode("form", { classes: ["chat-composer"], rectTop: 420 }));
    const textarea = composer.appendChild(new FakeNode("textarea"));
    doc.activeElement = textarea;

    stop();

    dispatchTouch(doc, "touchstart", composer, { touches: [{ identifier: 1, clientX: 120, clientY: 430 }], timeStamp: 0 });
    dispatchTouch(doc, "touchmove", composer, { touches: [{ identifier: 1, clientX: 120, clientY: 490 }], timeStamp: 100 });
    dispatchTouch(doc, "touchend", composer, {
      touches: [],
      changedTouches: [{ identifier: 1, clientX: 120, clientY: 490 }],
      timeStamp: 120,
    });
    expect(textarea.blurred).toBe(0);
  });

  it("does not hijack a scrolled textarea inside the composer in DOM", () => {
    const doc = new FakeDocument();
    const stop = bindKeyboardDragDismiss(doc as unknown as Document);

    const composer = doc.body.appendChild(new FakeNode("form", { classes: ["chat-composer"], rectTop: 420 }));
    const textarea = composer.appendChild(new FakeNode("textarea", { scrollHeight: 240, clientHeight: 80, scrollTop: 32 }));
    doc.activeElement = textarea;

    dispatchTouch(doc, "touchstart", textarea, { touches: [{ identifier: 1, clientX: 120, clientY: 440 }], timeStamp: 0 });
    dispatchTouch(doc, "touchmove", textarea, { touches: [{ identifier: 1, clientX: 120, clientY: 500 }], timeStamp: 100 });
    dispatchTouch(doc, "touchend", textarea, {
      touches: [],
      changedTouches: [{ identifier: 1, clientX: 120, clientY: 500 }],
      timeStamp: 120,
    });
    expect(textarea.blurred).toBe(0);
    expect(composer.dataset.keyboardDrag).toBeUndefined();
    stop();
  });

  it("ignores drags while pinch-zoomed or when focus is on a non-editable element", () => {
    const zoomedDoc = new FakeDocument({ visualViewport: { offsetTop: 0, height: 500, scale: 1.5 } });
    const stopZoomed = bindKeyboardDragDismiss(zoomedDoc as unknown as Document);
    const composer = zoomedDoc.body.appendChild(new FakeNode("form", { classes: ["chat-composer"], rectTop: 420 }));
    const textarea = composer.appendChild(new FakeNode("textarea"));
    zoomedDoc.activeElement = textarea;

    dispatchTouch(zoomedDoc, "touchstart", composer, { touches: [{ identifier: 1, clientX: 120, clientY: 430 }], timeStamp: 0 });
    dispatchTouch(zoomedDoc, "touchmove", composer, { touches: [{ identifier: 1, clientX: 120, clientY: 490 }], timeStamp: 100 });
    dispatchTouch(zoomedDoc, "touchend", composer, {
      touches: [],
      changedTouches: [{ identifier: 1, clientX: 120, clientY: 490 }],
      timeStamp: 120,
    });
    expect(textarea.blurred).toBe(0);
    stopZoomed();

    const doc = new FakeDocument();
    const stop = bindKeyboardDragDismiss(doc as unknown as Document);
    const button = doc.body.appendChild(new FakeNode("button"));
    doc.activeElement = button;

    dispatchTouch(doc, "touchstart", button, { touches: [{ identifier: 1, clientX: 120, clientY: 200 }], timeStamp: 0 });
    dispatchTouch(doc, "touchmove", button, { touches: [{ identifier: 1, clientX: 120, clientY: 320 }], timeStamp: 100 });
    dispatchTouch(doc, "touchend", button, {
      touches: [],
      changedTouches: [{ identifier: 1, clientX: 120, clientY: 320 }],
      timeStamp: 120,
    });
    expect(button.blurred).toBe(0);
    stop();
  });
});
