import type { KyubiTailSlot } from "../domain/sessionFilters";
import type { RemotePendingKind, RemotePendingSnapshotItem } from "../protocol/messages";
import type { State } from "./kyubi-rig.mjs";

export const stageWidth = 390;
export const designHeaderHeight = 44;
export const stageHeight = 570 - designHeaderHeight;
export const standingHipY = .583;

export const stances = ["stand", "lie"] as const;
export type Stance = typeof stances[number];

export const stanceLayout = {
  stand: {
    image: "standing.webp", width: 864, height: 1152,
    face: { x: .5, y: .266 }, tailRootY: 489 - designHeaderHeight,
  },
  lie: {
    image: "lying.webp", width: 748, height: 943,
    face: { x: .5, y: .542 }, tailRootY: 522 - designHeaderHeight,
  },
} satisfies Record<Stance, {
  image: string;
  width: number;
  height: number;
  face: StagePoint;
  tailRootY: number;
}>;

const stanceKey = "tailii.web.kyubi-stance";

export function readStance(): Stance {
  try { return globalThis.localStorage?.getItem(stanceKey) === "lie" ? "lie" : "stand"; }
  catch { return "stand"; }
}

export function saveStance(stance: Stance): void {
  try { globalThis.localStorage?.setItem(stanceKey, stance); }
  catch { /* 保存領域を使えなくても、画面の姿勢は切り替えられる。 */ }
}

export interface StagePoint {
  x: number;
  y: number;
}

export interface StageViewport {
  left: number;
  right: number;
  bottom: number;
  top?: number;
}

export interface TailPosition extends StagePoint {
  fanIndex: number;
  angle: number;
  length: number;
  width: number;
}

export interface StagePending extends RemotePendingSnapshotItem {
  kind: RemotePendingKind;
  item?: { key: string };
}

type Bounds = Pick<DOMRectReadOnly, "left" | "top" | "width" | "height">;

export function stageViewport(stage: Bounds, floor = stage.top + stage.height, visibleTop?: number): StageViewport {
  const margin = stage.height ? Math.max(0, (stage.width / stage.height * stageHeight - stageWidth) / 2) : 0;
  return {
    left: -margin,
    right: stageWidth + margin,
    bottom: stage.height ? Math.min(stageHeight, (floor - stage.top) * stageHeight / stage.height) : stageHeight,
    ...(visibleTop !== undefined && stage.height > 0
      ? { top: Math.max(0, (visibleTop - stage.top) * stageHeight / stage.height) }
      : {}),
  };
}

export function stagePoint(
  bounds: Bounds, clientX: number, clientY: number, { left, right } = stageViewport(bounds),
): StagePoint | undefined {
  if (!bounds.width || !bounds.height) return;
  return {
    x: left + (clientX - bounds.left) / bounds.width * (right - left),
    y: (clientY - bounds.top) / bounds.height * stageHeight,
  };
}

export function characterLayout(
  stage: Bounds, character: Bounds, stance: Stance, viewport = stageViewport(stage), offset = 0,
) {
  const { face, tailRootY } = stanceLayout[stance];
  const facePosition = stagePoint(
    stage, character.left + face.x * character.width, character.top + face.y * character.height, viewport,
  );
  const hip = stance === "stand" && character.height > 0 ? stagePoint(
    stage, character.left + character.width / 2, character.top + character.height * standingHipY, viewport,
  ) : undefined;
  return {
    face: facePosition ? { x: facePosition.x - offset, y: facePosition.y } : { x: stageWidth / 2, y: stageHeight * .73 },
    root: { x: hip ? hip.x - offset : stageWidth / 2, y: hip?.y ?? tailRootY },
  };
}

export function standingTailPositions(
  positions: readonly TailPosition[], root: StagePoint,
  { left, right, top = 0, bottom }: StageViewport = { left: 0, right: stageWidth, bottom: stageHeight },
): TailPosition[] {
  const count = positions.length;
  const halfSpan = Math.max(0, Math.min(root.x - left, right - root.x));
  const outerRise = count === 2 ? .78 : Math.max(.35, .62 - (count - 3) * .055);
  const belowHip = Math.max(0, bottom - root.y);
  return positions.map((position) => {
    const rank = count === 1 ? 0 : 2 * position.fanIndex / (count - 1) - 1;
    const distanceFromCenter = Math.abs(rank) ** (count >= 5 ? .84 : 1);
    const width = Math.min(position.width * (count > 2 ? .91 : 1), halfSpan * .68, 20 + belowHip * 1.55);
    const rise = Math.max(0, root.y - top - Math.max(16, width * .26));
    // 外ほど低く伸ばし、毛のふくらみと揺れの分を左右に残す。
    const reach = Math.max(0, Math.min(334, halfSpan - 15 - width * .31));
    const dx = reach * Math.sign(rank) * distanceFromCenter;
    const dy = Math.max(Math.abs(dx) * .23, rise * (1 - (1 - outerRise) * distanceFromCenter ** 1.8));
    const angle = Math.atan2(dx, dy);
    const length = Math.hypot(dx, dy);
    // 本数が多いと中央寄りの尾は中腹が隠れるため、操作位置を毛先側へずらす。
    const crowded = rank !== 0 && Math.abs(rank) < (count >= 7 ? 1 : .65) && count >= 5;
    return {
      ...position,
      angle, length, width,
      x: root.x + dx * (crowded ? .82 : .78) + (crowded ? Math.sign(rank) * dy * .053 : 0),
      y: root.y - dy * (crowded ? .88 : .78),
    };
  });
}

export function lookTowards(face: StagePoint, target: StagePoint): StagePoint {
  const clamp = (axis: number) => Math.max(-1, Math.min(1, axis));
  return {
    x: clamp((target.x - face.x) / (stageWidth * .44)),
    y: clamp((target.y - face.y) / (stageHeight * .55)),
  };
}

export function tailPositions(count: number, stance: Stance = "stand"): TailPosition[] {
  const rootY = stanceLayout[stance].tailRootY;
  const spread = Math.min(140, 18 * (count - 1) + 8) * Math.PI / 180;
  const width = Math.max(stageWidth * .19, Math.min(stageWidth * .40, stageWidth * (.44 - (count - 1) * .036)));
  return Array.from({ length: count }, (_, index) => {
    const angle = count === 1 ? 0 : spread * (2 * index - count + 1) / (2 * (count - 1));
    const cosine = Math.cos(angle);
    const sine = Math.sin(angle);
    const length = Math.min(
      430,
      width * (3.8 + 1.6 * cosine) * (count > 3 && index % 2 ? .86 : 1),
      (rootY - (60 - designHeaderHeight) - width * .25) / Math.max(.2, cosine),
      (189 - width * .45) / Math.max(.12, Math.abs(sine)),
    );
    return { fanIndex: index, angle, length, width, x: stageWidth / 2 + sine * length * .78, y: rootY - cosine * length * .78 };
  }).sort((a, b) => Math.abs(2 * a.fanIndex - (count - 1)) - Math.abs(2 * b.fanIndex - (count - 1)));
}

export function characterState(
  slots: readonly KyubiTailSlot[],
  positions: readonly TailPosition[],
  pending: StagePending | undefined,
  attention: string | undefined,
  face: StagePoint,
): State {
  const error = slots.findIndex((slot) => slot.state === "err");
  const waiting = slots.findIndex((slot) => slot.state === "you");
  const running = slots.findIndex((slot) => slot.state === "run");
  const pendingIndex = pending?.item ? slots.findIndex((slot) => slot.item.key === pending.item?.key) : -1;
  const reaction: State = error >= 0 ? { mood: "err", tint: -.22 }
    : pending || waiting >= 0 ? { mood: "you", expression: "jito", tint: .12 } : { mood: "idle" };
  const pointed = attention === undefined ? -1 : slots.findIndex((slot) => slot.item.key === attention);
  const target = [pointed, error, pendingIndex, waiting, running].find((index) => index >= 0);
  const position = target === undefined ? undefined : positions[target];
  if (position) reaction.look = lookTowards(face, position);
  return reaction;
}
