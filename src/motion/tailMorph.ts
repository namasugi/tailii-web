import { orbitWind } from "../kyubi/tailGeometry";
import type { SheetMorph, SheetParts } from "./sheetMorph";
import { motionAllowed } from "./spring";
import type { TailOrigin, TailPoint } from "./tailOrigin";

// 尻尾から会話を開く・尻尾へ閉じる動き。尻尾の付け根は、最後まで九尾の後ろから離さない。
//
// 開く: 尻尾が振る向きと逆へ、奥へ引いてためる → 付け根を軸に一周する。
//       輪は奥へ傾いているので、上を通るあいだは九尾の後ろで小さく、下を通るあいだは手前で大きく写る。
//       尻尾が通ったところから会話が現れ、一周したところで会話が尻尾を覆う。
// 閉じる: 逆回りで一周して画面を戻し、元の位置へ帰る。行き過ぎて、揺れて収まる。
//
// 尻尾そのものは九尾の舞台が描く（kyubi/drawTails.ts）。付け根側は舞台の中で九尾の後ろに、
// 手前へ出た部分は会話の画面より上の層の canvas に描く。ここでは、会話の画面を
// 「尻尾が通った範囲」で切り抜くことだけを受け持つ。

type Box = Pick<DOMRectReadOnly, "left" | "top" | "right" | "bottom">;

/** 尻尾がためている時間。押した返事は尻尾が先に返すので、会話の画面はこのぶん遅れて動き出す。 */
export const tailBraceMs = 120;
const spinMs = 620;
const returnMs = 480;
const frameCount = 36;
const arcPoints = 22;

const smooth = (value: number) => {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
};

/**
 * 尻尾の外形のコマ（付け根の左 → 毛先 → 付け根の右、奇数個）から、会話の画面の切り抜きのコマを作る。
 * 切り抜きは、振り始めの尻尾の後ろの縁から、いまの尻尾まで（尻尾が通った向きの範囲）。
 * front は、コマごとに尻尾が会話の画面より前へ出ているか。前にいるあいだは縁を尻尾の下へ隠し、
 * 後ろ（九尾の後ろ）にいるあいだは、尻尾を覆わないよう縁を尻尾の後ろの縁の外に置く。
 * 終わり際は縁が尻尾を追い越して、会話が尻尾を覆う。
 * どのコマも点の数が同じなので、コマからコマへそのまま動かせる。最後のコマはシートの四隅まで届く。
 */
export function sweepFrames(
  outlines: readonly (readonly TailPoint[])[], swing: 1 | -1, sheet: Box, front: readonly boolean[] = [],
): TailPoint[][] {
  const start = outlines[0]!;
  const half = (start.length - 1) / 2;
  const root = { x: (start[0]!.x + start.at(-1)!.x) / 2, y: (start[0]!.y + start.at(-1)!.y) / 2 };
  const full = 1.08 * Math.max(
    Math.hypot(sheet.left - root.x, sheet.top - root.y), Math.hypot(sheet.right - root.x, sheet.top - root.y),
    Math.hypot(sheet.left - root.x, sheet.bottom - root.y), Math.hypot(sheet.right - root.x, sheet.bottom - root.y),
  );
  // 時計回りなら右の縁が前、左の縁が後ろ。どちらも付け根 → 毛先の順にそろえる。
  const sides = (outline: readonly TailPoint[]) => {
    const left = outline.slice(0, half);
    const right = outline.slice(half + 1).reverse();
    return swing > 0 ? { trail: left, lead: right } : { trail: right, lead: left };
  };
  const last = outlines.length - 1;
  const startTrail = sides(start).trail;
  const startTip = start[half]!;
  const startAngle = Math.atan2(startTip.x - root.x, root.y - startTip.y);
  // 前にいるか後ろにいるかの切り替わりを、前後 2 コマにならして急に動かさない。
  const ahead = outlines.map((_, frame) => {
    let sum = 0;
    for (let offset = -2; offset <= 2; offset++) sum += front[Math.max(0, Math.min(last, frame + offset))] ? 1 : 0;
    return sum / 5;
  });
  const frames: TailPoint[][] = [];
  let swept = 0;
  let previousAngle = startAngle;
  outlines.forEach((outline, frame) => {
    const progress = last ? frame / last : 1;
    const tip = outline[half]!;
    const { trail, lead } = sides(outline);
    const raw = Math.atan2(tip.x - root.x, root.y - tip.y);
    // 毛先が付け根のまわりを回った角度。逆へ引いたぶんや、行き過ぎて戻るぶんは数えず、通った範囲だけを広げる。
    let delta = (raw - previousAngle) * swing;
    delta -= 2 * Math.PI * Math.round(delta / (2 * Math.PI));
    previousAngle = raw;
    swept = Math.min(2 * Math.PI, Math.max(swept, swept + delta));
    // 通った向きは、画面の端まで会話にする。
    const arc: TailPoint[] = [];
    for (let index = 1; index <= arcPoints; index++) {
      const angle = startAngle + swing * swept * index / (arcPoints + 1);
      arc.push({ x: root.x + Math.sin(angle) * full, y: root.y - Math.cos(angle) * full });
    }
    const beyond = (from: TailPoint) => {
      const distance = Math.hypot(from.x - root.x, from.y - root.y) || 1;
      return distance >= full ? from : { x: root.x + (from.x - root.x) * full / distance, y: root.y + (from.y - root.y) * full / distance };
    };
    const inside = (-.12 + .47 * ahead[frame]!) * smooth(progress / .08) + 1.3 * smooth((progress - .8) / .2);
    const edge = trail.map((point, index) => ({
      x: point.x + (lead[index]!.x - point.x) * inside,
      y: point.y + (lead[index]!.y - point.y) * inside,
    }));
    // 毛先から先は、付け根から見た毛先の向きへ画面の端まで延ばす。振り始めは前後の線が重なり、どこも会話にならない。
    frames.push([...startTrail, startTip, beyond(startTip), ...arc, beyond(tip), tip, ...edge.reverse()]);
  });
  return frames;
}

export function polygonPath(points: readonly TailPoint[], sheet: Pick<Box, "left" | "top">): string {
  const round = (value: number) => Math.round(value * 10) / 10;
  return `polygon(${points.map(({ x, y }) => `${round(x - sheet.left)}px ${round(y - sheet.top)}px`).join(", ")})`;
}

const hidden = "polygon(0px 0px, 0px 0px, 0px 0px)";

function keyframes(frames: readonly TailPoint[][], sheet: Box, reverse: boolean): Keyframe[] {
  const ordered = reverse ? [...frames].reverse() : frames;
  return ordered.map(points => ({ clipPath: polygonPath(points, sheet), easing: "linear" }));
}

/**
 * 手前へ出た尻尾を描く canvas を、会話の画面より上の層に置く。
 * 上の層へ置けない環境では undefined を返し、呼び出し側は尻尾の動きを使わない。
 */
function mountFront(sheet: DOMRectReadOnly): HTMLCanvasElement | undefined {
  const canvas = document.createElement("canvas");
  if (typeof canvas.showPopover !== "function") return;
  canvas.className = "tail-swing-front";
  canvas.setAttribute("popover", "manual");
  canvas.setAttribute("aria-hidden", "true");
  canvas.style.left = `${sheet.left}px`;
  canvas.style.top = `${sheet.top}px`;
  canvas.style.width = `${sheet.width}px`;
  canvas.style.height = `${sheet.height}px`;
  document.body.append(canvas);
  try {
    canvas.showPopover();
  } catch {
    canvas.remove();
    return;
  }
  return canvas;
}

function frontBounds(dialog: HTMLElement, sheet: DOMRectReadOnly): DOMRectReadOnly {
  // 2 列では手前の尻尾を両方の列に描く。会話の切り抜きは右列のまま。
  return dialog.hasAttribute("data-in-pane")
    ? dialog.closest(".app-shell")?.getBoundingClientRect() ?? sheet
    : sheet;
}

export function playTailMorph(parts: SheetParts, tail: TailOrigin, direction: "enter" | "exit"): SheetMorph | undefined {
  if (!motionAllowed() || typeof parts.dialog.animate !== "function" || !tail.has()) return;
  if (typeof HTMLElement === "undefined" || typeof HTMLElement.prototype.showPopover !== "function") return;
  return direction === "enter" ? enterFromTail(parts.dialog, tail) : exitToTail(parts.dialog, tail);
}

function enterFromTail(dialog: HTMLElement, tail: TailOrigin): SheetMorph {
  let front: HTMLCanvasElement | undefined;
  let lead: Animation | undefined;
  let settled = false;
  let reversing = false;
  let release!: () => void;
  const done = new Promise<void>((resolve) => { release = resolve; });
  let releaseFront!: () => void;
  const frontDone = new Promise<void>((resolve) => { releaseFront = resolve; });
  // ためのあいだは会話の画面を見せない。押した返事は、舞台の尻尾が返す。
  dialog.style.clipPath = hidden;

  const settle = () => {
    if (settled) return;
    settled = true;
    window.clearTimeout(timer);
    dialog.style.removeProperty("clip-path");
    release();
  };
  const removeFront = () => {
    front?.remove();
    front = undefined;
    releaseFront();
  };

  const launch = () => {
    timer = undefined;
    const sheet = dialog.getBoundingClientRect();
    const plan = sheet.width > 0 ? tail.plan(frameCount, orbitWind) : undefined;
    front = plan && mountFront(frontBounds(dialog, sheet));
    if (!plan || !front || !tail.swing({ direction: 1, wind: orbitWind, duration: spinMs, canvas: front, onEnd: removeFront })) {
      // 尻尾が見えなくなっていたら、そのまま開いた姿にする。
      removeFront();
      tail.rest();
      settle();
      return;
    }
    dialog.style.removeProperty("clip-path");
    lead = dialog.animate(keyframes(sweepFrames(plan.outlines, plan.swing, sheet, plan.front), sheet, false), { duration: spinMs, fill: "none" });
    void Promise.allSettled([lead.finished, frontDone]).then(() => { if (!reversing) settle(); });
  };
  let timer: number | undefined = window.setTimeout(launch, tailBraceMs);

  return {
    done,
    kind: "tail",
    duration: tailBraceMs + spinMs,
    finish() {
      if (settled) return;
      try {
        if (reversing) lead?.finish();
        else lead?.cancel();
      } catch { /* すでに終わっている */ }
      tail.rest();
      removeFront();
      settle();
    },
    reverse() {
      if (settled || reversing) return;
      if (timer !== undefined) {
        // まだためている途中。会話の画面は見えていないので、尻尾だけ戻す。
        reversing = true;
        window.clearTimeout(timer);
        timer = undefined;
        tail.rest();
        return { closed: Promise.resolve(), duration: 0 };
      }
      if (!lead || lead.playState !== "running") return;
      const remaining = tail.reverse();
      if (remaining === undefined) return;
      reversing = true;
      try {
        lead.effect?.updateTiming({ fill: "both" });
        lead.reverse();
      } catch { /* すでに終わっている */ }
      const closed = Promise.allSettled([lead.finished, frontDone]).then(() => {});
      return { closed, duration: remaining };
    },
  };
}

function exitToTail(dialog: HTMLElement, tail: TailOrigin): SheetMorph | undefined {
  const sheet = dialog.getBoundingClientRect();
  const plan = sheet.width > 0 ? tail.plan(frameCount, 0) : undefined;
  if (!plan) return;
  let front = mountFront(frontBounds(dialog, sheet));
  if (!front) return;
  let releaseFront!: () => void;
  const frontDone = new Promise<void>((resolve) => { releaseFront = resolve; });
  const removeFront = () => {
    front?.remove();
    front = undefined;
    releaseFront();
  };
  // 逆回りで一周して画面を戻す。帰ってきた尻尾は、舞台が行き過ぎて揺れて収める。
  if (!tail.swing({ direction: -1, wind: 0, duration: returnMs, canvas: front, onEnd: removeFront })) {
    removeFront();
    return;
  }
  const lead = dialog.animate(keyframes(sweepFrames(plan.outlines, plan.swing, sheet, plan.front), sheet, true), { duration: returnMs, fill: "forwards" });
  let settled = false;
  let release!: () => void;
  const done = new Promise<void>((resolve) => { release = resolve; });
  const settle = () => {
    if (settled) return;
    settled = true;
    release();
  };
  // 切り抜きと前景の絵が両方終わるまでは、切り替え時に後始末できるようにする。
  void Promise.allSettled([lead.finished, frontDone]).then(settle);
  return {
    done,
    kind: "tail",
    duration: returnMs,
    finish() {
      if (settled) return;
      try { lead.finish(); } catch { /* すでに終わっている */ }
      tail.rest();
      removeFront();
      settle();
    },
    reverse: () => undefined,
  };
}
