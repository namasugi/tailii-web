import { existsSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeSessionList, type KyubiTailSlot } from "../src/domain/sessionFilters";
import { animateStage, type StageView } from "../src/kyubi/animateStage";
import { mouthAt, mouthBeats, newProgressCue, progressCueIsCurrent } from "../src/kyubi/characterReaction";
import type { State } from "../src/kyubi/kyubi-rig.mjs";
import type { createTailRenderer } from "../src/kyubi/drawTails";
import { createSideWalk, type SideTail, type WalkPose } from "../src/kyubi/sideWalk";
import { sampleWalkCycle, standingFloorRatio, walkSprite, walkSpriteStyle, walkTimeAtDistance } from "../src/kyubi/walkSprite";
import { createStancePress } from "../src/kyubi/stancePress";
import {
  characterLayout, characterState, lookTowards, readStance, saveStance,
  stageHeight, stagePoint, stageViewport, stageWidth, stanceLayout, stances, tailPositions, type Stance,
} from "../src/kyubi/stageLayout";

const { mount, drawTails } = vi.hoisted(() => ({ mount: vi.fn(), drawTails: vi.fn() }));
vi.mock("../src/kyubi/kyubi-rig.mjs", () => ({ mount }));
vi.mock("../src/kyubi/drawTails", () => ({ createTailRenderer: () => ({ draw: drawTails }) }));

function slot(state: KyubiTailSlot["state"], number: number): KyubiTailSlot {
  const id = String(number);
  const [item] = normalizeSessionList([{ sessionId: id, title: id, cwd: "/test" }], []);
  return { state, item: item!, number, snippet: "現在の作業" };
}

function expectLosslessWebp(url: URL): void {
  expect(url.pathname).toMatch(/\.webp$/);
  const image = readFileSync(url);
  expect(image.toString("ascii", 0, 4), url.pathname).toBe("RIFF");
  // メタデータなしの可逆 WebP は、最初のチャンクが VP8L になる。
  expect(image.toString("ascii", 8, 16), url.pathname).toBe("WEBPVP8L");
}

describe("九尾ステージの配置と反応", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("1〜9 本の尾で優先会話を中央に置き、元デザインの扇の幅と長さを使う", () => {
    expect(tailPositions(0)).toEqual([]);
    expect(tailPositions(1, "stand")[0]).toMatchObject({ angle: 0, length: 390, width: 156 });
    expect(tailPositions(1, "lie")[0]).toMatchObject({ angle: 0, length: 423, width: 156 });
    expect(tailPositions(3).map(({ fanIndex }) => fanIndex)).toEqual([1, 0, 2]);
    expect(tailPositions(9).map(({ fanIndex }) => fanIndex)).toEqual([4, 3, 5, 2, 6, 1, 7, 0, 8]);

    for (const stance of ["stand", "lie"] as const) {
      for (let count = 1; count <= 9; count++) {
        const positions = tailPositions(count, stance);
        expect(positions).toHaveLength(count);
        for (const [rank, tail] of positions.entries()) {
          expect(tail.width).toBeGreaterThanOrEqual(stageWidth * .19);
          expect(tail.width).toBeLessThanOrEqual(stageWidth * .40);
          expect(tail.length).toBeLessThanOrEqual(430);
          expect(tail.x).toBeGreaterThan(0);
          expect(tail.x).toBeLessThan(stageWidth);
          expect(tail.y).toBeGreaterThan(0);
          expect(tail.y).toBeLessThan(stageHeight);
          expect(Math.abs(tail.angle)).toBeGreaterThanOrEqual(Math.abs(positions[Math.max(0, rank - 1)]!.angle));
        }
      }
    }
  });

  it("エラー、入力待ち、作業中に反応し、操作中の尾に視線を向ける", () => {
    const idle = slot("idle", 1);
    const running = slot("run", 2);
    const waiting = slot("you", 3);
    const error = slot("err", 4);
    const face = { x: 195, y: 350 };
    const pending = { id: "approval1", session: "3", item: waiting.item, kind: "approval", summary: "保存しますか？" } as const;
    expect(characterState([], [], undefined, undefined, face)).toEqual({ mood: "idle" });
    expect(characterState([idle], tailPositions(1), pending, undefined, face)).toMatchObject({
      mood: "you", expression: "jito", tint: .12,
    });
    expect(characterState([running], tailPositions(1), undefined, undefined, face)).toEqual({
      mood: "idle", look: lookTowards(face, tailPositions(1)[0]!),
    });
    expect(characterState([waiting], tailPositions(1), undefined, undefined, face)).toMatchObject({
      mood: "you", expression: "jito", tint: .12,
    });
    const positions = tailPositions(3);
    const slots = [idle, waiting, error];
    expect(characterState(slots, positions, pending, undefined, face)).toEqual({
      mood: "err", tint: -.22, look: lookTowards(face, positions[2]!),
    });
    expect(characterState(slots, positions, pending, idle.item.key, face).look!.x).toBe(0);
    expect(characterState(slots, positions, pending, waiting.item.key, face).look!.x).toBeLessThan(0);
    expect(characterState(slots, positions, pending, error.item.key, face).look!.x).toBeGreaterThan(0);
  });

  it("前回の姿勢を復元し、初期値・破損値・保存領域なしでは立ち姿を使う", () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (key: string) => storage.get(key), setItem: storage.set.bind(storage) });
    expect(readStance()).toBe("stand");
    saveStance("lie");
    expect(readStance()).toBe("lie");
    saveStance("stand");
    expect(readStance()).toBe("stand");
    for (const key of storage.keys()) storage.set(key, "unknown");
    expect(readStance()).toBe("stand");
    vi.stubGlobal("localStorage", {
      getItem() { throw new Error("storage blocked"); },
      setItem() { throw new Error("storage blocked"); },
    });
    expect(() => saveStance("lie")).not.toThrow();
    expect(readStance()).toBe("stand");
  });

  it("各姿勢の静止画が可逆 WebP として存在する", () => {
    const assets = new URL("../public/kyubi/", import.meta.url);
    for (const stance of stances) expectLosslessWebp(new URL(stanceLayout[stance].image, assets));
  });

  it("キャラの短いタップとキーボードで姿勢を切り替え、なぞりやスクロールを除く", () => {
    const press = createStancePress();
    const start = { pointerId: 1, clientX: 28, clientY: 40, isPrimary: true, button: 0 };
    press.begin(start);
    press.move({ ...start, clientX: 31, clientY: 42 });
    expect(press.activate(1)).toBe(true);

    press.begin(start);
    press.move({ ...start, clientX: 45 });
    press.move(start);
    expect(press.activate(1)).toBe(false);

    press.begin(start);
    press.cancel();
    expect(press.activate(1)).toBe(false);
    expect(press.activate(0)).toBe(true);
  });

  it("姿勢別にしっぽを接続し、視線は顔から見た上下左右に動く", () => {
    const stage = { left: 0, top: 0, width: 460, height: 526 };
    const viewport = stageViewport(stage, 408);
    expect(viewport).toEqual({ left: -35, right: 425, bottom: 408 });
    expect(stagePoint(stage, 0, 408)).toEqual({ x: -35, y: 408 });
    expect(stagePoint(stage, 460, 0)).toEqual({ x: 425, y: 0 });
    const standing = characterLayout(stage, { left: 158, top: 216, width: 144, height: 192 }, "stand", viewport);
    const lying = characterLayout(stage, { left: 185, top: 295, width: 90, height: 113 }, "lie");
    expect(standing.root.x).toBe(stageWidth / 2);
    expect(lying.root.x).toBe(stageWidth / 2);
    expect(standing.root.y).toBeCloseTo(328, 0);
    expect(lying.root.y).toBe(478);
    expect(lookTowards(standing.face, { x: 0, y: -30 })).toEqual({ x: -1, y: -1 });
    expect(lookTowards(lying.face, { x: stageWidth, y: stageHeight }).y).toBeGreaterThan(0);
  });

  it("進捗や確認待ちが変わった時だけ、句読点の休止がある短い口パクを選ぶ", () => {
    const running = slot("run", 1);
    const active = { slots: [running] };
    const progress = { slots: [{ ...running, snippet: "現在の作業、確認中。" }] };
    expect(newProgressCue(undefined, active)?.text).toBe("現在の作業");
    expect(newProgressCue(active, active)).toBeUndefined();
    expect(newProgressCue(active, progress)?.text).toBe("、確認中。");
    expect(newProgressCue(progress, { slots: [slot("err", 1)] })).toBeUndefined();
    const waiting = {
      ...progress, pending: { id: "q1", session: "1", kind: "question", summary: "続けますか？" } as const,
    };
    const question = newProgressCue(progress, waiting)!;
    expect(question.text).toBe("続けますか？");
    expect(newProgressCue(waiting, waiting)).toBeUndefined();
    expect(progressCueIsCurrent(question, waiting)).toBe(true);
    expect(progressCueIsCurrent(question, progress)).toBe(false);
    expect(progressCueIsCurrent(question, { ...waiting, pending: { ...waiting.pending, id: "q2" } })).toBe(false);

    const score = mouthBeats("きょう、ready。");
    expect(score.map(({ opening }) => opening > 0)).toEqual([true, false, true, true, false]);
    expect(mouthAt(score, 70)).toBeGreaterThan(.35);
    expect(mouthAt(score, 165)).toBe(0);
    expect(mouthAt(score, 320)).toBeGreaterThan(.35);
    expect(mouthAt(score, 1250)).toBeUndefined();
    expect(mouthBeats("作業中。".repeat(80)).reduce((sum, beat) => sum + beat.duration, 0)).toBeLessThanOrEqual(1250);
  });

  it("歩行スプライトの可変タイミング、前進量、尾の付け根が一貫している", () => {
    const webp = readFileSync(new URL("../public/kyubi/walk-right.webp", import.meta.url));
    expect(webp.subarray(0, 4).toString("ascii")).toBe("RIFF");
    expect(webp.subarray(8, 12).toString("ascii")).toBe("WEBP");

    const source = new URL("../../design/reviews/kyubi-walk/neon-b1/", import.meta.url);
    const metadataUrl = new URL("posture_metadata.json", source);
    if (existsSync(metadataUrl)) {
      const metadata = JSON.parse(readFileSync(metadataUrl, "utf8")) as {
        frame_size_full: [number, number];
        char_height_full_px: number;
        center_x_full: number;
        ground_y_full: number;
        proposals: { R2b: {
          cycle_ms: number;
          stride_full_px: number;
          sprite_sheet: { cols: number; rows: number; webp: string };
          frames: { t_ms: number; duration_ms: number; x_body_out: number; tail_anchor_out: [number, number] }[];
        } };
      };
      const r2b = metadata.proposals.R2b;
      expect(walkSprite).toMatchObject({
        columns: r2b.sprite_sheet.cols, rows: r2b.sprite_sheet.rows,
        width: metadata.frame_size_full[0], height: metadata.frame_size_full[1],
        characterHeight: metadata.char_height_full_px, center: metadata.center_x_full, ground: metadata.ground_y_full,
        cycleMs: r2b.cycle_ms, stride: r2b.stride_full_px,
      });
      expect(walkSprite.frames).toEqual(r2b.frames.map(({ t_ms, x_body_out, tail_anchor_out }) => [t_ms, x_body_out, ...tail_anchor_out]));
      expect(webp.equals(readFileSync(new URL(r2b.sprite_sheet.webp, source)))).toBe(true);
    }

    const firstX = walkSprite.frames[0]![1];
    for (let frame = 0; frame < walkSprite.frames.length; frame += 1) {
      const [tMs, xBody] = walkSprite.frames[frame]!;
      const nextT = frame + 1 < walkSprite.frames.length ? walkSprite.frames[frame + 1]![0] : walkSprite.cycleMs;
      const durationMs = nextT - tMs;
      const distance = xBody - firstX;
      expect(sampleWalkCycle(tMs)).toEqual({ frame, distance });
      expect(sampleWalkCycle(tMs + durationMs - .001).frame).toBe(frame);
      const middle = tMs + durationMs / 2;
      const halfway = sampleWalkCycle(middle);
      expect(halfway.distance).toBeGreaterThan(distance);
      expect(walkTimeAtDistance(halfway.distance)).toBeCloseTo(middle, 4);
      const left = (distance - sampleWalkCycle(tMs - .01).distance) / .01;
      const right = (sampleWalkCycle(tMs + .01).distance - distance) / .01;
      expect(left).toBeCloseTo(right, 4);
    }
    expect(sampleWalkCycle(walkSprite.cycleMs)).toEqual({ frame: 0, distance: walkSprite.stride });
    expect(walkTimeAtDistance(walkSprite.stride)).toBe(walkSprite.cycleMs);
    const beforeWrap = walkSprite.stride * 33 - 1e-12;
    expect(sampleWalkCycle(walkTimeAtDistance(beforeWrap)).distance).toBeCloseTo(beforeWrap, 5);
  });

  it("立ち絵と同じ縮尺で、最初と最後のコマの中心と床を揃える", () => {
    const w = 144;
    const h = 192;
    for (const frame of [0, walkSprite.frames.length - 1]) {
      const style = walkSpriteStyle(frame);
      const xScale = parseFloat(style.width) / 100 * w / (walkSprite.width * walkSprite.columns);
      const yScale = parseFloat(style.height) / 100 * h / (walkSprite.height * walkSprite.rows);
      expect(xScale).toBeCloseTo(yScale, 10);
      expect(parseFloat(style.left) / 100 * w + (frame % walkSprite.columns * walkSprite.width + walkSprite.center) * xScale)
        .toBeCloseTo(w / 2, 10);
      expect(parseFloat(style.top) / 100 * h + (Math.floor(frame / walkSprite.columns) * walkSprite.height + walkSprite.ground) * yScale)
        .toBeCloseTo(h * standingFloorRatio, 10);
    }
  });

  it("加速から等速、減速、到着まで足運びと移動位置がつながる", () => {
    const walk = createSideWalk(() => .5);
    const distance = 174;
    const stride = 68;
    walk.frame(60_000, distance, stride, false);
    const first = walk.frame(120, distance, stride, false)!;
    expect(first).toMatchObject({ phase: "walk", offset: 0, spriteFrame: 0 });
    let time = 0;
    const at = (next: number) => {
      const frame = walk.frame(next - time, distance, stride, false)!;
      time = next;
      return frame;
    };
    const step = at(8);
    expect(step.offset).toBeGreaterThan(0);
    expect(step.offset).toBeLessThan(.02);

    for (const boundary of [350, first.travelMs - 350]) {
      const before = at(boundary - .25);
      const middle = at(boundary);
      const after = at(boundary + .25);
      expect(middle.offset - before.offset).toBeGreaterThan(0);
      expect(after.offset - middle.offset).toBeCloseTo(middle.offset - before.offset, 3);
      expect(after.strideCycles * walkSprite.cycleMs - middle.strideCycles * walkSprite.cycleMs).toBeCloseTo(.25, 3);
    }

    const lastStep = at(first.travelMs - .1);
    const arrived = at(first.travelMs + .1);
    expect(arrived).toMatchObject({ phase: "dwell", offset: distance, facing: undefined });
    expect(distance - lastStep.offset).toBeGreaterThan(0);
    expect(distance - lastStep.offset).toBeLessThan(.001);
  });

  it.each([-1, 1] as const)("%s の端から中央を通り過ぎ、反対端にも留まってから中央へ帰る", (side) => {
    const samples = [0, side === -1 ? 0 : .5, .9, 0, 0, 0];
    const walk = createSideWalk(() => samples.shift() ?? 0);
    const distance = 168;
    const stride = 70;
    expect(walk.frame(45_000, distance, stride, false)).toMatchObject({ from: 0, to: side, phase: "anticipate" });
    const poses: WalkPose[] = [];
    for (let n = 0; n < 900; n++) {
      const pose = walk.frame(50, distance, stride, false);
      if (!pose) break;
      poses.push(pose);
    }

    const legs = new Set(poses.filter(({ phase }) => phase === "walk").map(({ from, to }) => `${from}→${to}`));
    expect([...legs]).toEqual([`0→${side}`, `${side}→${-side}`, `${-side}→0`]);
    const firstStepTimes = [0, side, -side].map((edge) =>
      poses.find(({ phase, from, spriteFrame }) => phase === "walk" && from === edge && spriteFrame === 1)!.phaseMs);
    const nextFrameAt = Math.sqrt(2 * 350 * walkSprite.frames[1][0]);
    expect(Math.min(...firstStepTimes)).toBeGreaterThanOrEqual(nextFrameAt);
    expect(Math.max(...firstStepTimes)).toBeLessThan(nextFrameAt + 50);
    expect(Math.max(...firstStepTimes) - Math.min(...firstStepTimes)).toBeLessThan(50);
    for (const edge of [side, -side]) {
      const atEdge = poses.filter(({ phase, to }) => phase === "dwell" && to === edge);
      expect(atEdge.at(-1)?.phaseMs).toBeGreaterThanOrEqual(13_950);
      expect(atEdge.every(({ offset }) => offset === edge * distance)).toBe(true);
    }

    const crossing = poses.filter(({ from, to, phase }) => from === side && to === -side && phase === "walk");
    const middle = crossing.filter(({ offset }) => Math.abs(offset) < 25);
    expect(middle.length).toBeGreaterThan(3);
    expect(middle.some(({ offset }) => offset * side > 0)).toBe(true);
    expect(middle.some(({ offset }) => offset * side < 0)).toBe(true);
    for (const [index, pose] of middle.entries()) {
      expect(pose).toMatchObject({ facing: -side, poseShift: 1, tuck: 1 });
      const sampled = sampleWalkCycle(pose.strideCycles * walkSprite.cycleMs);
      expect(pose.spriteFrame).toBe(sampled.frame);
      expect(Math.abs(pose.offset - side * distance)).toBeCloseTo(sampled.distance * stride / walkSprite.stride);
      if (index > 0) {
        const previous = middle[index - 1]!;
        expect(pose.phaseMs - previous.phaseMs).toBe(50);
        expect((pose.strideCycles - previous.strideCycles) * walkSprite.cycleMs).toBeCloseTo(50);
      }
    }
    expect(poses.at(-1)).toMatchObject({ offset: 0, phase: "settle" });
    expect(walk.frame(74_999, distance, stride, false)).toBeUndefined();
  });
});

type StageUpdate = Parameters<ReturnType<typeof animateStage>["update"]>[0];
type TailDraw = ReturnType<typeof createTailRenderer>["draw"];

function browser(
  reduced = false, initiallyInView = true, stance: Stance = "stand",
  options: {
    initial?: Partial<StageUpdate>; drawTails?: boolean; isUncovered?: () => boolean; width?: number;
    requestWalkSprite?: () => void; ensurePoseImage?: (stance: Stance) => void;
  } = {},
) {
  let nextFrame = 0;
  const frames = new Map<number, FrameRequestCallback>();
  const doc = Object.assign(new EventTarget(), { hidden: false, fonts: new EventTarget() });
  const media = Object.assign(new EventTarget(), { matches: reduced });
  let observeVisibility: IntersectionObserverCallback | undefined;
  const stopObserving = vi.fn();
  class Observer {
    constructor(callback: IntersectionObserverCallback) { observeVisibility = callback; }
    observe() {}
    disconnect = stopObserving;
  }
  const viewport = Object.assign(new EventTarget(), { devicePixelRatio: 1 });
  vi.stubGlobal("window", viewport);
  vi.stubGlobal("document", doc);
  vi.stubGlobal("matchMedia", () => media);
  vi.stubGlobal("IntersectionObserver", Observer);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  const stageBounds = { left: 0, top: 0, width: options.width ?? stageWidth, height: stageHeight };
  const tailCanvas = Object.assign(new EventTarget(), {
    getContext: () => options.drawTails ? {} : null,
    getBoundingClientRect: () => stageBounds,
  });
  const characterBounds = { left: stageBounds.width / 2 - 72, top: 334, width: 144, height: 192 };
  const characterCanvas = Object.assign(new EventTarget(), {
    width: 300, height: 150, getBoundingClientRect: vi.fn(() => characterBounds),
  });
  const showTails = vi.fn();
  const showCharacter = vi.fn();
  const showView = vi.fn<(view: StageView) => void>();
  const stage = animateStage(
    tailCanvas as unknown as HTMLCanvasElement, characterCanvas as unknown as HTMLCanvasElement, showTails, showCharacter,
    options.isUncovered, showView, undefined, undefined, options.requestWalkSprite, options.ensurePoseImage,
  );
  const inView = (isIntersecting: boolean) => {
    observeVisibility?.([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver);
  };
  const update = (params: Partial<StageUpdate> = {}) => {
    stage.update({ stance, slots: [], positions: [], attention: undefined, ...params });
  };
  if (options.drawTails) drawTails.mockReturnValue(true);
  update(options.initial);
  inView(initiallyInView);
  return {
    stage, frames, doc, media, viewport, inView, update, characterCanvas, characterBounds,
    showCharacter, showTails, showView, stopObserving,
    frame(now = 17) {
      const current = [...frames.values()];
      frames.clear();
      for (const callback of current) callback(now);
    },
  };
}

describe("九尾ステージの描画ライフサイクル", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    mount.mockReset();
    drawTails.mockReset();
  });

  it.each([
    { stance: "stand", part: "eye_R_jito_iris" },
    { stance: "lie", part: "lie_body" },
  ] as const)("partUrl が $stance の可逆 WebP のパーツを指す", async ({ stance, part }) => {
    mount.mockResolvedValue({ frame: vi.fn(() => true), dispose: vi.fn() });
    const page = browser(true, true, stance);
    await vi.dynamicImportSettled();
    expect(mount).toHaveBeenCalledOnce();
    const partUrl = mount.mock.lastCall![1].partUrl(part);
    expectLosslessWebp(new URL(`../public${partUrl}`, import.meta.url));
    page.stage.dispose();
  });

  it.each([-1, 1] as const)("静かな待機から端へ歩き、尾を内側に広げ、しばらく留まってから帰る (%s)", async (side) => {
    vi.spyOn(Math, "random").mockReturnValue(side === -1 ? 0 : .5);
    try {
      const rig = { frame: vi.fn(() => true), dispose: vi.fn() };
      mount.mockResolvedValue(rig);
      const positions = tailPositions(9);
      const slots = positions.map((_, index) => slot("idle", index + 1));
      const requestWalkSprite = vi.fn();
      const page = browser(false, true, "stand", {
        initial: { slots, positions },
        drawTails: true,
        width: 460,
        requestWalkSprite,
      });
      await vi.dynamicImportSettled();
      let time = 0;
      const advance = (milliseconds: number) => {
        for (let n = 0; n < milliseconds; n += 50) page.frame(time += 50);
        return page.showView.mock.lastCall?.[0];
      };
      const wait = side === -1 ? 45_000 : 60_000;
      page.frame(0);
      expect(advance(wait - 15_050)?.pose).toBeUndefined();
      expect(requestWalkSprite).not.toHaveBeenCalled();
      expect(advance(50)?.pose).toBeUndefined();
      expect(requestWalkSprite).toHaveBeenCalledOnce();
      page.stage.walkImageReady(true);
      expect(advance(14_950)?.pose).toBeUndefined();
      expect(advance(50)?.pose).toMatchObject({ offset: 0, facing: undefined, phase: "anticipate", tuck: 0 });
      expect((advance(100)?.pose?.lookAhead ?? 0) * side).toBeGreaterThan(.8);

      const scale = 192 / walkSprite.characterHeight;
      const firstStep = advance(100)!.pose!;
      expect(firstStep).toMatchObject({ phase: "walk", facing: side });
      expect(firstStep.offset * side).toBeGreaterThan(0);
      expect(firstStep.tuck).toBeGreaterThan(0);
      expect(firstStep.tuck).toBeLessThan(.1);
      const outbound = advance(400)!.pose!;
      expect(outbound.facing).toBe(side);
      expect(outbound.offset * side).toBeGreaterThan(10);
      const outboundSample = sampleWalkCycle(outbound.strideCycles * walkSprite.cycleMs);
      expect(outbound.spriteFrame).toBe(outboundSample.frame);
      expect(outbound.offset * side).toBeCloseTo(outboundSample.distance * scale);
      const [, , hipX, hipY] = walkSprite.frames[outbound.spriteFrame]!;
      const root = drawTails.mock.lastCall?.[2].root;
      expect(root.x).toBeCloseTo(stageWidth / 2 + outbound.offset + side * (hipX - walkSprite.center) * scale);
      expect(root.y).toBeCloseTo(page.characterBounds.top + 192 * standingFloorRatio + (hipY - walkSprite.ground) * scale);

      const distance = 230 - 144 * walkSprite.outerReach - 10;
      const view = advance(outbound.travelMs - outbound.phaseMs + 2200)!;
      expect(view.pose).toMatchObject({ offset: side * distance, facing: undefined, spriteFrame: 0 });
      const tails = drawTails.mock.lastCall?.[8] as readonly SideTail[];
      expect(tails.every(({ end }) => (end.x - stageWidth / 2) * side < distance)).toBe(true);
      expect(tails.filter(({ end }) => (end.x - stageWidth / 2) * side < 0).length).toBeGreaterThan(6);
      expect(tails.map(({ end }) => end.y)).toEqual(tails.map(({ end }) => end.y).sort((a, b) => a - b));

      page.update({ attention: "1", slots, positions });
      expect(advance(24_000)?.pose).toMatchObject({ offset: side * distance, phase: "dwell" });
      page.update({ slots, positions });
      expect(advance(7000)?.pose).toMatchObject({ offset: side * distance, phase: "dwell" });
      let returning = advance(50)?.pose;
      for (let n = 0; n < 260 && !returning?.facing; n++) returning = advance(50)?.pose;
      expect(returning?.facing).toBe(-side);
      const inbound = advance(500)!.pose!;
      const inboundSample = sampleWalkCycle(inbound.strideCycles * walkSprite.cycleMs);
      expect(inbound.spriteFrame).toBe(inboundSample.frame);
      expect(distance - Math.abs(inbound.offset)).toBeCloseTo(inboundSample.distance * scale);
      expect(advance(inbound.travelMs - inbound.phaseMs + 1200)?.pose).toBeUndefined();
      expect(drawTails.mock.lastCall?.[2].root.x).toBe(stageWidth / 2);
      expect(advance(74_000)?.pose).toBeUndefined();
      page.stage.dispose();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it.each([
    { stance: "lie", reduced: false },
    { stance: "stand", reduced: true },
  ] as const)("歩けないときはスプライトを取得しない ($stance, reduced=$reduced)", async ({ stance, reduced }) => {
    const requestWalkSprite = vi.fn();
    mount.mockResolvedValue({ frame: vi.fn(() => true), dispose: vi.fn() });
    const page = browser(reduced, true, stance, { requestWalkSprite });
    await vi.dynamicImportSettled();
    for (let now = 0; now <= 100_000; now += 50) page.frame(now);
    expect(requestWalkSprite).not.toHaveBeenCalled();
    page.stage.dispose();
  });

  it("動きを減らす設定で先読みの時計を止め、元に戻してから残り時間を数える", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      const requestWalkSprite = vi.fn();
      mount.mockResolvedValue({ frame: vi.fn(() => true), dispose: vi.fn() });
      const page = browser(false, true, "stand", { requestWalkSprite });
      await vi.dynamicImportSettled();
      for (let now = 0; now <= 15_000; now += 50) page.frame(now);

      page.media.matches = true;
      page.media.dispatchEvent(new Event("change"));
      await vi.dynamicImportSettled();
      for (let now = 15_050; now <= 65_000; now += 50) page.frame(now);
      expect(requestWalkSprite).not.toHaveBeenCalled();

      page.media.matches = false;
      page.media.dispatchEvent(new Event("change"));
      await vi.dynamicImportSettled();
      for (let now = 65_050; now < 79_950; now += 50) page.frame(now);
      expect(requestWalkSprite).not.toHaveBeenCalled();
      for (let now = 79_950; now <= 80_100; now += 50) page.frame(now);
      expect(requestWalkSprite).toHaveBeenCalledOnce();
      page.stage.dispose();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("WebGL も尾もないときは画像待ちをタイマーで数え、読み込みが遅れたら準備後に一歩目へ進む", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      mount.mockRejectedValue(new Error("WebGL unavailable"));
      const requestWalkSprite = vi.fn();
      const page = browser(false, true, "stand", { requestWalkSprite });
      await vi.dynamicImportSettled();
      page.frame(0);
      expect(page.frames.size).toBe(0);
      vi.advanceTimersByTime(29_999);
      expect(requestWalkSprite).not.toHaveBeenCalled();
      expect(page.frames.size).toBe(0);

      vi.advanceTimersByTime(1);
      page.frame(30_000);
      expect(requestWalkSprite).toHaveBeenCalledOnce();
      expect(page.showView.mock.lastCall?.[0].pose).toBeUndefined();
      expect(page.frames.size).toBe(0);

      vi.advanceTimersByTime(20_000);
      page.frame(50_000);
      expect(page.showView.mock.lastCall?.[0].pose).toBeUndefined();
      expect(page.frames.size).toBe(0);

      page.stage.walkImageReady(true);
      page.frame(50_016);
      expect(page.showView.mock.lastCall?.[0].pose).toMatchObject({ phase: "anticipate", offset: 0 });
      expect(requestWalkSprite).toHaveBeenCalledOnce();
      page.stage.dispose();
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it("先読み前に WebGL が失われても、静止画で待機を続けてスプライトを取得する", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      mount.mockResolvedValue({ frame: vi.fn(() => true), dispose: vi.fn() });
      const requestWalkSprite = vi.fn();
      const page = browser(false, true, "stand", { requestWalkSprite });
      await vi.dynamicImportSettled();
      page.frame(0);
      page.characterCanvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
      expect(page.showCharacter).toHaveBeenLastCalledWith(false);
      expect(page.frames.size).toBe(0);

      vi.advanceTimersByTime(30_000);
      page.frame(30_000);
      expect(requestWalkSprite).toHaveBeenCalledOnce();
      expect(page.showView.mock.lastCall?.[0].pose).toBeUndefined();
      page.stage.dispose();
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it("歩行画像の失敗後は静止画を保ち、接続復帰で1回だけ読み直す", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      mount.mockRejectedValue(new Error("WebGL unavailable"));
      const requestWalkSprite = vi.fn();
      const page = browser(false, true, "stand", { requestWalkSprite });
      await vi.dynamicImportSettled();
      page.frame(0);
      vi.advanceTimersByTime(30_000);
      page.frame(30_000);

      page.stage.walkImageReady(false);
      page.frame(30_016);
      vi.advanceTimersByTime(45_000);
      expect(requestWalkSprite).toHaveBeenCalledOnce();
      expect(page.frames.size).toBe(0);
      expect(page.showView.mock.lastCall?.[0].pose).toBeUndefined();

      page.viewport.dispatchEvent(new Event("online"));
      page.frame(75_016);
      page.viewport.dispatchEvent(new Event("online"));
      page.frame(75_032);
      expect(requestWalkSprite).toHaveBeenCalledTimes(2);
      expect(page.showView.mock.lastCall?.[0].pose).toBeUndefined();
      page.stage.dispose();
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it("静止画のまま背景タブと動き軽減を切り替えても、先読みの待機を二重に進めない", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      mount.mockRejectedValue(new Error("WebGL unavailable"));
      const requestWalkSprite = vi.fn();
      const page = browser(false, true, "stand", { requestWalkSprite });
      await vi.dynamicImportSettled();
      page.frame(0);
      vi.advanceTimersByTime(10_000);
      page.doc.hidden = true;
      page.doc.dispatchEvent(new Event("visibilitychange"));
      vi.advanceTimersByTime(40_000);

      page.media.matches = true;
      page.media.dispatchEvent(new Event("change"));
      page.doc.hidden = false;
      page.doc.dispatchEvent(new Event("visibilitychange"));
      await vi.dynamicImportSettled();
      page.frame(50_000);
      vi.advanceTimersByTime(40_000);
      expect(requestWalkSprite).not.toHaveBeenCalled();

      page.media.matches = false;
      page.media.dispatchEvent(new Event("change"));
      page.frame(90_000);
      vi.advanceTimersByTime(19_999);
      expect(page.frames.size).toBe(0);
      expect(requestWalkSprite).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      page.frame(110_000);
      expect(requestWalkSprite).toHaveBeenCalledOnce();
      page.stage.dispose();
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it("静止画で操作直後に画面をリサイズしても、操作後の待機を数え直さない", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      mount.mockRejectedValue(new Error("WebGL unavailable"));
      const requestWalkSprite = vi.fn();
      const page = browser(false, true, "stand", { requestWalkSprite });
      await vi.dynamicImportSettled();
      page.frame(0);
      vi.advanceTimersByTime(1_000);
      page.stage.point(100, 100);
      page.frame(1_000);
      vi.advanceTimersByTime(500);
      page.viewport.dispatchEvent(new Event("resize"));
      page.frame(1_500);
      vi.advanceTimersByTime(1_000);
      page.frame(2_500);

      vi.advanceTimersByTime(28_999);
      expect(requestWalkSprite).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      page.frame(31_500);
      expect(requestWalkSprite).toHaveBeenCalledOnce();
      page.stage.dispose();
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it("静止画の歩行待ちはモーダルで覆われている間だけ止まる", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      mount.mockRejectedValue(new Error("WebGL unavailable"));
      let uncovered = true;
      const requestWalkSprite = vi.fn();
      const page = browser(false, true, "stand", { isUncovered: () => uncovered, requestWalkSprite });
      await vi.dynamicImportSettled();
      page.frame(0);
      vi.advanceTimersByTime(10_000);

      uncovered = false;
      page.stage.syncCoverage();
      page.frame(10_000);
      vi.advanceTimersByTime(10_000);
      expect(page.frames.size).toBe(0);

      uncovered = true;
      page.stage.syncCoverage();
      page.frame(20_000);
      vi.advanceTimersByTime(19_999);
      expect(page.frames.size).toBe(0);
      expect(requestWalkSprite).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      page.frame(40_000);
      expect(requestWalkSprite).toHaveBeenCalledOnce();
      page.stage.dispose();
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it.each(["画面外", "背景タブ", "ページ復元"] as const)("%sでターンを止め、復帰時は同じ腰と尾の座標から再開する", async (surface) => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      mount.mockResolvedValue({ frame: vi.fn(() => true), dispose: vi.fn() });
      const positions = tailPositions(2);
      const page = browser(false, true, "stand", {
        initial: { slots: [slot("idle", 1), slot("run", 2)], positions },
        drawTails: true,
      });
      const drawn = () => drawTails.mock.lastCall as Parameters<TailDraw>;
      const currentPose = () => page.showView.mock.lastCall?.[0].pose;
      const setVisible = (visible: boolean) => {
        if (surface === "画面外") page.inView(visible);
        else {
          page.doc.hidden = !visible;
          if (visible && surface === "ページ復元") {
            page.viewport.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
          } else {
            page.doc.dispatchEvent(new Event("visibilitychange"));
          }
        }
      };
      await vi.dynamicImportSettled();
      page.stage.walkImageReady(true);

      let time = 0;
      for (; time < 67_000; time += 50) {
        page.frame(time);
        const pose = currentPose();
        if (pose?.from === -1 && pose.phase === "walk" && pose.phaseMs >= 400) break;
      }
      const before = currentPose()!;
      expect(before).toMatchObject({ from: -1, to: 0, phase: "walk", facing: 1 });
      expect(before.offset).toBeLessThan(0);
      const [, tailPositionsBefore, layoutBefore, , elapsedBefore, , , , curvesBefore] = drawn();

      setVisible(false);
      expect(page.frames.size).toBe(0);
      expect(currentPose()).toBe(before);
      page.frame(time += 12_000);
      expect(drawn()[4]).toBe(elapsedBefore);

      setVisible(true);
      page.frame(time += 50);
      expect(currentPose()).toEqual(before);
      const [, tailPositionsAfter, layoutAfter, , elapsedAfter, , , reveal, curvesAfter] = drawn();
      expect(layoutAfter).toEqual(layoutBefore);
      expect(tailPositionsAfter).toEqual(tailPositionsBefore);
      expect(curvesAfter).toEqual(curvesBefore);
      expect(elapsedAfter).toBe(elapsedBefore);
      expect(reveal).toBeUndefined();

      page.frame(time += 50);
      expect(currentPose()?.phaseMs).toBe(before.phaseMs + 50);
      expect(drawn()[8]).not.toEqual(curvesBefore);

      page.media.matches = true;
      page.media.dispatchEvent(new Event("change"));
      expect(currentPose()).toBeUndefined();
      page.stage.dispose();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("一歩目の前に触れると、同じ尾の形のまま出発を取り消す", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      mount.mockResolvedValue({ frame: vi.fn(() => true), dispose: vi.fn() });
      const positions = tailPositions(2);
      const page = browser(false, true, "stand", {
        initial: { slots: [slot("idle", 1), slot("idle", 2)], positions },
        drawTails: true,
      });
      await vi.dynamicImportSettled();
      page.stage.walkImageReady(true);
      for (let n = 0; n <= 902; n++) page.frame(n * 50);
      const currentPose = () => page.showView.mock.lastCall?.[0].pose;
      const before = currentPose()!;
      expect(before).toMatchObject({ phase: "anticipate", tuck: 0, offset: 0, facing: undefined });
      const beforePositions = page.showView.mock.lastCall![0].positions;

      page.stage.point(200, 300);
      page.frame(45_150);
      expect(currentPose()).toBeUndefined();
      const afterPositions = page.showView.mock.lastCall![0].positions;
      for (const [index, { x, y, ...tail }] of afterPositions.entries()) {
        const { x: beforeX, y: beforeY, ...beforeTail } = beforePositions[index]!;
        expect(tail).toEqual(beforeTail);
        expect(x).toBeCloseTo(beforeX);
        expect(y).toBeCloseTo(beforeY);
      }
      page.stage.clearPoint();
      for (let now = 45_200; now <= 47_000; now += 50) page.frame(now);
      expect(currentPose()).toBeUndefined();
      page.stage.dispose();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("静止画だけのステージでもシートを閉じると、開く前の位置から散歩を再開する", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    try {
      mount.mockRejectedValue(new Error("WebGL unavailable"));
      let uncovered = false;
      const page = browser(false, true, "stand", { isUncovered: () => uncovered });
      await vi.dynamicImportSettled();
      page.stage.walkImageReady(true);
      page.frame(0);
      expect(page.frames.size).toBe(0);

      uncovered = true;
      page.stage.reveal("dismiss");
      for (let n = 1; n <= 920; n++) page.frame(n * 50);
      const currentPose = () => page.showView.mock.lastCall?.[0].pose;
      const before = currentPose()!;
      expect(before.facing).toBe(-1);
      expect(before.offset).toBeLessThan(0);

      uncovered = false;
      page.frame(46_050);
      expect(currentPose()).toBe(before);
      expect(page.frames.size).toBe(0);

      uncovered = true;
      page.stage.reveal("dismiss");
      page.frame(59_000);
      expect(currentPose()?.facing).toBe(-1);
      expect(currentPose()?.offset).toBeLessThan(before.offset);
      page.stage.dispose();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("右ドラッグの最初のフレームから追従し、ゆっくり引いた後も同じ揺れのまま戻る", async () => {
    const rig = { frame: vi.fn(() => true), dispose: vi.fn() };
    mount.mockResolvedValue(rig);
    const initial = { slots: [slot("idle", 1)], positions: tailPositions(1) };
    const page = browser(false, true, "stand", { initial, drawTails: true });
    await vi.dynamicImportSettled();
    const sway = () => (drawTails.mock.lastCall as Parameters<TailDraw> | undefined)?.[7];
    page.frame(10);
    expect(sway()).toBeUndefined();

    page.stage.reveal(.04);
    page.frame(26);
    expect(sway()).toBeGreaterThan(0);
    page.stage.reveal(.8);
    page.frame(590);
    const fromDrag = sway()!;
    expect(fromDrag).toBeGreaterThan(.08);
    page.frame(1100);
    expect(sway()).toBe(fromDrag);

    page.stage.reveal("dismiss");
    page.frame(1116);
    expect(sway()).toBe(fromDrag);
    page.stage.reveal("dismiss");
    page.frame(1132);
    expect(sway()).toBeGreaterThan(fromDrag);
    for (let now = 1148; now <= 1660; now += 16) page.frame(now);
    expect(sway()).toBeUndefined();
    expect(mount).toHaveBeenCalledOnce();
    page.stage.dispose();
  });

  it("取消時は途中の形から戻り、次にボタンで閉じた時は次のフレームですぐ揺れる", async () => {
    mount.mockResolvedValue({ frame: vi.fn(() => true), dispose: vi.fn() });
    const initial = { slots: [slot("idle", 1)], positions: tailPositions(1) };
    const page = browser(false, true, "stand", { initial, drawTails: true });
    await vi.dynamicImportSettled();
    const sway = () => (drawTails.mock.lastCall as Parameters<TailDraw> | undefined)?.[7];
    page.frame(10);
    page.stage.reveal(.1);
    page.frame(26);
    const fromDrag = sway()!;
    page.stage.reveal("cancel");
    page.frame(42);
    expect(sway()).toBe(fromDrag);
    page.frame(58);
    expect(sway()).toBeGreaterThan(fromDrag);
    for (let now = 74; now <= 650; now += 16) page.frame(now);
    expect(sway()).toBeUndefined();
    page.stage.reveal("dismiss");
    page.frame(666);
    expect(sway()).toBe(0);
    page.stage.dispose();
  });

  it("タブに復帰した最初のフレームで、一覧が見えて動きを減らす設定がオフの場合に揺れる", async () => {
    mount.mockResolvedValue({ frame: vi.fn(() => true), dispose: vi.fn() });
    const initial = { slots: [slot("idle", 1)], positions: tailPositions(1) };
    let isUncovered = false;
    const page = browser(false, true, "stand", { initial, drawTails: true, isUncovered: () => isUncovered });
    await vi.dynamicImportSettled();
    const sway = () => (drawTails.mock.lastCall as Parameters<TailDraw> | undefined)?.[7];
    const visibility = (hidden: boolean) => {
      page.doc.hidden = hidden;
      page.doc.dispatchEvent(new Event("visibilitychange"));
    };
    page.frame(10);
    visibility(true);
    page.stage.reveal("dismiss");
    visibility(false);
    page.frame(500);
    expect(sway()).toBeUndefined();

    isUncovered = true;
    visibility(true);
    visibility(false);
    page.frame(1200);
    expect(sway()).toBe(0);
    page.media.matches = true;
    page.media.dispatchEvent(new Event("change"));
    visibility(true);
    visibility(false);
    page.stage.reveal(.9);
    await vi.dynamicImportSettled();
    page.frame(2000);
    expect(sway()).toBeUndefined();
    expect(page.frames.size).toBe(0);
    page.stage.dispose();
  });

  it.each(["stand", "lie"] as const)("ピン留めした尾に両姿勢の視線を向け、一度だけ反応する (%s)", async (stance) => {
    const rig = { frame: vi.fn<(now: number, state: State) => boolean>(() => true), dispose: vi.fn() };
    mount.mockResolvedValueOnce(rig);
    const first = slot("idle", 1);
    const pinned = slot("idle", 2);
    const positions = tailPositions(2, stance);
    const initial = { slots: [pinned, first], positions, pinCue: { key: pinned.item.key } };
    const page = browser(false, true, stance, { initial, drawTails: true });
    await vi.dynamicImportSettled();
    page.frame(10);
    const flick = () => (drawTails.mock.lastCall as Parameters<TailDraw> | undefined)?.[6];
    expect(flick()).toBeUndefined();
    expect(rig.frame.mock.lastCall?.[1].look).toBeUndefined();

    const cue = { key: pinned.item.key };
    const current = { slots: [first, pinned], positions, pinCue: cue };
    page.update(current);
    page.frame(24);
    const bounds = { left: 0, top: 0, width: stageWidth, height: stageHeight };
    const { face } = characterLayout(bounds, page.characterBounds, stance);
    const drawnPositions = page.showView.mock.lastCall![0].positions;
    expect(flick()).toEqual({ key: pinned.item.key, seconds: 0 });
    expect(rig.frame.mock.lastCall?.[1].look).toEqual(lookTowards(face, drawnPositions[1]!));

    page.update({ ...current, attention: first.item.key });
    page.frame(150);
    expect(rig.frame.mock.lastCall?.[1].look).toEqual(lookTowards(face, drawnPositions[0]!));
    expect(flick()).toEqual({ key: pinned.item.key, seconds: .126 });
    page.stage.point(300, 290);
    page.frame(180);
    expect(rig.frame.mock.lastCall?.[1].look).toEqual(lookTowards(face, { x: 300, y: 290 }));
    page.stage.clearPoint();

    page.update(current);
    page.frame(600);
    expect(flick()).toBeUndefined();
    expect(rig.frame.mock.lastCall?.[1].look).toBeUndefined();
    page.update({ ...current, pinCue: { key: pinned.item.key } });
    page.frame(616);
    expect(flick()).toEqual({ key: pinned.item.key, seconds: 0 });
    page.stage.dispose();
  });

  it("尾がないピン、非表示や省モーションでのピンを後から再生しない", async () => {
    const rig = { frame: vi.fn(() => true), dispose: vi.fn() };
    mount.mockResolvedValue(rig);
    const target = slot("idle", 1);
    const pinCue = () => ({ key: target.item.key });
    const current = { slots: [target], positions: tailPositions(1) };
    const page = browser(false, true, "stand", { initial: current, drawTails: true });
    await vi.dynamicImportSettled();
    page.frame(10);
    const missing = pinCue();
    page.update({ pinCue: missing });
    page.update({ ...current, pinCue: missing });
    page.frame(20);
    expect(drawTails.mock.lastCall?.[6]).toBeUndefined();

    page.update({ ...current, pinCue: pinCue() });
    page.frame(30);
    expect(drawTails.mock.lastCall?.[6]).toBeDefined();
    page.inView(false);
    page.inView(true);
    page.frame(40);
    expect(drawTails.mock.lastCall?.[6]).toBeUndefined();

    page.doc.hidden = true;
    page.doc.dispatchEvent(new Event("visibilitychange"));
    page.update({ ...current, pinCue: pinCue() });
    page.doc.hidden = false;
    page.doc.dispatchEvent(new Event("visibilitychange"));
    page.frame(50);
    expect(drawTails.mock.lastCall?.[6]).toBeUndefined();

    page.media.matches = true;
    page.media.dispatchEvent(new Event("change"));
    page.update({ ...current, pinCue: pinCue() });
    await vi.dynamicImportSettled();
    page.frame(60);
    expect(drawTails.mock.lastCall?.[6]).toBeUndefined();
    page.media.matches = false;
    page.media.dispatchEvent(new Event("change"));
    await vi.dynamicImportSettled();
    page.frame(70);
    expect(drawTails.mock.lastCall?.[6]).toBeUndefined();
    page.stage.dispose();
  });

  it("画面外と背景タブでは描画を止め、戻ったときに再開し、撤去時に解放する", async () => {
    const rig = { frame: vi.fn(() => true), dispose: vi.fn() };
    mount.mockResolvedValue(rig);
    const page = browser(false, false);
    expect(page.frames.size).toBe(0);
    expect(mount).not.toHaveBeenCalled();
    page.inView(true);
    await vi.dynamicImportSettled();
    page.frame();
    expect(rig.frame).toHaveBeenCalledWith(17, { mood: "idle" });
    expect(page.showCharacter).toHaveBeenLastCalledWith(true);
    expect(page.frames.size).toBe(1);

    page.doc.hidden = true;
    page.doc.dispatchEvent(new Event("visibilitychange"));
    expect(page.frames.size).toBe(0);
    page.doc.hidden = false;
    page.doc.dispatchEvent(new Event("visibilitychange"));
    page.frame(34);
    expect(rig.frame).toHaveBeenCalledTimes(2);
    page.inView(false);
    expect(page.frames.size).toBe(0);
    page.stage.dispose();
    expect(page.stopObserving).toHaveBeenCalledOnce();
    expect(rig.dispose).toHaveBeenCalledOnce();
  });

  it("動きを減らす設定の変更を反映し、状態変更時だけ描き直す", async () => {
    const animated = { frame: vi.fn(() => true), dispose: vi.fn() };
    const still = { frame: vi.fn(() => true), dispose: vi.fn() };
    mount.mockResolvedValueOnce(animated).mockResolvedValueOnce(still);
    const page = browser();
    await vi.dynamicImportSettled();
    page.frame();
    page.media.matches = true;
    page.media.dispatchEvent(new Event("change"));
    await vi.dynamicImportSettled();
    expect(animated.dispose).toHaveBeenCalledOnce();
    expect(mount.mock.lastCall?.[1]).toMatchObject({ reducedMotion: true });
    expect(mount.mock.lastCall?.[1].partUrl("eye_R_jito_iris")).toBe("/kyubi/model/parts/eye_R_jito_iris.webp");
    page.frame();
    expect(still.frame).toHaveBeenCalledOnce();
    expect(page.frames.size).toBe(0);
    page.update({ slots: [slot("err", 1)], positions: tailPositions(1) });
    page.frame(34);
    expect(still.frame).toHaveBeenLastCalledWith(34, expect.objectContaining({ mood: "err", tint: -.22 }));
    expect(page.frames.size).toBe(0);
    page.stage.dispose();
  });

  it("WebGL が失われた間は静止画に戻し、復旧時に描き直す", async () => {
    const rig = { frame: vi.fn(() => true), dispose: vi.fn() };
    mount.mockResolvedValue(rig);
    const page = browser(true);
    await vi.dynamicImportSettled();
    page.frame();
    const lost = new Event("webglcontextlost", { cancelable: true });
    page.characterCanvas.dispatchEvent(lost);
    expect(lost.defaultPrevented).toBe(true);
    expect(page.showCharacter).toHaveBeenLastCalledWith(false);
    expect(page.frames.size).toBe(0);
    page.characterCanvas.dispatchEvent(new Event("webglcontextrestored"));
    page.frame(34);
    expect(page.showCharacter).toHaveBeenLastCalledWith(true);
    page.stage.dispose();
  });

  it("再接続・タブ復帰・WebGL 喪失で現在の姿勢の静止画を確保する", async () => {
    mount.mockResolvedValue({ frame: vi.fn(() => true), dispose: vi.fn() });
    const ensurePoseImage = vi.fn();
    const page = browser(true, true, "stand", { ensurePoseImage });
    await vi.dynamicImportSettled();
    ensurePoseImage.mockClear();

    page.viewport.dispatchEvent(new Event("online"));
    expect(ensurePoseImage).toHaveBeenCalledExactlyOnceWith("stand");

    page.update({ stance: "lie" });
    await vi.dynamicImportSettled();
    ensurePoseImage.mockClear();
    page.doc.hidden = true;
    page.doc.dispatchEvent(new Event("visibilitychange"));
    page.viewport.dispatchEvent(new Event("online"));
    expect(ensurePoseImage).not.toHaveBeenCalled();
    page.doc.hidden = false;
    page.doc.dispatchEvent(new Event("visibilitychange"));
    expect(ensurePoseImage).toHaveBeenCalledExactlyOnceWith("lie");

    ensurePoseImage.mockClear();
    page.characterCanvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    expect(ensurePoseImage).toHaveBeenCalledExactlyOnceWith("lie");
    page.stage.dispose();
  });

  it("パーツの読み込みが失敗したリグを再接続時に読み直し、描画へ戻す", async () => {
    const rig = { frame: vi.fn(() => true), dispose: vi.fn() };
    mount.mockRejectedValueOnce(new Error("Part image unavailable")).mockResolvedValueOnce(rig);
    const page = browser();
    await vi.dynamicImportSettled();
    page.frame();
    expect(mount).toHaveBeenCalledOnce();
    expect(page.showCharacter).not.toHaveBeenCalledWith(true);

    page.viewport.dispatchEvent(new Event("online"));
    page.viewport.dispatchEvent(new Event("online"));
    await vi.dynamicImportSettled();
    page.frame(34);
    expect(mount).toHaveBeenCalledTimes(2);
    expect(page.showCharacter).toHaveBeenLastCalledWith(true);
    page.stage.dispose();
  });

  it("WebGL を作れなくても静止画への切り替えを保ち、繰り返し試行しない", async () => {
    mount.mockRejectedValue(new Error("WebGL unavailable"));
    const page = browser();
    await vi.dynamicImportSettled();
    page.frame();
    page.update({ slots: [slot("you", 1)], positions: tailPositions(1) });
    page.frame(34);
    page.update({ stance: "lie" });
    await vi.dynamicImportSettled();
    page.frame(51);
    page.update({ stance: "stand" });
    page.frame(68);
    expect(page.showCharacter).not.toHaveBeenCalledWith(true);
    expect(page.frames.size).toBe(0);
    expect(mount.mock.calls.map(([, options]) => options.stance)).toEqual(["stand", "lie"]);
    page.viewport.dispatchEvent(new Event("online"));
    page.viewport.dispatchEvent(new Event("online"));
    await vi.dynamicImportSettled();
    page.frame(85);
    page.frame(102);
    expect(mount.mock.calls.map(([, options]) => options.stance)).toEqual(["stand", "lie", "stand"]);
    expect(page.frames.size).toBe(0);
    page.stage.dispose();
  });

  it("読み込み途中に撤去されたとき、後から返った描画ハンドルを解放する", async () => {
    const rig = { frame: vi.fn(() => true), dispose: vi.fn() };
    let resolveMount!: (mounted: typeof rig) => void;
    const pending = new Promise<typeof rig>((resolve) => { resolveMount = resolve; });
    mount.mockReturnValue(pending);
    const page = browser();
    await vi.dynamicImportSettled();
    page.stage.dispose();
    resolveMount(rig);
    await pending;
    expect(rig.dispose).toHaveBeenCalledOnce();
    expect(page.frames.size).toBe(0);
  });

  it("描画後の撤去では、姿勢切り替えを処理中でも表示状態を通知しない", async () => {
    const rig = { frame: vi.fn(() => true), dispose: vi.fn() };
    mount.mockResolvedValue(rig);
    const page = browser();
    await vi.dynamicImportSettled();
    page.frame();
    expect(page.showCharacter).toHaveBeenLastCalledWith(true);
    page.showCharacter.mockClear();
    page.update({ stance: "lie" });
    page.stage.dispose();
    await vi.dynamicImportSettled();
    expect(rig.dispose).toHaveBeenCalledOnce();
    expect(page.showCharacter).not.toHaveBeenCalled();
    expect(page.frames.size).toBe(0);
  });

  it("姿勢を続けて変更した時、旧姿勢の読み込みが遅くても選択した姿勢を描く", async () => {
    const standing = { frame: vi.fn(() => true), dispose: vi.fn() };
    const lying = { frame: vi.fn(() => true), dispose: vi.fn() };
    let finish!: (mounted: typeof standing) => void;
    mount.mockReturnValueOnce(new Promise<typeof standing>((resolve) => { finish = resolve; })).mockResolvedValueOnce(lying);
    const page = browser();
    await vi.dynamicImportSettled();
    page.update({ stance: "lie" });
    page.update({ stance: "stand" });
    page.update({ stance: "lie" });
    finish(standing);
    await vi.waitFor(() => expect(mount).toHaveBeenCalledTimes(2));
    expect(standing.dispose).toHaveBeenCalledOnce();
    expect(mount.mock.lastCall?.[1]).toMatchObject({ stance: "lie" });
    page.frame();
    expect(lying.frame).toHaveBeenCalledOnce();
    expect(standing.frame).not.toHaveBeenCalled();
    expect(page.showCharacter).toHaveBeenLastCalledWith(true);
    page.stage.dispose();
  });

  it("読み込み途中の WebGL 喪失では復旧を待ち、現在の姿勢で読み直す", async () => {
    const obsolete = { frame: vi.fn(() => true), dispose: vi.fn() };
    const recovered = { frame: vi.fn(() => true), dispose: vi.fn() };
    let finish!: (mounted: typeof obsolete) => void;
    mount.mockReturnValueOnce(new Promise<typeof obsolete>((resolve) => { finish = resolve; })).mockResolvedValueOnce(recovered);
    const page = browser(false, true, "lie");
    await vi.dynamicImportSettled();
    page.characterCanvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    finish(obsolete);
    await vi.waitFor(() => expect(obsolete.dispose).toHaveBeenCalledOnce());
    page.frame();
    expect(mount).toHaveBeenCalledOnce();
    expect(page.showCharacter).not.toHaveBeenCalledWith(true);
    page.characterCanvas.dispatchEvent(new Event("webglcontextrestored"));
    await vi.dynamicImportSettled();
    page.frame(34);
    expect(mount.mock.lastCall?.[1]).toMatchObject({ stance: "lie" });
    expect(recovered.frame).toHaveBeenCalledOnce();
    expect(page.showCharacter).toHaveBeenLastCalledWith(true);
    page.stage.dispose();
  });

  it("キャラ用バッファは表示の大きさで更新し、DPRと元絵のサイズで上限を設ける", async () => {
    mount.mockResolvedValue({ frame: vi.fn(() => true), dispose: vi.fn() });
    const page = browser();
    await vi.dynamicImportSettled();
    page.frame();
    expect(page.characterCanvas).toMatchObject({ width: 288, height: 384 });
    page.frame(34);
    expect(page.characterCanvas.getBoundingClientRect).toHaveBeenCalledOnce();

    page.viewport.devicePixelRatio = 4;
    page.viewport.dispatchEvent(new Event("resize"));
    page.frame(51);
    expect(page.characterCanvas).toMatchObject({ width: 432, height: 576 });

    Object.assign(page.characterBounds, { width: 90, height: 114 });
    page.update({ stance: "lie" });
    page.frame(68);
    expect(page.characterCanvas).toMatchObject({ width: 270, height: 342 });

    Object.assign(page.characterBounds, { width: 800, height: 1000 });
    page.viewport.dispatchEvent(new Event("resize"));
    page.frame(85);
    expect(page.characterCanvas).toMatchObject({ width: 748, height: 943 });
    page.stage.dispose();
  });

  it("作業中セッションのスニペット更新だけでは無音の口パクを繰り返さない", async () => {
    const rig = { frame: vi.fn<(now: number, state: State) => boolean>(() => true), dispose: vi.fn() };
    mount.mockResolvedValueOnce(rig);
    const page = browser();
    await vi.dynamicImportSettled();
    const first = slot("run", 1);
    page.update({ slots: [first], positions: tailPositions(1) });
    page.frame(10);
    page.update({ slots: [{ ...first, snippet: "ファイルを確認中…" }], positions: tailPositions(1) });
    page.frame(75);
    expect(rig.frame.mock.lastCall?.[1].mouthOpen).toBeUndefined();
    page.update({ slots: [{ ...first, snippet: "テストを実行中… 12s" }], positions: tailPositions(1) });
    page.frame(150);
    expect(rig.frame.mock.lastCall?.[1].mouthOpen).toBeUndefined();
    page.stage.dispose();
  });

  it("両姿勢で XY の視線と発話キューの口パクを描き、元の表情に戻る", async () => {
    for (const stance of ["stand", "lie"] as const) {
      const rig = { frame: vi.fn<(now: number, state: State) => boolean>(() => true), dispose: vi.fn() };
      mount.mockResolvedValueOnce(rig);
      const page = browser(false, true, stance);
      await vi.dynamicImportSettled();
      page.stage.point(300, 475);
      page.frame(10);
      expect(rig.frame).toHaveBeenLastCalledWith(10, {
        mood: "idle", look: { x: expect.any(Number), y: expect.any(Number) },
      });
      const look = rig.frame.mock.lastCall?.[1].look;
      expect(look?.x).toBeGreaterThan(0);
      expect(look?.y).toBeGreaterThan(0);
      page.stage.clearPoint();
      page.frame(26);
      expect(rig.frame).toHaveBeenLastCalledWith(26, { mood: "idle" });

      page.update({
        slots: [slot("run", 1)], positions: tailPositions(1),
        voiceCue: { seq: 1, text: "現在の作業、確認中。", hasAudio: false },
      });
      page.frame(42);
      page.frame(110);
      expect(rig.frame.mock.lastCall?.[1].mouthOpen).toBeGreaterThan(.35);

      page.frame(1450);
      page.frame(2800);
      expect(rig.frame.mock.lastCall?.[1].mouthOpen).toBeUndefined();
      expect(rig.frame.mock.lastCall?.[1].expression).toBeUndefined();
      expect(rig.frame.mock.lastCall?.[1].tint).toBeUndefined();
      page.stage.dispose();
    }
  });
});
