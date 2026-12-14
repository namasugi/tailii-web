import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeSessionList, type KyubiTailSlot } from "../src/domain/sessionFilters";
import { createTailRenderer } from "../src/kyubi/drawTails";
import { sideTailLayout, type WalkPose } from "../src/kyubi/sideWalk";
import { walkSprite } from "../src/kyubi/walkSprite";
import { characterLayout, stageHeight, stageWidth, standingTailPositions, tailPositions, type Stance } from "../src/kyubi/stageLayout";
import { createTailMotion, pinFlickDurationSeconds, revealSwayDurationSeconds, stepTail } from "../src/kyubi/tailGeometry";

class RecordedPath {
  coordinates: number[][] = [];
  moveTo(...coordinates: number[]) { this.coordinates.push(coordinates); }
  bezierCurveTo(...coordinates: number[]) { this.coordinates.push(coordinates); }
  quadraticCurveTo(...coordinates: number[]) { this.coordinates.push(coordinates); }
  closePath() {}
}

function slot(number: number, title: string, state: KyubiTailSlot["state"], snippet = title): KyubiTailSlot {
  const [item] = normalizeSessionList([{ sessionId: String(number), title, cwd: "/test" }], []);
  return { item: item!, number, snippet, state };
}

function setup() {
  const tiles: string[][] = [];
  const fills: string[] = [];
  const bounds = { left: 12, top: 44, width: stageWidth, height: stageHeight };
  const canvas = { clientWidth: stageWidth, clientHeight: stageHeight, getBoundingClientRect: () => bounds };
  const glyphs = vi.fn();
  const stroke = vi.fn<(path: RecordedPath) => void>();
  const isPointInPath = vi.fn<(path: RecordedPath, x: number, y: number) => boolean>(() => true);
  const setTransform = vi.fn();
  const clearRect = vi.fn();
  const measureText = vi.fn((text: string) => ({ width: text.length * 50 }));
  const context = {
    canvas, fillText: glyphs, stroke, isPointInPath, measureText, setTransform, clearRect,
    save() {}, restore() {}, clip() {}, fillStyle: "",
    fill() { if (typeof this.fillStyle === "string") fills.push(this.fillStyle); },
    createPattern: () => ({ setTransform() {} }),
  };
  vi.stubGlobal("Path2D", RecordedPath);
  vi.stubGlobal("devicePixelRatio", 2);
  vi.stubGlobal("document", {
    createElement() {
      const rows: string[] = [];
      tiles.push(rows);
      return { getContext: () => ({
        setTransform() {}, fillRect() {}, measureText: (text: string) => ({ width: text.length * 6 }),
        fillText(text: string) { rows.push(text); },
      }) };
    },
  });
  const renderer = createTailRenderer(context as unknown as CanvasRenderingContext2D);
  return {
    renderer, canvas, bounds, tiles, fills, glyphs, stroke, measureText, isPointInPath, setTransform, clearRect,
    draw(slots: readonly KyubiTailSlot[], time = 0, still = true, stance: Stance = "stand") {
      const layout = characterLayout(bounds, { left: 123, top: 335, width: 144, height: 192 }, stance);
      return renderer.draw(slots, tailPositions(slots.length, stance), layout, undefined, time, still);
    },
  };
}

describe("尻尾のキャンバス", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each(["stand", "lie"] as const)("ピン留めで根元を残してしなり、先端が遅れて戻る (%s)", (stance) => {
    const right = tailPositions(3, stance)[2]!;
    const bounds = { left: 0, top: 0, width: stageWidth, height: stageHeight };
    const { root } = characterLayout(bounds, bounds, stance);
    const spine = (pinSeconds?: number, still = false) => {
      const motion = createTailMotion(right.fanIndex, "idle");
      stepTail(motion, right.fanIndex, "idle", right, root, 0, 0, still, pinSeconds);
      return motion.spine;
    };
    const rest = spine();
    const preparing = spine(.066);
    const curled = spine(.2);
    const rebound = spine(.37);
    expect(curled[0]).toMatchObject(root);
    expect(preparing[5]!.angle).toBeGreaterThan(rest[5]!.angle);
    expect(preparing.at(-1)!.angle).toBe(rest.at(-1)!.angle);
    expect(curled.at(-1)!.x).toBeLessThan(rest.at(-1)!.x - 15);
    expect(rebound.at(-1)!.x).toBeGreaterThan(rest.at(-1)!.x);
    expect(spine(pinFlickDurationSeconds)).toEqual(rest);
    expect(spine(.2, true)).toEqual(spine(undefined, true));
  });

  it.each(["stand", "lie"] as const)("一覧が見える最初のフレームに根元を残して広がり、自然に戻る (%s)", (stance) => {
    const right = tailPositions(3, stance)[2]!;
    const bounds = { left: 0, top: 0, width: stageWidth, height: stageHeight };
    const { root } = characterLayout(bounds, bounds, stance);
    const spine = (revealSeconds?: number, still = false) => {
      const motion = createTailMotion(right.fanIndex, "idle");
      stepTail(motion, right.fanIndex, "idle", right, root, 0, 0, still, undefined, revealSeconds);
      return motion.spine;
    };
    const rest = spine();
    const first = spine(0);
    const opened = spine(.08);
    expect(first[0]).toEqual(rest[0]);
    expect(opened[0]).toEqual(rest[0]);
    expect(first.at(-1)!.x).toBeGreaterThan(rest.at(-1)!.x + 5);
    expect(opened.at(-1)!.x).toBeGreaterThan(first.at(-1)!.x);
    expect(spine(.34).at(-1)!.x).toBeLessThan(rest.at(-1)!.x);
    expect(spine(revealSwayDurationSeconds)).toEqual(rest);
    expect(spine(.08, true)).toEqual(spine(undefined, true));
  });

  it.each([-1, 1] as const)("1〜9本の尾が腰から開き、可視域の上辺・反対辺・床まで届く (%s)", (side) => {
    const viewport = { left: -62, right: 452, bottom: 472 };
    const root = { x: stageWidth / 2 + side * 207, y: 360 };
    const pose: WalkPose = {
      from: 0, to: side, phase: "dwell", phaseMs: 2550, travelMs: 1600,
      offset: side * 207, spriteFrame: 0, strideCycles: 3.3, poseShift: 0, lookAhead: 0, tuck: 1,
    };
    for (let count = 1; count <= 9; count++) {
      const { positions, sideTails } = sideTailLayout(tailPositions(count), pose, root, viewport);
      for (const [index, position] of positions.entries()) {
        const target = sideTails[index]!;
        const motion = createTailMotion(position.fanIndex, "idle");
        stepTail(motion, position.fanIndex, "idle", position, root, 0, 0, false, undefined, undefined, target);
        expect(motion.spine[0]).toMatchObject(root);
        expect((root.x - motion.spine[2]!.x) * side).toBeGreaterThan(20);
        expect(Math.abs(motion.spine[2]!.y - root.y)).toBeLessThan(15);
        expect(motion.spine.at(-1)!.x).toBeCloseTo(target.end.x);
        expect(target.end.y).toBeGreaterThan(0);
        expect(target.end.y).toBeLessThan(viewport.bottom);
        if (index > 0) expect(target.end.y - sideTails[index - 1]!.end.y).toBeGreaterThan(viewport.bottom / 16);
      }
      expect(sideTails[0]!.end.y).toBeLessThan(count === 1 ? 145 : 100);
      expect(Math.max(...sideTails.map(({ end }) => (root.x - end.x) * side))).toBeGreaterThan(300);
      if (count > 1) expect(sideTails.at(-1)!.end.y).toBeGreaterThan(viewport.bottom * .70);
    }
  });

  it.each([-1, 1] as const)("歩く尾は腰から進行と反対方向へ抜け、離れてから反り上がる (%s)", (facing) => {
    const root = { x: stageWidth / 2 + facing * 84, y: 388 };
    const { positions, sideTails } = sideTailLayout(tailPositions(9), {
      from: 0, to: facing, phase: "walk", phaseMs: 1050, travelMs: 1600,
      facing, offset: facing * 84, spriteFrame: 4, strideCycles: 1.27, poseShift: 1, lookAhead: facing, tuck: 1,
    }, root);
    for (const [index, position] of positions.entries()) {
      const motion = createTailMotion(position.fanIndex, "idle");
      stepTail(motion, position.fanIndex, "idle", position, root, 0, 0, false, undefined, undefined, sideTails[index]);
      expect(motion.spine[0]).toMatchObject(root);
      expect((root.x - motion.spine[2]!.x) * facing).toBeGreaterThan(15);
      expect(Math.abs(motion.spine[2]!.y - root.y)).toBeLessThan(6);
      expect(motion.spine.at(-1)!.y).toBeLessThan(root.y - 45);
    }
  });

  it("端では歩き出してから根元が先に回り、毛先は弧を描いて追いつく", () => {
    const root = { x: 46, y: 388 };
    const pose: WalkPose = {
      from: -1, to: 1, phase: "walk", phaseMs: 0, travelMs: 2300, facing: 1,
      offset: -149, spriteFrame: 0, strideCycles: 0, poseShift: 0, lookAhead: 1, tuck: 1,
    };
    const open = tailPositions(9);
    const poised = sideTailLayout(open, { ...pose, phase: "anticipate", phaseMs: 119, facing: undefined }, root);
    expect(sideTailLayout(open, pose, root)).toEqual(poised);
    const starting = sideTailLayout(open, { ...pose, phaseMs: 98, strideCycles: .02, poseShift: .7 }, root);
    for (const [index, tail] of starting.sideTails.entries()) {
      expect(tail.control1.x).toBeLessThan(root.x);
      expect(tail.end.x).toBeCloseTo(poised.sideTails[index]!.end.x, 0);
      expect(starting.positions[index]!.width).toBeCloseTo(poised.positions[index]!.width, 0);
    }
    const lifted = sideTailLayout(open, { ...pose, phaseMs: 520, strideCycles: .45, poseShift: 1 }, { x: 90, y: root.y });
    expect(lifted.sideTails[6]!.end.y).toBeLessThan(starting.sideTails[6]!.end.y - 45);
    const crossing = sideTailLayout(open, { ...pose, phaseMs: 1150, offset: 0, strideCycles: 2.3, poseShift: 1 }, { x: 195, y: root.y });
    expect(crossing.sideTails.every(({ end, blend }) => end.x < 65 && blend === 1)).toBe(true);
  });

  it("中央からの一歩で腰は後ろへ向き、接地の上下は毛先に遅れて伝わる", () => {
    const standing = tailPositions(1);
    const pose: WalkPose = {
      from: 0, to: 1, phase: "walk", phaseMs: 200, travelMs: 1600, facing: 1,
      offset: 4, spriteFrame: 1, strideCycles: .065, poseShift: 1, lookAhead: 1, tuck: .1,
    };
    const motion = createTailMotion(0, "idle");
    const root = { x: 192, y: 388 };
    const step = (at: number, anchor: typeof root) => {
      const { positions, sideTails } = sideTailLayout(standing, pose, anchor);
      stepTail(motion, 0, "idle", positions[0]!, anchor, at, .016, false, undefined, undefined, sideTails[0]);
    };
    step(.2, root);
    expect(motion.spine[2]!.x).toBeLessThan(root.x - 10);
    const previousTip = motion.spine.at(-1)!.y;
    step(.216, { ...root, y: root.y + 3 });
    expect(motion.spine[0]!.y).toBe(root.y + 3);
    expect(Math.abs(motion.spine.at(-1)!.y - previousTip)).toBeLessThan(1.7);
  });

  it("移動距離から得た歩行位相で、二歩ぶんの揺れが少し遅れて毛先に届く", () => {
    const root = { x: 260, y: 388 };
    const pose: WalkPose = {
      from: 0, to: 1, phase: "walk", phaseMs: 1200, travelMs: 2600, facing: 1,
      offset: 65, spriteFrame: 2, strideCycles: 1.125, poseShift: 1, lookAhead: 1, tuck: 1,
    };
    const standing = tailPositions(1);
    const endY = (strideCycles: number) => sideTailLayout(standing, { ...pose, strideCycles }, root).sideTails[0]!.end.y;
    expect(endY(1.15)).toBeGreaterThan(endY(1.125));
    expect(endY(1.65)).toBeCloseTo(endY(1.15));
    expect(endY(1.15) - endY(1.4)).toBeGreaterThan(8);
    expect(endY(1.15) - endY(1.4)).toBeLessThanOrEqual(12);
  });

  it("端で歩き出す間と到着して扇を開く間、尾の位置と接線がつながる", () => {
    const standing = tailPositions(9);
    const pose: WalkPose = {
      from: -1, to: 1, phase: "walk", phaseMs: 0, travelMs: 2800, facing: 1,
      offset: -157, spriteFrame: 0, strideCycles: 0, poseShift: 0, lookAhead: 1, tuck: 1,
    };
    for (const phase of ["walk", "dwell"] as const) {
      const models = standing.map(({ fanIndex }) => createTailMotion(fanIndex, "idle"));
      let rootError = 0;
      let largestStep = 0;
      let largestTurn = 0;
      let largestBend = 0;
      for (let ms = 0; ms <= 2144; ms += 16) {
        const root = { x: phase === "walk" ? 38 + ms * .11 : 352, y: 380 };
        const strideCycles = phase === "walk" ? ms / walkSprite.cycleMs : 5.4;
        const { positions, sideTails } = sideTailLayout(standing, { ...pose, phase, phaseMs: ms, strideCycles }, root);
        for (const [index, model] of models.entries()) {
          const position = positions[index]!;
          const previous = model.spine.map(({ x, y, angle }) => ({ x, y, angle }));
          stepTail(model, position.fanIndex, "idle", position, root, ms / 1000, .016, false, undefined, undefined, sideTails[index]);
          rootError = Math.max(rootError, Math.hypot(model.spine[0]!.x - root.x, model.spine[0]!.y - root.y));
          if (!ms) continue;
          for (const [pointIndex, point] of model.spine.entries()) {
            const before = previous[pointIndex]!;
            const change = point.angle - before.angle;
            largestStep = Math.max(largestStep, Math.hypot(point.x - before.x, point.y - before.y));
            largestTurn = Math.max(largestTurn, Math.abs(Math.atan2(Math.sin(change), Math.cos(change))));
            if (pointIndex > 0) largestBend = Math.max(largestBend, Math.abs(point.angle - model.spine[pointIndex - 1]!.angle));
          }
        }
      }
      expect(rootError, phase).toBe(0);
      expect(largestStep, phase).toBeLessThan(26);
      expect(largestTurn, phase).toBeLessThan(.9);
      expect(largestBend, phase).toBeLessThan(1.03);
    }
  });

  it("横に広い描画面でも尾と文字の座標を揃え、同じ位置をクリックで選ぶ", () => {
    const { renderer, canvas, bounds, draw, clearRect, setTransform, isPointInPath } = setup();
    const slots = [slot(1, "会話", "idle"), slot(2, "走行", "run")];
    const layout = characterLayout(bounds, bounds, "stand");
    renderer.draw(slots, tailPositions(2), layout, undefined, 0, true);
    const glyphTransforms = setTransform.mock.calls.slice(1);
    expect(glyphTransforms.length).toBeGreaterThan(0);

    setTransform.mockClear();
    clearRect.mockClear();
    const extra = 42;
    canvas.clientWidth += 2 * extra;
    bounds.width += 2 * extra;
    renderer.draw(slots, tailPositions(2), layout, undefined, 0, true, undefined, undefined, undefined,
      { left: -extra, right: stageWidth + extra, bottom: stageHeight });
    expect(setTransform.mock.calls[0]).toEqual([2, 0, 0, 2, extra * 2, 0]);
    expect(clearRect).toHaveBeenCalledWith(-extra, 0, stageWidth + extra * 2, stageHeight);
    expect(setTransform.mock.calls.slice(1)).toEqual(glyphTransforms.map(([a, b, c, d, x, y]) => [a, b, c, d, x + extra * 2, y]));
    expect(renderer.hit(bounds.left + extra + 14, bounds.top + 9)).toBeDefined();
    expect(isPointInPath.mock.lastCall?.slice(1)).toEqual([(extra + 14) * 2, 18]);
    expect(draw([])).toBe(true);
  });

  it("キーボードで選んだ尾の見えている場所に枠を置き、フォーカスが外れたら戻す", () => {
    const { renderer, bounds, isPointInPath, stroke } = setup();
    const slots = [slot(1, "奥", "idle"), slot(2, "手前", "idle")];
    const positions = tailPositions(slots.length);
    const layout = characterLayout(bounds, bounds, "stand");
    const draw = (focusKey?: string) => renderer.draw(
      slots, positions, layout, undefined, 0, true, undefined, undefined, undefined, undefined, focusKey,
    );
    draw();
    expect(isPointInPath).not.toHaveBeenCalled();

    // 最初の候補は手前の尾に重なる。次の候補は奥の尾が見えている。
    isPointInPath.mockReturnValueOnce(true).mockReturnValueOnce(false).mockReturnValueOnce(true);
    draw(slots[0]!.item.key);
    const placed = renderer.focusPoint()!;
    expect(placed.key).toBe(slots[0]!.item.key);
    expect(isPointInPath).toHaveBeenCalledTimes(3);
    expect(isPointInPath.mock.lastCall).toEqual([stroke.mock.calls.at(-2)![0], placed.point.x * 2, placed.point.y * 2]);

    isPointInPath.mockClear().mockReturnValueOnce(false).mockReturnValueOnce(true);
    draw(slots[0]!.item.key);
    expect(renderer.focusPoint()).toBe(placed);
    expect(isPointInPath).toHaveBeenCalledTimes(2);
    expect(renderer.hit(bounds.left + placed.point.x, bounds.top + placed.point.y)).toBe(slots[1]);

    isPointInPath.mockClear();
    draw();
    expect(renderer.focusPoint()).toBeUndefined();
    expect(isPointInPath).not.toHaveBeenCalled();
  });

  it("低い立ち姿では毛先を可視域に収め、根元とクリック位置を保つ", () => {
    const { renderer, bounds, stroke, isPointInPath } = setup();
    const slots = [slot(1, "エラー", "err")];
    const layout = { face: { x: 195, y: 68 }, root: { x: 195, y: 135 } };
    const positions = standingTailPositions(tailPositions(1), layout.root);
    const top = 13;
    const minY = (path: RecordedPath) => Math.min(...path.coordinates.flatMap((p) => p.filter((_, index) => index % 2)));

    renderer.draw(slots, positions, layout, undefined, 0, true);
    const original = stroke.mock.lastCall![0];
    expect(minY(original)).toBeLessThan(top);

    renderer.draw(slots, positions, layout, undefined, 0, true, undefined, undefined, undefined,
      { left: 0, right: stageWidth, top, bottom: 225 });
    const fitted = stroke.mock.lastCall![0];
    expect(minY(fitted)).toBeGreaterThan(top + 3);
    expect(fitted.coordinates[0]).toEqual(original.coordinates[0]);
    expect(renderer.hit(bounds.left + layout.root.x, bounds.top + layout.root.y)).toBe(slots[0]);
    expect(isPointInPath.mock.lastCall?.[0]).toBe(fitted);
  });

  it("横の余白が少ない時は、外側の尾の輪郭と文字を同じ位置へ寄せる", () => {
    const { renderer, stroke, setTransform } = setup();
    const slots = [slot(1, "会話の絵を確認する", "idle")];
    const layout = { face: { x: 195, y: 280 }, root: { x: 195, y: 400 } };
    const positions = tailPositions(1).map((position) => ({ ...position, angle: -1.05, length: 340, width: 76 }));
    const smallestX = (path: RecordedPath) => Math.min(...path.coordinates.flatMap((p) => p.filter((_, index) => !(index % 2))));
    renderer.draw(slots, positions, layout, undefined, 0, true);
    const original = stroke.mock.lastCall![0];
    const glyphs = setTransform.mock.calls.slice(1);
    expect(smallestX(original)).toBeLessThan(0);
    expect(glyphs.some((transform) => transform[4] < 0)).toBe(true);

    setTransform.mockClear();
    renderer.draw(slots, positions, layout, undefined, 0, true, undefined, undefined, undefined,
      { left: 0, right: stageWidth, top: 13, bottom: stageHeight });
    const fitted = stroke.mock.lastCall![0];
    expect(smallestX(fitted)).toBeGreaterThan(4);
    expect(fitted.coordinates[0]).toEqual(original.coordinates[0]);
    expect(setTransform.mock.calls.slice(1)).toHaveLength(glyphs.length);
    expect(setTransform.mock.calls.slice(1).every((transform) => transform[4] > 0)).toBe(true);
  });

  it("長時間流れた文字は、尾を開閉して幅が変わっても同じ位相から続く", () => {
    const root = { x: 195, y: 388 };
    const standing = tailPositions(1);
    const motion = createTailMotion(0, "run");
    for (let i = 0; i < 3600; i++) stepTail(motion, 0, "run", standing[0]!, root, i * .05, .05, false);
    const phase = motion.letteringPhase;
    const previousCell = motion.cell;
    expect(phase).toBeGreaterThan(100);

    const bundled = sideTailLayout(standing, {
      from: 0, to: -1, phase: "walk", phaseMs: 1050, travelMs: 1600,
      facing: -1, offset: 0, spriteFrame: 0, strideCycles: 0, poseShift: 1, lookAhead: -1, tuck: 1,
    }, root);
    stepTail(motion, 0, "run", bundled.positions[0]!, root, 180, 0, false, undefined, undefined, bundled.sideTails[0]);
    expect(motion.cell).toBeLessThan(previousCell);
    expect(motion.letteringPhase).toBe(phase);

    stepTail(motion, 0, "run", bundled.positions[0]!, root, 180.016, .016, false, undefined, undefined, bundled.sideTails[0]);
    expect(motion.letteringPhase - phase).toBeCloseTo(motion.speed * .016 / motion.cell, 10);
  });

  it("会話の文字窓と同じPath2Dを描画順で当て、尾が消えたあとに当たらない", () => {
    const { renderer, draw, stroke, glyphs, isPointInPath } = setup();
    const waiting = slot(1, "承認", "you");
    const left = slot(2, "テストABC", "run");
    const right = slot(3, "エラー", "err");
    expect(draw([waiting, left, right], 0, true, "lie")).toBe(true);
    expect(stroke).toHaveBeenCalledTimes(3);
    for (const [path] of stroke.mock.calls) {
      expect(path.coordinates).toHaveLength(45);
      expect(path.coordinates.flat().every(Number.isFinite)).toBe(true);
      expect(path.coordinates[0]![1]).toBeCloseTo(478, -1);
    }
    expect(glyphs.mock.calls.flat()).toContain("02");
    expect(renderer.hit(22, 54)).toBe(waiting);
    expect(isPointInPath).toHaveBeenCalledWith(stroke.mock.lastCall![0], 20, 20);
    expect(draw([])).toBe(true);
    expect(renderer.hit(22, 54)).toBeUndefined();
  });

  it("確認待ちの尾だけを暗くし、形と当たり判定を保つ", () => {
    const { renderer, draw, fills, stroke, isPointInPath } = setup();
    const working = slot(1, "作業", "run");
    const current = slot(2, "最新", "run");
    draw([working, current]);
    const initialPaths = stroke.mock.calls.map(([path]) => path.coordinates);

    for (const [recovery, color] of [
      ["reconnecting", "#CE724B"], ["stale", "#8E5035"], ["syncing", "#CE724B"], [undefined, "#FF8C5C"],
    ] as const) {
      const retained = { ...working, item: { ...working.item, recovery } };
      fills.length = 0;
      draw([retained, current]);
      expect(fills).toEqual([color, "#FF8C5C"]);
      expect(stroke.mock.calls.slice(-2).map(([path]) => path.coordinates)).toEqual(initialPaths);
      expect(renderer.hit(22, 54)).toBe(current);
      isPointInPath.mockReturnValueOnce(false);
      expect(renderer.hit(22, 54)).toBe(retained);
    }
  });

  it("実際の進捗文をログに使い、連続更新と文字計測をキャッシュする", () => {
    const { renderer, draw, tiles, measureText } = setup();
    const working = slot(1, "Review", "run", "最初の実ログ");
    const update = { ...working, snippet: "更新中の実ログ" };

    draw([working], 0, false);
    expect(tiles[0]).toHaveLength(12);
    expect(tiles[0]![0]).toContain("最初の実ログ");
    const firstMeasures = measureText.mock.calls.length;
    draw([update], 100, false);
    draw([update], 490, false);
    expect(tiles).toHaveLength(1);
    expect(measureText).toHaveBeenCalledTimes(firstMeasures);

    draw([update], 500, false);
    expect(tiles).toHaveLength(2);
    expect(tiles[1]![0]).toContain("更新中の実ログ");
    renderer.invalidateFonts();
    draw([update], 501, false);
    expect(tiles).toHaveLength(3);
    expect(measureText).toHaveBeenCalledTimes(firstMeasures * 2);
  });
});
