import { describe, expect, it } from "vitest";
import { fittedReviewView, limitReviewView, reviewGestureIntent, reviewMediaRect, reviewSourcePoint, zoomReviewView } from "../src/domain/reviewDrawingView";

describe("描き込み座標の変換", () => {
  const viewport = { width: 360, height: 400 };
  const media = { width: 720, height: 480 };

  it("小さな手ぶれを保留し、横払いと縦に描き始める操作を分ける", () => {
    expect(reviewGestureIntent(2, -4)).toBeUndefined();
    expect(reviewGestureIntent(-12, 3)).toBe("swipe");
    expect(reviewGestureIntent(3, -8)).toBe("ink");
    expect(reviewGestureIntent(10, 10)).toBeUndefined();
  });

  it("余白を含むビューポートと画像本体の位置を区別する", () => {
    expect(reviewMediaRect(viewport, media, fittedReviewView)).toEqual({ x: 0, y: 80, width: 360, height: 240 });
    expect(reviewSourcePoint(viewport, media, fittedReviewView, { x: 100, y: 60 })).toBeUndefined();
    expect(reviewSourcePoint(viewport, media, fittedReviewView, { x: 100, y: 60 }, true)?.y).toBe(0);
  });

  it("ピンチの中心にあった箇所を拡大後の指の中心に保つ", () => {
    const start = { x: 100, y: 205 };
    const end = { x: 110, y: 212 };
    const next = zoomReviewView(viewport, media, fittedReviewView, 2.5, start, end);
    expect(reviewSourcePoint(viewport, media, next, end))
      .toEqual(reviewSourcePoint(viewport, media, fittedReviewView, start));
  });

  it("縮小は素材全体表示で止まり、過度なパンで素材を失わない", () => {
    const center = { x: 180, y: 200 };
    expect(zoomReviewView(viewport, media, { zoom: 3, x: 12, y: -20 }, .3, center)).toEqual(fittedReviewView);
    expect(limitReviewView(viewport, media, { zoom: 2, x: 800, y: -800 }))
      .toEqual({ zoom: 2, x: 180, y: -40 });
  });
});
