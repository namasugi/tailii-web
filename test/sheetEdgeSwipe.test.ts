import { afterEach, describe, expect, it, vi } from "vitest";
import { bindSheetEdgeSwipe } from "../src/components/sheetEdgeSwipe";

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
