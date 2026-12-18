import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bindKeyboardViewport,
  createKeyboardViewport,
  resolveSplitLayout,
} from "../src/components/keyboardViewport";

class FakeEventTarget {
  private readonly listeners = new Map<string, Set<EventListener>>();

  addEventListener(type: string, listener: EventListener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: EventListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  emit(type: string, event: Record<string, unknown> = {}): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener(event as unknown as Event);
    }
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

class FakeStyle {
  private readonly props = new Map<string, string>();

  setProperty(name: string, value: string): void {
    if (value === "") this.props.delete(name);
    else this.props.set(name, value);
  }

  removeProperty(name: string): string {
    const prev = this.props.get(name) ?? "";
    this.props.delete(name);
    return prev;
  }

  getPropertyValue(name: string): string {
    return this.props.get(name) ?? "";
  }
}

class FakeElement {
  readonly style = new FakeStyle();
  private readonly attrs = new Map<string, string>();
  readonly scrollIntoView = vi.fn();

  constructor(
    private readonly matchedSelectors: ReadonlySet<string> = new Set(),
    private readonly ancestorSelectors: ReadonlySet<string> = new Set(),
  ) {}

  toggleAttribute(name: string, force?: boolean): boolean {
    const next = force === undefined ? !this.attrs.has(name) : force;
    if (next) this.attrs.set(name, "");
    else this.attrs.delete(name);
    return next;
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  matches(selector: string): boolean {
    return selector.split(",").map(part => part.trim()).some(part => this.matchedSelectors.has(part));
  }

  closest(selector: string): FakeElement | null {
    return selector.split(",").map(part => part.trim()).some(part => this.ancestorSelectors.has(part))
      ? this
      : null;
  }
}

function createEditableElement(options: {
  extraMatches?: string[];
  ancestors?: string[];
} = {}): FakeElement {
  return new FakeElement(
    new Set([
      "textarea",
      "textarea, input:not([type=radio], [type=checkbox], [type=button]), [contenteditable=true]",
      ...(options.extraMatches ?? []),
    ]),
    new Set(options.ancestors ?? []),
  );
}

interface MockEnvOptions {
  innerWidth?: number;
  innerHeight?: number;
  viewportHeight?: number;
  offsetTop?: number;
  scale?: number;
  coarsePointer?: boolean;
}

function createMockEnv(opts: MockEnvOptions = {}) {
  const root = new FakeElement();
  const viewportTarget = new FakeEventTarget();
  const winTarget = new FakeEventTarget();
  const docTarget = new FakeEventTarget();

  let rafId = 0;
  const rafQueue = new Map<number, FrameRequestCallback>();

  const viewport = {
    height: opts.viewportHeight ?? opts.innerHeight ?? 844,
    offsetTop: opts.offsetTop ?? 0,
    scale: opts.scale ?? 1,
    addEventListener: viewportTarget.addEventListener.bind(viewportTarget),
    removeEventListener: viewportTarget.removeEventListener.bind(viewportTarget),
  };

  const win = {
    innerWidth: opts.innerWidth ?? 390,
    innerHeight: opts.innerHeight ?? 844,
    visualViewport: viewport,
    matchMedia: (query: string) => ({
      matches: query === "(pointer: coarse)" ? (opts.coarsePointer ?? true) : false,
    }),
    addEventListener: winTarget.addEventListener.bind(winTarget),
    removeEventListener: winTarget.removeEventListener.bind(winTarget),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      const id = ++rafId;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      rafQueue.delete(id);
    },
  };

  const doc: {
    documentElement: FakeElement;
    activeElement: FakeElement | null;
    addEventListener: typeof docTarget.addEventListener;
    removeEventListener: typeof docTarget.removeEventListener;
  } = {
    documentElement: root,
    activeElement: null,
    addEventListener: docTarget.addEventListener.bind(docTarget),
    removeEventListener: docTarget.removeEventListener.bind(docTarget),
  };

  const flushRaf = () => {
    const entries = [...rafQueue.entries()];
    rafQueue.clear();
    for (const [, cb] of entries) cb(0);
  };

  return {
    root,
    viewport,
    win,
    doc,
    emitViewport: viewportTarget.emit.bind(viewportTarget),
    emitWindow: winTarget.emit.bind(winTarget),
    emitDocument: docTarget.emit.bind(docTarget),
    viewportListeners: viewportTarget,
    winListeners: winTarget,
    docListeners: docTarget,
    flushRaf,
    pendingRafCount: () => rafQueue.size,
  };
}

describe("bindKeyboardViewport", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("キーボード表示時に offsetTop を含めて全 CSS 変数と属性を設定する", () => {
    const env = createMockEnv({ innerHeight: 844, viewportHeight: 844, offsetTop: 0 });
    const dispose = bindKeyboardViewport({
      win: env.win as unknown as Window,
      doc: env.doc as unknown as Document,
    });

    env.doc.activeElement = createEditableElement({ ancestors: [".chat-composer"] });
    env.viewport.height = 500;
    env.viewport.offsetTop = 120;
    env.emitViewport("resize");

    expect(env.root.hasAttribute("data-tailii-keyboard")).toBe(true);
    expect(env.root.style.getPropertyValue("--tailii-app-top")).toBe("120px");
    expect(env.root.style.getPropertyValue("--tailii-app-height")).toBe("500px");
    expect(env.root.style.getPropertyValue("--tailii-keyboard-inset")).toBe("224px");
    expect(env.root.style.getPropertyValue("--tailii-search-top")).toBe("120px");

    dispose();
  });

  it("visualViewport の scroll イベントで --tailii-app-top / --tailii-keyboard-inset / --tailii-search-top を更新する", () => {
    const env = createMockEnv({ innerHeight: 844, viewportHeight: 844, offsetTop: 0 });
    const dispose = bindKeyboardViewport({
      win: env.win as unknown as Window,
      doc: env.doc as unknown as Document,
    });

    env.doc.activeElement = createEditableElement({ ancestors: [".chat-composer"] });
    env.viewport.height = 500;
    env.viewport.offsetTop = 0;
    env.emitViewport("resize");

    expect(env.root.style.getPropertyValue("--tailii-app-top")).toBe("0px");
    expect(env.root.style.getPropertyValue("--tailii-keyboard-inset")).toBe("344px");
    expect(env.root.style.getPropertyValue("--tailii-search-top")).toBe("0px");

    env.viewport.offsetTop = 180;
    env.emitViewport("scroll");

    expect(env.root.style.getPropertyValue("--tailii-app-top")).toBe("180px");
    expect(env.root.style.getPropertyValue("--tailii-app-height")).toBe("500px");
    expect(env.root.style.getPropertyValue("--tailii-keyboard-inset")).toBe("164px");
    expect(env.root.style.getPropertyValue("--tailii-search-top")).toBe("180px");

    // ラバーバンドによる負の offsetTop は 0 に丸める
    env.viewport.offsetTop = -14;
    env.emitViewport("scroll");
    expect(env.root.style.getPropertyValue("--tailii-app-top")).toBe("0px");
    expect(env.root.style.getPropertyValue("--tailii-keyboard-inset")).toBe("344px");
    expect(env.root.style.getPropertyValue("--tailii-search-top")).toBe("0px");

    dispose();
  });

  it("スタンドアロン PWA で innerHeight と visualViewport.height が一緒に縮んでも offsetTop > 0 なら高と上端を適用する", () => {
    const env = createMockEnv({ innerHeight: 844, viewportHeight: 844, offsetTop: 0, coarsePointer: true });
    const dispose = bindKeyboardViewport({
      win: env.win as unknown as Window,
      doc: env.doc as unknown as Document,
    });

    env.doc.activeElement = createEditableElement({ ancestors: [".chat-composer"] });
    env.emitDocument("focusin");

    // innerHeight と viewport.height が同時に 500 へ縮み、offsetTop が 96 になるケース
    env.win.innerHeight = 500;
    env.viewport.height = 500;
    env.viewport.offsetTop = 96;
    env.emitViewport("resize");

    expect(env.root.hasAttribute("data-tailii-keyboard")).toBe(true);
    expect(env.root.style.getPropertyValue("--tailii-app-top")).toBe("96px");
    expect(env.root.style.getPropertyValue("--tailii-app-height")).toBe("500px");
    expect(env.root.style.getPropertyValue("--tailii-keyboard-inset")).toBe("0px");
    expect(env.root.style.getPropertyValue("--tailii-search-top")).toBe("96px");

    // offsetTop が 0 に戻ったときは --tailii-app-top / --tailii-app-height をクリアしてネイティブ 100dvh に戻す
    env.viewport.offsetTop = 0;
    env.emitViewport("scroll");
    expect(env.root.style.getPropertyValue("--tailii-app-top")).toBe("");
    expect(env.root.style.getPropertyValue("--tailii-app-height")).toBe("");
    expect(env.root.style.getPropertyValue("--tailii-keyboard-inset")).toBe("");
    expect(env.root.style.getPropertyValue("--tailii-search-top")).toBe("0px");

    dispose();
  });

  it("chat-composer / direct-api-composer / session-search の入力では scrollIntoView を呼ばず、通常入力では呼ぶ", () => {
    const env = createMockEnv({ innerHeight: 844, viewportHeight: 844 });
    const dispose = bindKeyboardViewport({
      win: env.win as unknown as Window,
      doc: env.doc as unknown as Document,
    });

    const chatTextarea = createEditableElement({
      extraMatches: [".chat-composer *"],
      ancestors: [".chat-composer"],
    });
    env.doc.activeElement = chatTextarea;
    env.viewport.height = 520;
    env.emitViewport("resize");
    expect(chatTextarea.scrollIntoView).not.toHaveBeenCalled();

    const directApiTextarea = createEditableElement({
      extraMatches: [".direct-api-composer *"],
      ancestors: [".direct-api-composer"],
    });
    env.doc.activeElement = directApiTextarea;
    env.viewport.height = 500;
    env.emitViewport("resize");
    expect(directApiTextarea.scrollIntoView).not.toHaveBeenCalled();

    const searchInput = createEditableElement({
      extraMatches: [".session-search input"],
    });
    env.doc.activeElement = searchInput;
    env.viewport.height = 480;
    env.emitViewport("resize");
    expect(searchInput.scrollIntoView).not.toHaveBeenCalled();

    const plainInput = createEditableElement();
    env.doc.activeElement = plainInput;
    env.viewport.height = 460;
    env.emitViewport("resize");
    expect(plainInput.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(plainInput.scrollIntoView).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });

    dispose();
  });

  it("キーボードを閉じたとき・cleanup 時に全 CSS 変数と属性をクリアする", () => {
    const changes: boolean[] = [];
    const env = createMockEnv({ innerHeight: 844, viewportHeight: 844 });
    const dispose = bindKeyboardViewport({
      win: env.win as unknown as Window,
      doc: env.doc as unknown as Document,
      onKeyboardChange: (open) => changes.push(open),
    });

    env.doc.activeElement = createEditableElement({ ancestors: [".chat-composer"] });
    env.viewport.height = 500;
    env.viewport.offsetTop = 80;
    env.emitViewport("resize");
    expect(env.root.hasAttribute("data-tailii-keyboard")).toBe(true);
    expect(changes).toEqual([true]);

    // キーボードが閉じる
    env.doc.activeElement = null;
    env.viewport.height = 844;
    env.viewport.offsetTop = 0;
    env.emitViewport("resize");

    expect(env.root.hasAttribute("data-tailii-keyboard")).toBe(false);
    expect(env.root.style.getPropertyValue("--tailii-app-top")).toBe("");
    expect(env.root.style.getPropertyValue("--tailii-app-height")).toBe("");
    expect(env.root.style.getPropertyValue("--tailii-keyboard-inset")).toBe("");
    expect(env.root.style.getPropertyValue("--tailii-search-top")).toBe("");
    expect(changes).toEqual([true, false]);

    // 再度開いた状態で cleanup を呼ぶと、すべて解除される
    env.doc.activeElement = createEditableElement({ ancestors: [".chat-composer"] });
    env.viewport.height = 500;
    env.viewport.offsetTop = 64;
    env.emitViewport("resize");
    expect(env.root.hasAttribute("data-tailii-keyboard")).toBe(true);

    dispose();
    expect(env.root.hasAttribute("data-tailii-keyboard")).toBe(false);
    expect(env.root.style.getPropertyValue("--tailii-app-top")).toBe("");
    expect(env.root.style.getPropertyValue("--tailii-app-height")).toBe("");
    expect(env.root.style.getPropertyValue("--tailii-keyboard-inset")).toBe("");
    expect(env.root.style.getPropertyValue("--tailii-search-top")).toBe("");
    expect(env.viewportListeners.listenerCount("resize")).toBe(0);
    expect(env.viewportListeners.listenerCount("scroll")).toBe(0);
    expect(env.winListeners.listenerCount("resize")).toBe(0);
    expect(env.winListeners.listenerCount("pageshow")).toBe(0);
    expect(env.docListeners.listenerCount("focusin")).toBe(0);
    expect(env.docListeners.listenerCount("focusout")).toBe(0);
  });

  it("resize 後に WebKit がイベントなしで offsetTop を遅延更新するケースを rAF / 80ms / 200ms プローブで拾う", () => {
    const env = createMockEnv({ innerHeight: 844, viewportHeight: 844, offsetTop: 0 });
    const dispose = bindKeyboardViewport({
      win: env.win as unknown as Window,
      doc: env.doc as unknown as Document,
    });

    env.doc.activeElement = createEditableElement({ ancestors: [".chat-composer"] });
    env.viewport.height = 500;
    env.viewport.offsetTop = 0;
    env.emitViewport("resize");

    expect(env.root.style.getPropertyValue("--tailii-app-top")).toBe("0px");
    expect(env.pendingRafCount()).toBe(1);
    expect(vi.getTimerCount()).toBe(2);

    // 最初の rAF 時点ではまだ 0 のまま
    env.flushRaf();
    expect(env.root.style.getPropertyValue("--tailii-app-top")).toBe("0px");

    // 80ms の1回目プローブで offsetTop=140 を拾ったら、残りの 200ms プローブも即キャンセルされる
    env.viewport.offsetTop = 140;
    vi.advanceTimersByTime(80);

    expect(env.root.style.getPropertyValue("--tailii-app-top")).toBe("140px");
    expect(env.root.style.getPropertyValue("--tailii-app-height")).toBe("500px");
    expect(env.root.style.getPropertyValue("--tailii-keyboard-inset")).toBe("204px");
    expect(env.root.style.getPropertyValue("--tailii-search-top")).toBe("140px");
    expect(vi.getTimerCount()).toBe(0);

    dispose();
  });

  it("180ms 付近で遅れて反映される offsetTop を 200ms の2回目プローブで拾う", () => {
    const env = createMockEnv({ innerHeight: 844, viewportHeight: 844, offsetTop: 0 });
    const dispose = bindKeyboardViewport({
      win: env.win as unknown as Window,
      doc: env.doc as unknown as Document,
    });

    env.doc.activeElement = createEditableElement({ ancestors: [".chat-composer"] });
    env.viewport.height = 500;
    env.viewport.offsetTop = 0;
    env.emitViewport("resize");

    // rAF と 80ms 時点ではまだ offsetTop=0 のまま
    env.flushRaf();
    vi.advanceTimersByTime(80);
    expect(env.root.style.getPropertyValue("--tailii-app-top")).toBe("0px");
    expect(vi.getTimerCount()).toBe(1);

    // 180ms 後に WebKit がイベントなしで offsetTop を 156 に更新
    vi.advanceTimersByTime(100);
    env.viewport.offsetTop = 156;
    expect(env.root.style.getPropertyValue("--tailii-app-top")).toBe("0px");

    // 200ms（残り 20ms）のフォローアッププローブで反映される
    vi.advanceTimersByTime(20);
    expect(env.root.style.getPropertyValue("--tailii-app-top")).toBe("156px");
    expect(env.root.style.getPropertyValue("--tailii-app-height")).toBe("500px");
    expect(env.root.style.getPropertyValue("--tailii-keyboard-inset")).toBe("188px");
    expect(env.root.style.getPropertyValue("--tailii-search-top")).toBe("156px");
    expect(vi.getTimerCount()).toBe(0);

    dispose();
  });

  it("editing 中に offsetTop > 2 なら visible === height かつ非 coarse でもキーボードモードを有効化し --tailii-app-top を設定する", () => {
    const changes: boolean[] = [];
    const env = createMockEnv({ innerHeight: 844, viewportHeight: 844, offsetTop: 0, coarsePointer: false });
    const dispose = bindKeyboardViewport({
      win: env.win as unknown as Window,
      doc: env.doc as unknown as Document,
      onKeyboardChange: (open) => changes.push(open),
    });

    env.doc.activeElement = createEditableElement({ ancestors: [".chat-composer"] });
    env.viewport.offsetTop = 110;
    env.emitDocument("focusin");

    expect(env.root.hasAttribute("data-tailii-keyboard")).toBe(true);
    expect(env.root.style.getPropertyValue("--tailii-app-top")).toBe("110px");
    expect(env.root.style.getPropertyValue("--tailii-app-height")).toBe("844px");
    expect(env.root.style.getPropertyValue("--tailii-search-top")).toBe("110px");
    expect(changes).toEqual([true]);

    // offsetTop が 0 に戻り高さ条件も満たさない場合は自然にキーボードモードを解除する
    env.viewport.offsetTop = 0;
    env.emitViewport("scroll");

    expect(env.root.hasAttribute("data-tailii-keyboard")).toBe(false);
    expect(env.root.style.getPropertyValue("--tailii-app-top")).toBe("");
    expect(env.root.style.getPropertyValue("--tailii-app-height")).toBe("");
    expect(env.root.style.getPropertyValue("--tailii-search-top")).toBe("");
    expect(changes).toEqual([true, false]);

    dispose();
  });

  it("resize より先に visualViewport scroll で offsetTop > 2 が届いた場合も即座にキーボードモードを有効化する", () => {
    const env = createMockEnv({ innerHeight: 844, viewportHeight: 844, offsetTop: 0, coarsePointer: false });
    const dispose = bindKeyboardViewport({
      win: env.win as unknown as Window,
      doc: env.doc as unknown as Document,
    });

    env.doc.activeElement = createEditableElement({ ancestors: [".chat-composer"] });
    env.emitDocument("focusin");
    expect(env.root.hasAttribute("data-tailii-keyboard")).toBe(false);

    // resize より先に scroll で offsetTop > 2 が来るケース
    env.viewport.offsetTop = 92;
    env.emitViewport("scroll");

    expect(env.root.hasAttribute("data-tailii-keyboard")).toBe(true);
    expect(env.root.style.getPropertyValue("--tailii-app-top")).toBe("92px");
    expect(env.root.style.getPropertyValue("--tailii-app-height")).toBe("844px");
    expect(env.root.style.getPropertyValue("--tailii-search-top")).toBe("92px");

    dispose();
  });

  it("cleanup 後は予約済みの遅延プローブが DOM を書き換えない", () => {
    const env = createMockEnv({ innerHeight: 844, viewportHeight: 844, offsetTop: 0 });
    const dispose = bindKeyboardViewport({
      win: env.win as unknown as Window,
      doc: env.doc as unknown as Document,
    });

    env.doc.activeElement = createEditableElement({ ancestors: [".chat-composer"] });
    env.viewport.height = 500;
    env.viewport.offsetTop = 0;
    env.emitViewport("resize");
    expect(env.pendingRafCount()).toBe(1);

    dispose();
    expect(env.pendingRafCount()).toBe(0);

    env.viewport.offsetTop = 160;
    vi.advanceTimersByTime(200);
    expect(env.root.style.getPropertyValue("--tailii-app-top")).toBe("");
    expect(env.root.hasAttribute("data-tailii-keyboard")).toBe(false);
  });

  it("pageshow と sync() で最新のビューポート状態を反映する", () => {
    const env = createMockEnv({ innerHeight: 844, viewportHeight: 844, offsetTop: 0 });
    const controller = createKeyboardViewport({
      win: env.win as unknown as Window,
      doc: env.doc as unknown as Document,
    });

    env.doc.activeElement = createEditableElement({ ancestors: [".chat-composer"] });
    env.viewport.height = 500;
    env.viewport.offsetTop = 90;
    controller.sync();
    expect(controller.isOpen()).toBe(true);
    expect(env.root.style.getPropertyValue("--tailii-app-top")).toBe("90px");

    // タブ復帰（pageshow）時にキーボードが閉じていればクリアされる
    env.doc.activeElement = null;
    env.viewport.height = 844;
    env.viewport.offsetTop = 0;
    env.emitWindow("pageshow");
    expect(controller.isOpen()).toBe(false);
    expect(env.root.style.getPropertyValue("--tailii-app-top")).toBe("");

    // 開いたまま dispose した場合も isOpen() が false を返す
    env.doc.activeElement = createEditableElement({ ancestors: [".chat-composer"] });
    env.viewport.height = 500;
    env.viewport.offsetTop = 90;
    controller.sync();
    expect(controller.isOpen()).toBe(true);

    controller.dispose();
    expect(controller.isOpen()).toBe(false);
  });

  it("focusout 後の 480ms settle タイマーで閉じたときも onKeyboardChange(false) と全変数クリアが走る", async () => {
    const changes: boolean[] = [];
    const env = createMockEnv({ innerHeight: 844, viewportHeight: 844, offsetTop: 0 });
    const dispose = bindKeyboardViewport({
      win: env.win as unknown as Window,
      doc: env.doc as unknown as Document,
      onKeyboardChange: (open) => changes.push(open),
    });

    env.doc.activeElement = createEditableElement({ ancestors: [".chat-composer"] });
    env.viewport.height = 500;
    env.viewport.offsetTop = 80;
    env.emitViewport("resize");
    expect(changes).toEqual([true]);

    // フォーカスだけ外れ、viewport.height の戻りが遅れたケース
    env.doc.activeElement = null;
    env.emitDocument("focusout");
    await Promise.resolve();
    expect(env.root.hasAttribute("data-tailii-keyboard")).toBe(true);

    vi.advanceTimersByTime(480);
    expect(env.root.hasAttribute("data-tailii-keyboard")).toBe(false);
    expect(env.root.style.getPropertyValue("--tailii-app-top")).toBe("");
    expect(env.root.style.getPropertyValue("--tailii-app-height")).toBe("");
    expect(env.root.style.getPropertyValue("--tailii-keyboard-inset")).toBe("");
    expect(env.root.style.getPropertyValue("--tailii-search-top")).toBe("");
    expect(changes).toEqual([true, false]);

    dispose();
  });
});

describe("resolveSplitLayout", () => {
  it("幅 720px 以上でキーボード表示中なら、高さ低下による split 解除を保留する", () => {
    expect(resolveSplitLayout({
      matches: false,
      currentSplit: true,
      keyboardOpen: true,
      viewportWidth: 820,
    })).toBe(true);
  });

  it("幅が 720px 未満になった場合やキーボードが閉じた場合は matches に従う", () => {
    expect(resolveSplitLayout({
      matches: false,
      currentSplit: true,
      keyboardOpen: true,
      viewportWidth: 680,
    })).toBe(false);

    expect(resolveSplitLayout({
      matches: false,
      currentSplit: true,
      keyboardOpen: false,
      viewportWidth: 820,
    })).toBe(false);

    expect(resolveSplitLayout({
      matches: true,
      currentSplit: false,
      keyboardOpen: true,
      viewportWidth: 820,
    })).toBe(true);
  });
});
