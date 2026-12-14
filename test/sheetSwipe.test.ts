import { describe, expect, it } from "vitest";
import { sheetSwipeDirection, shouldDismissSheetSwipe } from "../src/components/sheetSwipe";

describe("右スワイプの開始", () => {
  it("タップ付近の動きは判定せず、右方向が明確になってから追従する", () => {
    expect(sheetSwipeDirection(9, -3)).toBe("pending");
    expect(sheetSwipeDirection(12, -4)).toBe("right");
  });

  it("縦スクロール、斜め、左方向には反応しない", () => {
    expect(sheetSwipeDirection(4, 15)).toBe("other");
    expect(sheetSwipeDirection(14, -13)).toBe("other");
    expect(sheetSwipeDirection(-18, 1)).toBe("other");
  });
});

describe("右スワイプで会話から戻る", () => {
  it("シート幅に合わせた距離まで移動した場合は速度がなくても閉じる", () => {
    expect(shouldDismissSheetSwipe(100, 10, 320, 0)).toBe(true);
    expect(shouldDismissSheetSwipe(100, 10, 460, 0)).toBe(false);
    expect(shouldDismissSheetSwipe(134, 10, 460, 0)).toBe(true);
  });

  it("短く払った場合は距離と右向きの速さがそろったときに閉じる", () => {
    expect(shouldDismissSheetSwipe(55, 7, 390, .85)).toBe(true);
    expect(shouldDismissSheetSwipe(55, 7, 390, .3)).toBe(false);
    expect(shouldDismissSheetSwipe(55, 7, 390, -.85)).toBe(false);
    expect(shouldDismissSheetSwipe(27, 3, 390, 2)).toBe(false);
  });

  it("開始位置に引き返した場合や縦方向が大きくなった場合は戻さない", () => {
    expect(shouldDismissSheetSwipe(-5, 0, 390, 0)).toBe(false);
    expect(shouldDismissSheetSwipe(130, 140, 390, .9)).toBe(false);
  });
});

describe("モーダルを下スワイプで閉じる", () => {
  it("有効な操作面に限り下方向を検出し、右スワイプと区別する", () => {
    expect(sheetSwipeDirection(2, 8, true)).toBe("pending");
    expect(sheetSwipeDirection(3, 14)).toBe("other");
    expect(sheetSwipeDirection(3, 14, true)).toBe("down");
    expect(sheetSwipeDirection(3, -18, true)).toBe("other");
    expect(sheetSwipeDirection(17, 15, true)).toBe("other");
    expect(sheetSwipeDirection(17, 5, true)).toBe("right");
  });

  it("モーダルの高さと下向きの速度を使って確定する", () => {
    expect(shouldDismissSheetSwipe(84, 4, 310, 0, "down")).toBe(true);
    expect(shouldDismissSheetSwipe(84, 4, 700, 0, "down")).toBe(false);
    expect(shouldDismissSheetSwipe(53, 4, 700, .8, "down")).toBe(true);
    expect(shouldDismissSheetSwipe(53, 4, 700, -.8, "down")).toBe(false);
    expect(shouldDismissSheetSwipe(125, 120, 700, .8, "down")).toBe(false);
  });
});
