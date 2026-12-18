import { afterEach, describe, expect, it, vi } from "vitest";
import { bindBrowserEdgeGuard, bindSheetEdgeSwipe } from "../src/components/sheetEdgeSwipe";

function setup(supported = true, canBlockStart?: (target: Element) => boolean) {
  const document = new EventTarget();
  const dialog = { ownerDocument: document } as unknown as HTMLDialogElement;
  const canSwipe = vi.fn(() => true);
  class Surface {
    constructor(private readonly owner: HTMLDialogElement | null) {}
    closest() { return this.owner; }
  }
  vi.stubGlobal("Element", Surface);
  vi.stubGlobal("CSS", { supports: () => supported });
  const target = new Surface(dialog);
  const dispose = bindSheetEdgeSwipe(dialog, canBlockStart ? { canSwipe, canBlockStart } : canSwipe);
  const point = (clientX: number, clientY: number, identifier = 1) => ({ clientX, clientY, identifier });
  function dispatch(type: string, touches = [point(4, 50)], hit = target, cancelable = true) {
    const event = Object.assign(new Event(type, { cancelable }), { touches });
    Object.defineProperty(event, "target", { value: hit });
    document.dispatchEvent(event);
    return event.defaultPrevented;
  }
  return { canSwipe, dispatch, dispose, point, elsewhere: new Surface(null), target };
}

describe("画面左端のシートスワイプ", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("有効なシートでは左端から右へ動いた最初の移動を扱い、タップは取り消さない", () => {
    const { dispatch, point, dispose } = setup();
    expect(dispatch("touchstart")).toBe(false);
    expect(dispatch("touchmove", [point(5, 50)])).toBe(true);
    expect(dispatch("touchend", [])).toBe(false);
    expect(dispatch("touchmove", [point(22, 50)])).toBe(false);
    dispose();
  });

  it("最左端の非コントロール面では touchstart 段階で WKWebView の履歴ジェスチャーを抑止し、内側では縦スクロールを妨げない", () => {
    const { dispatch, point, dispose } = setup(true, () => true);
    expect(dispatch("touchstart", [point(4, 50)])).toBe(true);
    expect(dispatch("touchmove", [point(4, 62)])).toBe(false);
    dispatch("touchend", []);
    // ベゼル跨ぎのわずかな負座標も最左端として抑止する
    expect(dispatch("touchstart", [point(-2, 50)])).toBe(true);
    dispatch("touchend", []);
    // 8px〜35px の帯では touchstart を抑止せず、右移動で抑止し縦移動は通す
    expect(dispatch("touchstart", [point(12, 50)])).toBe(false);
    expect(dispatch("touchmove", [point(12, 65)])).toBe(false);
    dispatch("touchend", []);
    expect(dispatch("touchstart", [point(22, 50)])).toBe(false);
    expect(dispatch("touchmove", [point(28, 52)])).toBe(true);
    dispose();
  });

  it("縦スクロール、逆向き、左端以外、シートの外と操作面を通す", () => {
    const { canSwipe, dispatch, point, elsewhere, dispose } = setup();
    dispatch("touchstart");
    expect(dispatch("touchmove", [point(5, 64)])).toBe(false);
    expect(dispatch("touchmove", [point(1, 50)])).toBe(false);
    expect(dispatch("touchmove", [point(14, 60)])).toBe(false);
    expect(dispatch("touchmove", [point(17, 50)], undefined, false)).toBe(false);
    dispatch("touchstart", [point(36, 50)]);
    expect(dispatch("touchmove", [point(65, 50)])).toBe(false);
    dispatch("touchstart", [point(4, 50)], elsewhere);
    expect(dispatch("touchmove", [point(17, 50)])).toBe(false);
    canSwipe.mockReturnValue(false);
    dispatch("touchstart");
    expect(dispatch("touchmove", [point(17, 50)])).toBe(false);
    dispose();
  });

  it("他の指、指の取消、撤去の後に元のジェスチャーを引き継がない", () => {
    const { dispatch, point, dispose } = setup();
    dispatch("touchstart");
    expect(dispatch("touchmove", [point(17, 50, 2)])).toBe(false);
    dispatch("touchstart", [point(4, 50), point(38, 60, 2)]);
    expect(dispatch("touchmove", [point(17, 50)])).toBe(false);
    dispatch("touchstart");
    dispatch("touchcancel", []);
    expect(dispatch("touchmove", [point(17, 50)])).toBe(false);
    dispose();
    dispatch("touchstart");
    expect(dispatch("touchmove", [point(17, 50)])).toBe(false);
  });

  it("iOS WebKit向けの判定が外れた場合は抑止しない", () => {
    const { dispatch, point, dispose } = setup(false, () => true);
    expect(dispatch("touchstart")).toBe(false);
    expect(dispatch("touchmove", [point(17, 50)])).toBe(false);
    dispose();
  });
});

interface EdgeGuardOptions {
  innerWidth?: number;
  mobileWidth?: boolean;
  standaloneMedia?: boolean;
  navigatorStandalone?: boolean;
  scale?: number;
  selectionCollapsed?: boolean;
}

function setupEdgeGuard(options: EdgeGuardOptions = {}) {
  const {
    innerWidth = 390,
    mobileWidth = true,
    standaloneMedia = false,
    navigatorStandalone = false,
    scale = 1,
    selectionCollapsed = true,
  } = options;

  class MockNode {
    constructor(readonly parentElement: MockElement | null) {}
  }

  class MockElement extends MockNode {
    constructor(private readonly selectors: ReadonlySet<string> = new Set([".app-shell"])) {
      super(null);
    }
    closest(selector: string): MockElement | null {
      for (const part of selector.split(",").map(item => item.trim())) {
        if (this.selectors.has(part)) return this;
      }
      return null;
    }
  }
  vi.stubGlobal("Node", MockNode);
  vi.stubGlobal("Element", MockElement);

  const events = new EventTarget();
  const doc = Object.assign(events, {
    getSelection: () => ({ isCollapsed: selectionCollapsed }),
  }) as unknown as Document;

  const win = {
    innerWidth,
    visualViewport: { scale },
    navigator: navigatorStandalone ? { standalone: true } : {},
    matchMedia: (query: string) => ({
      matches: query === "(max-width: 760px)" ? mobileWidth
        : query === "(display-mode: standalone)" ? standaloneMedia
          : false,
    }),
  } as unknown as Window;

  const dispose = bindBrowserEdgeGuard(doc, win);

  function touchStart(
    touches: Array<{ clientX: number; clientY: number }>,
    target: unknown = new MockElement(),
    init: { cancelable?: boolean; prePrevented?: boolean } = {},
  ) {
    const event = Object.assign(
      new Event("touchstart", { cancelable: init.cancelable ?? true }),
      { touches },
    );
    Object.defineProperty(event, "target", { value: target });
    if (init.prePrevented) event.preventDefault();
    events.dispatchEvent(event);
    return event.defaultPrevented;
  }

  return { MockElement, MockNode, dispose, touchStart };
}

describe("画面左右端のブラウザ履歴ジェスチャー抑止", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("モバイル通常ブラウザでは .app-shell / dialog[open] 上の左右 8px 未満を抑止し中央は通す", () => {
    const { MockElement, dispose, touchStart } = setupEdgeGuard({ innerWidth: 390, mobileWidth: true });
    const appTarget = new MockElement(new Set([".app-shell"]));
    const dialogTarget = new MockElement(new Set(["dialog[open]"]));

    for (const target of [appTarget, dialogTarget]) {
      expect(touchStart([{ clientX: -2, clientY: 100 }], target)).toBe(true);
      expect(touchStart([{ clientX: 0, clientY: 100 }], target)).toBe(true);
      expect(touchStart([{ clientX: 7, clientY: 100 }], target)).toBe(true);
      expect(touchStart([{ clientX: 8, clientY: 100 }], target)).toBe(false);
      expect(touchStart([{ clientX: 195, clientY: 100 }], target)).toBe(false);
      expect(touchStart([{ clientX: 382, clientY: 100 }], target)).toBe(false);
      expect(touchStart([{ clientX: 383, clientY: 100 }], target)).toBe(true);
      expect(touchStart([{ clientX: 392, clientY: 100 }], target)).toBe(true);
    }
    dispose();
  });

  it("スタンドアロン表示（display-mode または navigator.standalone）ではモバイル端幅を 4px とする", () => {
    for (const opts of [
      { standaloneMedia: true, navigatorStandalone: false },
      { standaloneMedia: false, navigatorStandalone: true },
    ]) {
      const { dispose, touchStart } = setupEdgeGuard({ innerWidth: 390, mobileWidth: true, ...opts });
      expect(touchStart([{ clientX: 3, clientY: 100 }])).toBe(true);
      expect(touchStart([{ clientX: 4, clientY: 100 }])).toBe(false);
      expect(touchStart([{ clientX: 386, clientY: 100 }])).toBe(false);
      expect(touchStart([{ clientX: 387, clientY: 100 }])).toBe(true);
      dispose();
    }
  });

  it("デスクトップ幅やアプリ領域外では端幅を 18px とする", () => {
    const desktop = setupEdgeGuard({ innerWidth: 1024, mobileWidth: false });
    expect(desktop.touchStart([{ clientX: 17, clientY: 100 }])).toBe(true);
    expect(desktop.touchStart([{ clientX: 18, clientY: 100 }])).toBe(false);
    expect(desktop.touchStart([{ clientX: 1006, clientY: 100 }])).toBe(false);
    expect(desktop.touchStart([{ clientX: 1007, clientY: 100 }])).toBe(true);
    desktop.dispose();

    const outside = setupEdgeGuard({ innerWidth: 390, mobileWidth: true });
    const outerTarget = new outside.MockElement(new Set());
    expect(outside.touchStart([{ clientX: 17, clientY: 100 }], outerTarget)).toBe(true);
    expect(outside.touchStart([{ clientX: 18, clientY: 100 }], outerTarget)).toBe(false);
    outside.dispose();
  });

  it("拡大中・テキスト選択中・複数指・cancelable でない・非 Element ターゲットでは抑止しない", () => {
    const zoomed = setupEdgeGuard({ scale: 1.05 });
    expect(zoomed.touchStart([{ clientX: 2, clientY: 100 }])).toBe(false);
    zoomed.dispose();

    const selected = setupEdgeGuard({ selectionCollapsed: false });
    expect(selected.touchStart([{ clientX: 2, clientY: 100 }])).toBe(false);
    selected.dispose();

    const normal = setupEdgeGuard({ scale: 1.01 });
    expect(normal.touchStart([{ clientX: 2, clientY: 100 }])).toBe(true);
    expect(normal.touchStart([{ clientX: 2, clientY: 100 }, { clientX: 50, clientY: 100 }])).toBe(false);
    expect(normal.touchStart([{ clientX: 2, clientY: 100 }], undefined, { cancelable: false })).toBe(false);
    expect(normal.touchStart([{ clientX: 2, clientY: 100 }], {})).toBe(false);
    const spyTarget = new normal.MockElement();
    const closestSpy = vi.spyOn(spyTarget, "closest");
    expect(normal.touchStart([{ clientX: 2, clientY: 100 }], spyTarget, { prePrevented: true })).toBe(true);
    expect(closestSpy).not.toHaveBeenCalled();
    normal.dispose();
  });

  it("操作部品や横スクロール領域・画像/描画キャンバス上では端タッチを抑止しない", () => {
    const { MockElement, dispose, touchStart } = setupEdgeGuard();
    const excluded = [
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
    ];
    for (const selector of excluded) {
      const target = new MockElement(new Set([".app-shell", selector]));
      expect(touchStart([{ clientX: 2, clientY: 100 }], target)).toBe(false);
      expect(touchStart([{ clientX: 388, clientY: 100 }], target)).toBe(false);
    }
    dispose();
  });

  it("画面端の Text ノードへの touchstart も親要素を使って判定する", () => {
    const { MockElement, MockNode, dispose, touchStart } = setupEdgeGuard({ innerWidth: 390, mobileWidth: true });

    const appText = new MockNode(new MockElement(new Set([".app-shell"])));
    expect(touchStart([{ clientX: 3, clientY: 100 }], appText)).toBe(true);
    expect(touchStart([{ clientX: 386, clientY: 100 }], appText)).toBe(true);
    expect(touchStart([{ clientX: 10, clientY: 100 }], appText)).toBe(false);

    const buttonText = new MockNode(new MockElement(new Set([".app-shell", "button"])));
    expect(touchStart([{ clientX: 3, clientY: 100 }], buttonText)).toBe(false);

    const orphanText = new MockNode(null);
    expect(touchStart([{ clientX: 3, clientY: 100 }], orphanText)).toBe(false);

    dispose();
  });

  it("cleanup 後はタッチを抑止しない", () => {
    const { dispose, touchStart } = setupEdgeGuard();
    expect(touchStart([{ clientX: 2, clientY: 100 }])).toBe(true);
    dispose();
    expect(touchStart([{ clientX: 2, clientY: 100 }])).toBe(false);
  });
});
