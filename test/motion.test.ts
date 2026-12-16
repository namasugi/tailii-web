import { describe, expect, it } from "vitest";
import { planListMotion } from "../src/motion/listFlip";
import { pressScale } from "../src/motion/press";
import { insetPath, morphGeometry } from "../src/motion/sheetMorph";
import { polygonPath, sweepFrames } from "../src/motion/tailMorph";
import { springLinearEasing, springSettleSeconds, springValue, springs } from "../src/motion/spring";

describe("ばね", () => {
  it("0 から始まり、目標の 1 に収まる", () => {
    for (const spec of Object.values(springs)) {
      expect(springValue(spec, 0)).toBe(0);
      const settled = springSettleSeconds(spec);
      expect(Math.abs(springValue(spec, settled) - 1)).toBeLessThan(.003);
      expect(Math.abs(springValue(spec, settled + .2) - 1)).toBeLessThan(.003);
    }
  });

  it("減衰比 1 は行き過ぎず、1 未満は少しだけ行き過ぎる", () => {
    const samples = (spec: { response: number; damping: number }) =>
      Array.from({ length: 240 }, (_, index) => springValue(spec, index / 120));
    expect(Math.max(...samples(springs.close))).toBeLessThanOrEqual(1);
    const peak = Math.max(...samples(springs.open));
    expect(peak).toBeGreaterThan(1);
    // 開く動きの行き過ぎは 1% 未満にとどめる。揺れて見えるほどは弾ませない。
    expect(peak).toBeLessThan(1.01);
  });

  it("指を離した速さを引き継ぐと、同じ時刻でより先へ進む", () => {
    expect(springValue(springs.glide, .05, 6)).toBeGreaterThan(springValue(springs.glide, .05));
    expect(Math.abs(springValue(springs.glide, springSettleSeconds(springs.glide, 6), 6) - 1)).toBeLessThan(.003);
  });

  it("linear() は 0 で始まり 1 で終わり、長さは用途の順に並ぶ", () => {
    const curve = springLinearEasing(springs.glide);
    expect(curve.easing.startsWith("linear(0, ")).toBe(true);
    expect(curve.easing.endsWith(", 1)")).toBe(true);
    expect(curve.easing.split(",").length).toBeLessThanOrEqual(73);
    const duration = (name: keyof typeof springs) => springLinearEasing(springs[name]).duration;
    expect(duration("snap")).toBeLessThan(duration("glide"));
    expect(duration("glide")).toBeLessThan(duration("open"));
    // 閉じる動きは、並び替えや開く動きより短い。
    expect(duration("close")).toBeLessThanOrEqual(duration("glide"));
    expect(duration("open")).toBeLessThan(700);
  });
});

describe("一覧の並び替え", () => {
  it("動いた行だけを、前の位置からのずれで返す", () => {
    const plan = planListMotion(["a", "b", "c", "d"], ["c", "a", "b", "d"], 56, 400);
    expect(plan.get("c")).toEqual({ kind: "move", from: 112 });
    expect(plan.get("a")).toEqual({ kind: "move", from: -56 });
    expect(plan.get("b")).toEqual({ kind: "move", from: -56 });
    expect(plan.has("d")).toBe(false);
  });

  it("新しい行はその場で開き、消えた行のぶん残りが詰まる", () => {
    const plan = planListMotion(["a", "b", "c"], ["n", "a", "c"], 56, 400);
    expect(plan.get("n")).toEqual({ kind: "enter", from: 0 });
    expect(plan.get("a")).toEqual({ kind: "move", from: -56 });
    expect(plan.has("c")).toBe(false);
  });

  it("まとめて増える行は、残る行の下端に付けたまま開き、途中で重ならない", () => {
    // 1 行だけの一覧が 7 行になる。残る行 b は 1 行ぶん下がる。
    const next = ["a", "b", "c", "d", "e", "f", "g"];
    const plan = planListMotion(["b"], next, 56, 1000);
    expect(plan.get("a")).toEqual({ kind: "enter", from: 0 });
    expect(plan.get("b")).toEqual({ kind: "move", from: -56 });
    expect(plan.get("c")).toEqual({ kind: "enter", from: -56 });
    expect(plan.get("d")).toEqual({ kind: "enter", from: -112 });
    expect(plan.get("g")).toEqual({ kind: "enter", from: -280 });
    // 途中のどの時点でも、行の上端は 1 つ上の行の下端と一致する。
    for (const progress of [0, .25, .5, .9, 1]) {
      let bottom = 0;
      next.forEach((key, index) => {
        const motion = plan.get(key);
        const top = index * 56 + (motion ? motion.from * (1 - progress) : 0);
        expect(top).toBeCloseTo(bottom, 6);
        bottom = top + (motion?.kind === "enter" ? 56 * progress : 56);
      });
    }
  });

  it("先頭に続けて増える行は、上の新しい行が開くぶんだけ下がる", () => {
    const plan = planListMotion(["x"], ["n1", "n2", "x"], 56, 400);
    expect(plan.get("n1")).toEqual({ kind: "enter", from: 0 });
    expect(plan.get("n2")).toEqual({ kind: "enter", from: -56 });
    expect(plan.get("x")).toEqual({ kind: "move", from: -112 });
  });

  it("最初の表示では動かさず、遠くから来る行は見える範囲から入れる", () => {
    expect(planListMotion([], ["a", "b"], 56, 400).size).toBe(0);
    const keys = Array.from({ length: 40 }, (_, index) => `k${index}`);
    const plan = planListMotion(keys, [keys[39]!, ...keys.slice(0, 39)], 56, 300);
    expect(plan.get("k39")).toEqual({ kind: "move", from: 300 });
  });
});

describe("元の部品から開く", () => {
  const sheet = { left: 100, top: 0, right: 560, bottom: 800 };

  it("行から開くときは行の形に切り抜き、題の文字を重ねて始める", () => {
    const geometry = morphGeometry(
      sheet,
      { rect: { left: 110, top: 500, right: 550, bottom: 556 }, anchor: { left: 150, top: 508, right: 400, bottom: 531 } },
      { left: 114, top: 10, right: 380, bottom: 31 },
    );
    expect(geometry.inset).toEqual([500, 10, 244, 10]);
    expect(geometry.anchored).toBe(true);
    expect(geometry.anchorX).toBe(36);
    // 縦は中心どうしを合わせる。
    expect(geometry.shiftY).toBe((508 + 531 - 10 - 31) / 2);
    expect(insetPath(geometry.inset)).toBe("inset(500px 10px 244px 10px)");
  });

  it("題が無いときは見出しを動かさず、本体を元の部品の側から少しだけ寄せる", () => {
    const top = morphGeometry(sheet, { rect: { left: 400, top: 0, right: 444, bottom: 44 } });
    expect(top.anchored).toBe(false);
    expect(top.inset).toEqual([0, 116, 756, 300]);
    expect(top.shiftY).toBeLessThan(0);
    expect(top.shiftY).toBeGreaterThanOrEqual(-22);
    const bottom = morphGeometry(sheet, { rect: { left: 100, top: 753, right: 330, bottom: 800 } });
    expect(bottom.shiftY).toBeGreaterThan(0);
    expect(bottom.shiftY).toBeLessThanOrEqual(22);
    expect(bottom.shiftX).toBeLessThan(0);
  });

  it("元の部品がシートの外にあるときは、近い辺から開く", () => {
    const geometry = morphGeometry(sheet, { rect: { left: 0, top: 900, right: 50, bottom: 950 } });
    expect(geometry.inset).toEqual([800, 460, 0, 0]);
    for (const value of geometry.inset) expect(value).toBeGreaterThanOrEqual(0);
  });

  it("2 列では、左の行から右列の同じ高さへ開き、題の文字を列の外に動かさない", () => {
    const rightPane = { left: 320, top: 0, right: 900, bottom: 800 };
    const origin = {
      rect: { left: 12, top: 410, right: 307, bottom: 466 },
      anchor: { left: 36, top: 418, right: 283, bottom: 436 },
    };
    const title = { left: 332, top: 10, right: 741, bottom: 28 };
    expect(morphGeometry(rightPane, origin, title, true)).toEqual({
      inset: [410, 580, 334, 0], shiftX: 0, shiftY: 408, anchorX: 0, anchored: true,
    });
    const band = morphGeometry(rightPane, { rect: { left: 0, top: 265, right: 319, bottom: 300 } }, undefined, true);
    expect(band.inset).toEqual([265, 580, 500, 0]);
    expect(band.anchored).toBe(false);
  });
});

describe("押したときの沈み", () => {
  it("大きい部品ほど倍率は小さく変わり、沈む深さをそろえる", () => {
    expect(pressScale(200, 44)).toBe(.975);
    expect(pressScale(120, 44)).toBeGreaterThan(pressScale(60, 44));
    // 小さすぎる部品は縮めすぎず、大きすぎる部品も沈んだと分かる量は残す。
    expect(pressScale(44, 44)).toBe(.93);
    expect(pressScale(2000, 40)).toBe(.988);
  });
});

describe("尻尾から開く", () => {
  const sheet = { left: 0, top: 0, right: 390, bottom: 760 };
  const root = { x: 197.5, y: 231 };
  // 付け根の左 → 毛先 → 付け根の右。真上へ伸びた葉の形を、付け根を軸に回して一周ぶんのコマにする。
  const leaf = [[-7.5, 0], [-30, -40], [-38, -85], [-22, -125], [0, -150], [22, -125], [38, -85], [30, -40], [7.5, 0]] as const;
  const outlineAt = (angle: number, grow: number) => leaf.map(([x, y]) => ({
    x: root.x + (x * Math.cos(angle) - y * Math.sin(angle)) * grow,
    y: root.y + (x * Math.sin(angle) + y * Math.cos(angle)) * grow,
  }));
  const count = 36;
  // 下を通るあいだ（角度が 90〜270 度）は手前へ出て、大きく写る。
  const turn = (frame: number, swing: 1 | -1) => -.6 * swing + swing * 2 * Math.PI * frame / count;
  const near = (frame: number) => Math.max(0, -Math.cos(turn(frame, 1) + .6));
  const outlines = (swing: 1 | -1) => Array.from({ length: count + 1 }, (_, frame) => outlineAt(turn(frame, swing), 1 + 4 * near(frame)));
  const front = Array.from({ length: count + 1 }, (_, frame) => near(frame) > .05);
  // 自分と交わる多角形も、塗りの規則（nonzero）どおりに内側を判定する。
  const winding = (polygon: readonly { x: number; y: number }[], x: number, y: number) => {
    let turns = 0;
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i]!;
      const b = polygon[(i + 1) % polygon.length]!;
      const side = (b.x - a.x) * (y - a.y) - (x - a.x) * (b.y - a.y);
      if (a.y <= y) { if (b.y > y && side > 0) turns++; } else if (b.y <= y && side < 0) turns--;
    }
    return turns;
  };
  const samples: [number, number][] = [];
  for (let x = 15; x < 390; x += 30) for (let y = 15; y < 760; y += 30) samples.push([x, y]);
  const covered = (polygon: readonly { x: number; y: number }[]) => samples.filter(([x, y]) => winding(polygon, x, y) !== 0).length;

  it.each([1, -1] as const)("払った範囲は一周で画面の四隅まで届き、点の数は変わらない (%s)", (swing) => {
    const frames = sweepFrames(outlines(swing), swing, sheet, front);
    expect(frames).toHaveLength(count + 1);
    for (const frame of frames) expect(frame).toHaveLength(frames[0]!.length);
    // 振り始めは、まだどこも会話になっていない。
    expect(covered(frames[0]!)).toBe(0);
    // 途中は、尻尾が通った側だけが会話になる。
    const middle = frames[Math.round(count * .5)]!;
    const passed = { x: root.x + swing * 150, y: root.y + 20 };
    const ahead = { x: root.x - swing * 150, y: root.y + 20 };
    expect(winding(middle, passed.x, passed.y)).not.toBe(0);
    expect(winding(middle, ahead.x, ahead.y)).toBe(0);
    // 通った向きは、画面の端まで会話になる。
    const far = { x: root.x + swing * 180, y: root.y - 200 };
    expect(winding(frames[Math.round(count * .3)]!, far.x, far.y)).not.toBe(0);
    // 一周したら、四隅も、付け根のまわりも、すべて会話になる。
    const last = frames.at(-1)!;
    for (let x = 0; x <= 390; x += 39) {
      for (let y = 0; y <= 760; y += 38) expect(winding(last, x + .5, y + .5), `${x},${y}`).not.toBe(0);
    }
    expect(polygonPath(frames[0]!.slice(0, 2), { left: 10, top: 20 })).toMatch(/^polygon\(-?[\d.]+px -?[\d.]+px, -?[\d.]+px -?[\d.]+px\)$/);
  });

  it("払った範囲は、コマが進むごとに広がる", () => {
    const frames = sweepFrames(outlines(1), 1, sheet, front);
    let previous = 0;
    for (let index = 0; index < frames.length; index += 3) {
      const now = covered(frames[index]!);
      expect(now).toBeGreaterThanOrEqual(previous - 2);
      previous = now;
    }
    expect(covered(frames.at(-1)!)).toBe(samples.length);
  });

  it.each([1, -1] as const)("付け根が別の列にあっても、払った範囲は会話列の四隅まで届く (%s)", (swing) => {
    const pane = { left: 345, top: 10, right: 1400, bottom: 1000 };
    const frames = sweepFrames(outlines(swing), swing, pane, front);
    for (const x of [pane.left + 1, pane.right - 1]) {
      for (const y of [pane.top + 1, pane.bottom - 1]) {
        expect(winding(frames[0]!, x, y)).toBe(0);
        expect(winding(frames.at(-1)!, x, y)).not.toBe(0);
      }
    }
  });

  it("会話の縁は、手前の尻尾の下に隠れ、奥の尻尾は覆わない", () => {
    const all = outlines(1);
    const frames = sweepFrames(all, 1, sheet, front);
    const center = (outline: readonly { x: number; y: number }[], at: number) => {
      // 尻尾の中ほど（幅の広い所）の、後ろの縁から前の縁への割合 at の点。
      const trail = outline[2]!;
      const lead = outline[6]!;
      return { x: trail.x + (lead.x - trail.x) * at, y: trail.y + (lead.y - trail.y) * at };
    };
    // 手前にいるコマ: 尻尾の後ろ寄り（幅の 2 割）は会話になっていて、縁は尻尾の中にある。
    const nearFrame = front.findIndex((value, index) => value && front[index + 3]);
    const inside = center(all[nearFrame + 3]!, .2);
    const leading = center(all[nearFrame + 3]!, .8);
    expect(winding(frames[nearFrame + 3]!, inside.x, inside.y)).not.toBe(0);
    expect(winding(frames[nearFrame + 3]!, leading.x, leading.y)).toBe(0);
    // 奥にいるコマ: 尻尾はどこも会話に覆われない。
    const farFrame = 4;
    expect(front[farFrame]).toBe(false);
    for (const at of [.05, .5, .95]) {
      const point = center(all[farFrame]!, at);
      expect(winding(frames[farFrame]!, point.x, point.y)).toBe(0);
    }
  });
});
