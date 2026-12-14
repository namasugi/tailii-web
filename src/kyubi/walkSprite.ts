// 歩行スプライト（public/kyubi/walk-right.webp）のフレーム定義。
export const walkSprite = {
  columns: 4,
  rows: 5,
  width: 384,
  height: 432,
  characterHeight: 360,
  center: 192,
  ground: 408,
  cycleMs: 960,
  stride: 122.55,
  // 正面姿勢の指先までの距離を、要素の幅で割った比率。
  outerReach: .274,
  // 各コマの開始時刻、前進座標、スカート後ろの尾の付け根 (x, y)。
  frames: [
    [0, -0.394, 160.4, 261.11],
    [40, 5.537, 161.38, 264.7],
    [70, 9.921, 161.63, 264.29],
    [100, 14.155, 161.57, 262.03],
    [150, 20.726, 162.09, 259.76],
    [210, 27.763, 162.08, 259.06],
    [280, 35.314, 161.16, 259.16],
    [340, 42.015, 160.38, 259.71],
    [390, 48.21, 160.21, 260.89],
    [440, 55.057, 160.42, 261.51],
    [480, 60.882, 160.97, 262.53],
    [520, 66.813, 161.84, 265.77],
    [550, 71.197, 161.96, 265.07],
    [580, 75.432, 161.75, 262.48],
    [630, 82.003, 162.03, 259.61],
    [690, 89.04, 161.76, 258.23],
    [760, 96.591, 160.61, 257.71],
    [820, 103.292, 159.71, 257.95],
    [870, 109.487, 159.51, 259.09],
    [920, 116.334, 159.76, 259.85],
  ],
} as const;

export const standingFloorRatio = .992;

// 立ち絵の要素は 3:4。素材はアスペクト比を保ち、地面と中心を揃えて切り出す。
export function walkSpriteStyle(frame: number) {
  const { columns, rows, width, height, characterHeight, center, ground } = walkSprite;
  const horizontal = (100 * 4 / 3) / characterHeight;
  const vertical = 100 / characterHeight;
  return {
    left: 50 - (frame % columns * width + center) * horizontal + "%",
    top: standingFloorRatio * 100 - (Math.floor(frame / columns) * height + ground) * vertical + "%",
    width: columns * width * horizontal + "%",
    height: rows * height * vertical + "%",
  };
}

const { cycleMs, frames, stride } = walkSprite;
const timeKeys = [...frames.map(([ms]) => ms), cycleMs];
const origin = frames[0][1];
const distanceKeys = [...frames.map(([, x]) => x - origin), stride];
const sectionSpeeds = frames.map((_, i) => (distanceKeys[i + 1]! - distanceKeys[i]!) / (timeKeys[i + 1]! - timeKeys[i]!));
// 両側の速度の調和平均で、位置の行き過ぎを抑えながらコマ境界を滑らかに通る。
const cornerSpeeds = sectionSpeeds.map((next, i) => {
  const before = sectionSpeeds[(i + frames.length - 1) % frames.length]!;
  return 2 * before * next / (before + next);
});

function distanceBetweenKeys(index: number, t: number) {
  const start = distanceKeys[index]!;
  const end = distanceKeys[index + 1]!;
  const duration = timeKeys[index + 1]! - timeKeys[index]!;
  const before = cornerSpeeds[index]!;
  const after = cornerSpeeds[(index + 1) % frames.length]!;
  return start + (end - start) * t * t * (3 - 2 * t)
    + duration * t * (1 - t) * ((1 - t) * before - t * after);
}

export function sampleWalkCycle(time: number) {
  const completed = Math.floor(time / cycleMs);
  const local = time - completed * cycleMs;
  const frame = timeKeys.findIndex((key) => key > local) - 1;
  const start = timeKeys[frame]!;
  const t = (local - start) / (timeKeys[frame + 1]! - start);
  return { frame, distance: completed * stride + distanceBetweenKeys(frame, t) };
}

// 指定の位置で着地するため、あらかじめ区間を最後まで進む歩行時計の時刻を求める。
export function walkTimeAtDistance(distance: number) {
  const local = distance % stride;
  const completed = Math.round((distance - local) / stride);
  const frame = distanceKeys.findIndex((key) => key > local) - 1;
  const start = timeKeys[frame]!;
  if (local === distanceKeys[frame]) return completed * cycleMs + start;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 24; i++) {
    const middle = (low + high) / 2;
    if (distanceBetweenKeys(frame, middle) < local) low = middle;
    else high = middle;
  }
  return completed * cycleMs + start + (timeKeys[frame + 1]! - start) * (low + high) / 2;
}
