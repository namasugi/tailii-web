import type { KyubiTailSlot } from "../domain/sessionFilters";
import type { SideTail } from "./sideWalk";
import { stageWidth, type StagePoint, type StageViewport, type TailPosition } from "./stageLayout";

type TailState = KyubiTailSlot["state"];

const segments = 18;
const tufts = 7;
const tuftSpan = (.95 - .07) / tufts;
const speeds = { run: 70, you: 24, idle: 6, err: 0 };

// Anticipation, quick inward curl, and a smaller rebound travel along the spine.
const pinFlick = [[0, 0], [.066, -.22], [.166, 1], [.307, -.28], [.475, 0]] as const;
const pinTipDelay = .09;
export const pinFlickDurationSeconds = pinFlick.at(-1)![0] + pinTipDelay;
export const revealSwayDurationSeconds = .52;

function pinBendAt(time: number): number {
  if (time <= 0) return 0;
  for (let index = 1; index < pinFlick.length; index++) {
    const [end, target] = pinFlick[index]!;
    if (time >= end) continue;
    const [start, from] = pinFlick[index - 1]!;
    const t = (time - start) / (end - start);
    return from + (target - from) * t * t * (3 - 2 * t);
  }
  return 0;
}

export function tailRandom(index: number) {
  const value = Math.sin(index * 127.1 + 311.7) * 43758.5453;
  return value - Math.floor(value);
}

function profile(u: number) {
  if (u < .62) {
    const s = (u / .62) ** 1.25;
    return .16 + .84 * (s * s * (3 - 2 * s));
  }
  return Math.cos((u - .62) / .38 * Math.PI / 2) ** .55;
}

const spineProfile = Array.from({ length: segments + 1 }, (_, index) => {
  const u = index / segments;
  return {
    width: profile(u),
    bend: .26 * Math.sin(u * 2.6 + .3) - .08 - .42 * u ** 3,
    wave: .05 + .40 * u ** 1.3,
    beckon: .95 * u ** 2.2,
    idle: .06 * u,
    bristle: .045 * u,
    offset: u * 10,
    pinBend: .02 + .31 * u ** 1.5,
    pinDelay: pinTipDelay * u,
    revealBend: u ** 1.8,
  };
});

const styles = Array.from({ length: 9 }, (_, index) => {
  const seed = index * 7.3 + 1;
  const fur = (side: number) => Array.from({ length: tufts }, (_, j) => {
    const r1 = tailRandom(seed + j * 3.1 + (side > 0 ? 0 : 50));
    const r2 = tailRandom(seed + j * 5.7 + 20 + (side > 0 ? 0 : 50));
    const end = Math.min(.97, .07 + tuftSpan * (j + 1 + (side > 0 ? 0 : -.45) + (r1 - .5) * .3));
    const envelope = .5 + .5 * Math.min(1, end / .4) + .1 * Math.max(0, (end - .6) / .4);
    const spike = (n: number) => tailRandom(seed * 1.7 + j * 12.9 + n * 4.1 + (side > 0 ? 0 : 77));
    const first = end - tuftSpan + tuftSpan * (.22 + .22 * spike(1));
    const second = end - tuftSpan + tuftSpan * (.68 + .24 * spike(2));
    return {
      end, first, second,
      height: .5 * (.13 + .08 * r2) * envelope,
      lean: .30 + .45 * Math.max(0, (end - .45) / .55),
      firstLength: 1 + 6.5 * spike(3) ** 2.2,
      secondLength: 1.4 + 7.5 * spike(4) ** 2.2,
      firstLean: (first - .5) * .9 + (spike(5) - .5) * 1.2,
      secondLean: (second - .5) * .9 + (spike(6) - .5) * 1.2,
      flickerSeed: j * 9.1 + side * 3 + seed,
    };
  });
  return { seed, letteringOffset: tailRandom(index) * 400, bend: .8 + .5 * tailRandom(index + 31), left: fur(-1), right: fur(1) };
});

interface SpinePoint extends StagePoint {
  angle: number;
  halfWidth: number;
  dx: number;
  dy: number;
}

export function createTailMotion(index: number, state: TailState) {
  return {
    index, state, angle: 0, direction: -1, width: 0, length: 0, rootY: 0,
    wave: 0, beckon: 0, idle: 0, bristle: state === "err" ? 1 : 0, velocity: 0,
    speed: 0, cell: 0, initialPhase: 0, letteringPhase: 0, logY: tailRandom(index + 9) * 100,
    errorAt: -Infinity, still: false, sideBlend: 0, sweep: 0, sideRoot: { x: 0, y: 0 },
    spine: Array.from({ length: segments + 1 }, (): SpinePoint => (
      { x: 0, y: 0, angle: 0, halfWidth: 0, dx: 0, dy: 0 }
    )),
  };
}

export type TailMotion = ReturnType<typeof createTailMotion>;

export function stepTail(
  tail: TailMotion, index: number, state: TailState, position: TailPosition, root: StagePoint,
  time: number, dt: number, still: boolean, pinSeconds?: number, revealSeconds?: number, sideTail?: SideTail,
) {
  const { angle, width, length } = position;
  const settlingIntoRest = tail.sideBlend > 0 && tail.sideBlend < .08;
  const consecutive = !still && !tail.still && tail.length > 0 && tail.index === index
    && (sideTail !== undefined || settlingIntoRest || (tail.length === length && tail.angle === angle && tail.rootY === root.y));
  const gain = still ? 1 : .09;
  const bristle = state === "err" ? 1 : 0;
  const geometryTime = still ? 0 : time;
  const { seed, bend, letteringOffset } = styles[index]!;
  const direction = angle < -.01 ? -1 : angle > .01 ? 1 : index % 2 ? 1 : -1;
  tail.index = index;
  tail.angle = angle;
  tail.direction = direction;
  tail.width = width;
  tail.length = length;
  tail.rootY = root.y;
  tail.still = still;
  const cell = Math.max(1, width * .60);
  tail.initialPhase = letteringOffset / cell;
  if (!tail.cell) tail.letteringPhase = tail.initialPhase;
  tail.cell = cell;
  tail.wave += ((state === "run" ? 1 : 0) - tail.wave) * gain;
  tail.beckon += ((state === "you" ? 1 : 0) - tail.beckon) * gain;
  tail.idle += ((state === "idle" ? 1 : 0) - tail.idle) * gain;
  // The spring overshoots when the fur rises or settles.
  if (still) {
    tail.bristle = bristle;
    tail.velocity = 0;
  } else {
    tail.velocity += (320 * (bristle - tail.bristle) - 16 * tail.velocity) * dt;
    tail.bristle += tail.velocity * dt;
    tail.speed += (speeds[state] - tail.speed) * gain;
    // 文字の間隔が形に合わせて伸び縮みしても、今までに進んだ文字数は保つ。
    tail.letteringPhase += tail.speed * dt / cell;
    tail.logY += (state === "run" ? 26 : state === "err" ? 90 : 0) * dt;
  }
  if (state === "err" && tail.state !== "err") tail.errorAt = still ? -Infinity : time;
  tail.state = state;

  const spike = Math.max(0, Math.min(1, tail.bristle));
  const curvature = direction * bend * (1 - .8 * spike);
  const waveTime = geometryTime * 6.6 + seed;
  const beckon = tail.beckon * (.5 - .5 * Math.cos(geometryTime * 2.6 + seed)) * -direction;
  const beckonLean = tail.beckon * .05 * Math.sin(geometryTime * 1.3);
  const idle = tail.idle * Math.sin(geometryTime * .8 + seed);
  const halfWidth = width / 2 * (1 + .1 * tail.beckon);
  const baseLength = sideTail?.baseLength ?? length;
  const dl = baseLength / segments;
  const sideBlend = still ? 0 : sideTail?.blend ?? 0;
  tail.sideBlend = sideBlend;
  tail.sweep = still ? 0 : sideTail?.sweep ?? 0;
  const bodyFollow = still ? 0 : Math.max(sideBlend, sideTail?.bodyFollow ?? 0);
  const lagLimit = bodyFollow > 0 ? Math.min(7, width * .10) : Infinity;
  const limitLag = (velocity: number) => Math.max(-lagLimit, Math.min(lagLimit, velocity));
  const { sideRoot } = tail;
  const follow = consecutive && bodyFollow > 0 ? 1 - Math.exp(-dt / .055) : 1;
  sideRoot.x += (root.x - sideRoot.x) * follow;
  sideRoot.y += (root.y - sideRoot.y) * follow;
  const followX = Math.max(-11, Math.min(11, sideRoot.x - root.x));
  const followY = Math.max(-11, Math.min(11, sideRoot.y - root.y));
  const lagGain = 1 - bodyFollow * Math.exp(-dt / .04);
  const flicking = !still && pinSeconds !== undefined && pinSeconds < pinFlickDurationSeconds;
  // Start with the tips already in motion and stagger the rebound across the fan.
  const reveal = !still && revealSeconds !== undefined && revealSeconds < revealSwayDurationSeconds
    ? .24 * Math.sin(revealSeconds * 13 + .4 + index * .05) * (1 - revealSeconds / revealSwayDurationSeconds) ** 2
    : 0;
  let { x, y } = root;
  for (let i = 0; i <= segments; i++) {
    const segment = spineProfile[i]!;
    const point = tail.spine[i]!;
    const a = angle + curvature * segment.bend
      + tail.wave * segment.wave * Math.sin(waveTime - segment.offset)
      + beckon * segment.beckon + beckonLean + idle * segment.idle
      + spike * segment.bristle * Math.sin(geometryTime * 43 + i * 1.7)
      + direction * reveal * segment.revealBend
      - (flicking ? direction * segment.pinBend * pinBendAt(pinSeconds - segment.pinDelay) : 0);
    let px = x;
    let py = y;
    if (sideTail && sideBlend > 0) {
      const { control1, control2, end } = sideTail;
      const u = i / segments;
      const v = 1 - u;
      const phase = geometryTime * 2.6 + seed + u * 6;
      const sway = (1.4 + tail.wave * 3) * Math.min(1, width / 45);
      const ripple = sideTail.wave + Math.sin(phase) * sway + Math.abs(beckon) * 7 + reveal * 28
        - (flicking ? 16 * pinBendAt(pinSeconds - segment.pinDelay) : 0);
      const sideX = root.x * v ** 3 + 3 * v * v * u * control1.x + 3 * v * u * u * control2.x + u ** 3 * end.x;
      const sideY = root.y * v ** 3 + 3 * v * v * u * control1.y + 3 * v * u * u * control2.y + u ** 3 * end.y + ripple * u * u;
      if (sideBlend === 1) {
        px = sideX;
        py = sideY;
      } else if (i > 0) {
        // 立ち姿との間では腰を軸に回し、中腹から順に曲がって毛先が追いつく。
        const lag = 1 + u * .78;
        const follow = sideTail.settling ? 1 - (1 - sideBlend) ** lag : sideBlend ** lag;
        const turn = follow + (sideTail.stemBlend - sideBlend) * (1 - u) ** 3;
        const fromX = px - root.x;
        const fromY = root.y - py;
        const toX = sideX - root.x;
        const toY = root.y - sideY;
        const angle = Math.atan2(fromX, fromY) * (1 - turn) + Math.atan2(toX, toY) * turn;
        const radius = Math.hypot(fromX, fromY) * (1 - turn) + Math.hypot(toX, toY) * turn;
        px = root.x + Math.sin(angle) * radius;
        py = root.y - Math.cos(angle) * radius;
      }
      px += followX * u * u * bodyFollow;
      py += followY * u * u * bodyFollow;
    }
    point.dx = consecutive ? point.dx + (limitLag(px - point.x) - point.dx) * lagGain : 0;
    point.dy = consecutive ? point.dy + (limitLag(py - point.y) - point.dy) * lagGain : 0;
    point.x = px;
    point.y = py;
    point.angle = a;
    point.halfWidth = halfWidth * segment.width;
    x += Math.sin(a) * dl;
    y -= Math.cos(a) * dl;
  }
  if (sideBlend > 0) {
    // 毛と文字は、曲がり終えた各節の接線を使う。
    for (let i = 0; i <= segments; i++) {
      const point = tail.spine[i]!;
      const before = tail.spine[Math.max(0, i - 1)]!;
      const after = tail.spine[Math.min(segments, i + 1)]!;
      const tangent = Math.atan2(after.x - before.x, before.y - after.y);
      const change = tangent - point.angle;
      const aligned = point.angle + Math.atan2(Math.sin(change), Math.cos(change)) * Math.min(1, 12 * sideBlend);
      const previous = i > 0 ? before.angle : aligned;
      const difference = aligned - previous;
      point.angle = previous + Math.atan2(Math.sin(difference), Math.cos(difference));
    }
  }
}

function point(): StagePoint {
  return { x: 0, y: 0 };
}

export function tailSample() {
  return { ...point(), halfWidth: 0, nx: 0, ny: 0, dx: 0, dy: 0 };
}

export function sampleTail(tail: TailMotion, progress: number, sample: ReturnType<typeof tailSample>) {
  const position = Math.max(0, Math.min(segments - .001, progress * segments));
  const index = Math.floor(position);
  const fraction = position - index;
  const from = tail.spine[index]!;
  const to = tail.spine[index + 1]!;
  const velocity = tail.spine[Math.round(position)]!;
  const angle = from.angle + (to.angle - from.angle) * fraction;
  sample.x = from.x + (to.x - from.x) * fraction;
  sample.y = from.y + (to.y - from.y) * fraction;
  sample.halfWidth = from.halfWidth + (to.halfWidth - from.halfWidth) * fraction;
  sample.nx = Math.cos(angle);
  sample.ny = Math.sin(angle);
  sample.dx = velocity.dx;
  sample.dy = velocity.dy;
}

interface TailEdgeProjection {
  edge: number;
  band: number;
  inward: 1 | -1;
}

type TailAxisProjection = readonly [TailEdgeProjection | undefined, TailEdgeProjection | undefined];
interface TailProjection {
  x: TailAxisProjection;
  y: TailAxisProjection;
}

export function tailTopProjection(rootY: number, visibleTop: number): TailEdgeProjection | undefined {
  const edge = visibleTop + 4;
  if (rootY <= edge) return;
  const band = Math.min((rootY - edge) * .52, 10 + Math.max(0, 315 - rootY) * .24);
  return { edge, band, inward: 1 };
}

export function tailViewportProjection(tail: TailMotion, top?: TailEdgeProjection, viewport?: StageViewport): TailProjection {
  if (!viewport) return { x: [undefined, undefined], y: [top, undefined] };
  // 縦長の小画面は左右に余白を足せない。外側の尾が端を越えるところだけ詰める。
  const narrow = Math.max(0, Math.min(1, (stageWidth + 64 - (viewport.right - viewport.left)) / 64));
  const bristle = Math.min(1, Math.max(0, tail.bristle)) * tail.sideBlend;
  const furBand = 16 * bristle;
  const sideBand = Math.max(furBand, 33 * narrow, 7 + 27 * tail.sweep);
  return {
    x: [
      { edge: viewport.left + 4, band: sideBand, inward: 1 },
      { edge: viewport.right - 4, band: sideBand, inward: -1 },
    ],
    y: [top, { edge: viewport.bottom - 4, band: Math.max(furBand, 7 + 15 * tail.sweep), inward: -1 }],
  };
}

function activeEdge(value: number, [near, far]: TailAxisProjection): TailEdgeProjection | undefined {
  if (near && value - near.edge < near.band) return near;
  if (far && far.edge - value < far.band) return far;
}

export function projectTailCoordinate(value: number, axis: TailAxisProjection): number {
  const fit = activeEdge(value, axis);
  // 境目で傾きが急変しないよう、端に近いところだけ詰める。
  return fit ? fit.edge + fit.inward * fit.band ** 2 / (2 * fit.band - (value - fit.edge) * fit.inward) : value;
}

export function tailCoordinateScale(value: number, axis: TailAxisProjection): number {
  const fit = activeEdge(value, axis);
  return fit ? (fit.band / (2 * fit.band - (value - fit.edge) * fit.inward)) ** 2 : 1;
}

function interpolate(out: StagePoint, from: StagePoint, to: StagePoint, weight = .5) {
  out.x = from.x + (to.x - from.x) * weight;
  out.y = from.y + (to.y - from.y) * weight;
}

function makeTufts() {
  return Array.from({ length: tufts }, () => ({
    c1: point(), c2: point(), first: point(), c3: point(), c4: point(), second: point(), curl: point(), base: point(),
  }));
}

export function createTailOutline() {
  // Both sides share a workspace. Only the finished Path2D is needed for drawing and hit-testing.
  const left = makeTufts();
  const right = makeTufts();
  const startLeft = point();
  const startRight = point();
  const tipLeft = point();
  const tipRight = point();
  const control1 = point();
  const control2 = point();
  const temporary = point();
  const sample = tailSample();
  let tail: TailMotion;
  let projection: TailProjection | undefined;
  const xAt = (x: number) => projection ? projectTailCoordinate(x, projection.x) : x;
  const yAt = (y: number) => projection ? projectTailCoordinate(y, projection.y) : y;

  function edge(out: StagePoint, u: number, side: number, outward: number, forward: number) {
    sampleTail(tail, u, sample);
    const width = side * (sample.halfWidth + outward);
    out.x = sample.x + sample.nx * width + sample.ny * forward;
    out.y = sample.y + sample.ny * width - sample.nx * forward;
  }

  function traceSide(
    row: ReturnType<typeof makeTufts>, fur: (typeof styles)[number]["left"], start: StagePoint,
    side: number, height: number, settled: number, tick: number,
  ) {
    let previous = start;
    let lastSpike = -Infinity;
    for (let j = 0; j < tufts; j++) {
      const tuft = row[j]!;
      const lobe = fur[j]!;
      const end = lobe.end;
      const h = tail.width * lobe.height;
      edge(tuft.second, end, side, h * .95, h * lobe.lean);
      const lag = 2.2 * (.5 + end) * (1 - .9 * settled);
      tuft.second.x -= sample.dx * lag;
      tuft.second.y -= sample.dy * lag;
      const tangentX = sample.ny;
      const tangentY = -sample.nx;
      edge(control1, end - tuftSpan * .8, side, h * .85, 0);
      edge(control2, end - tuftSpan * .10, side, h, 0);
      edge(tuft.base, end - tuftSpan * .12, side, -h * .15, 0);
      interpolate(tuft.curl, tuft.second, tuft.base);
      tuft.curl.x -= tangentX * h * .15;
      tuft.curl.y -= tangentY * h * .15;
      interpolate(temporary, control1, control2);
      interpolate(tuft.c1, previous, control1);
      interpolate(tuft.c4, control2, tuft.second);
      interpolate(tuft.c2, tuft.c1, temporary);
      interpolate(tuft.c3, temporary, tuft.c4);
      interpolate(tuft.first, tuft.c2, tuft.c3);

      if (height > .001) {
        // Two points grow out of each rounded tuft. Their order along the spine keeps them from crossing.
        const phase = lobe.flickerSeed + tick * 5.3;
        const shake1 = tail.still ? 0 : tailRandom(phase + 2.3) - .5;
        const shake2 = tail.still ? 0 : tailRandom(phase + 4.6) - .5;
        const shake3 = tail.still ? 0 : tailRandom(phase + 6.9) - .5;
        const shake4 = tail.still ? 0 : tailRandom(phase + 9.2) - .5;
        const l1 = h * lobe.firstLength * (1 + .4 * shake1);
        const l2 = h * lobe.secondLength * (1 + .4 * shake2);
        const dist1 = lobe.first * tail.length;
        const dist2 = lobe.second * tail.length;
        const first = Math.max(dist1 + l1 * (lobe.firstLean + .25 * shake3), lastSpike + 5);
        lastSpike = Math.max(dist2 + l2 * (lobe.secondLean + .25 * shake4), first + 5);
        edge(temporary, lobe.first, side, l1, first - dist1);
        interpolate(tuft.first, tuft.first, temporary, height);
        edge(temporary, lobe.second, side, l2, lastSpike - dist2);
        interpolate(tuft.second, tuft.second, temporary, height);
        edge(temporary, lobe.first - tuftSpan * .10, side, l1 * .06, 0);
        interpolate(tuft.c1, tuft.c1, temporary, settled);
        interpolate(tuft.c2, tuft.c2, temporary, settled);
        edge(temporary, (lobe.first + lobe.second) / 2, side, Math.min(l1, l2) * .08, 0);
        interpolate(tuft.c3, tuft.c3, temporary, settled);
        interpolate(tuft.c4, tuft.c4, temporary, settled);
        edge(temporary, (lobe.second + end) / 2, side, l2 * .06, 0);
        interpolate(tuft.curl, tuft.curl, temporary, settled);
        edge(temporary, end - tuftSpan * .02, side, 0, 0);
        interpolate(tuft.base, tuft.base, temporary, settled);
      }
      previous = tuft.base;
    }
    const tip = fur[tufts - 1]!;
    edge(side < 0 ? tipLeft : tipRight, (tip.end + 1) / 2, side, tail.width * tip.height * .5, 0);
  }

  return (motion: TailMotion, time: number, fit?: TailProjection) => {
    tail = motion;
    projection = fit;
    const { seed, left: leftFur, right: rightFur } = styles[tail.index]!;
    // 端の扇は画面いっぱいに開くため、跳ね上がるエラーの毛先だけを短くする。
    const height = Math.max(0, tail.bristle) * (1 - .70 * tail.sideBlend);
    const settled = Math.min(1, height);
    const tick = Math.floor(time * 14);
    edge(startLeft, 0, -1, 0, 0);
    edge(startRight, 0, 1, 0, 0);
    traceSide(left, leftFur, startLeft, -1, height, settled, tick);
    traceSide(right, rightFur, startRight, 1, height, settled, tick);

    sampleTail(tail, 1, sample);
    const tipLength = tail.width * .17 * (1 + 2.8 * height);
    const curl = .55 * (1 - settled) - (tailRandom(seed * 3.3 + 5) - .5) * 1.1 * settled * tail.direction;
    const tipX = sample.x + sample.ny * tipLength - sample.nx * tail.direction * tipLength * curl - sample.dx * 3.5;
    const tipY = sample.y - sample.nx * tipLength - sample.ny * tail.direction * tipLength * curl - sample.dy * 3.5;
    const path = new Path2D();
    path.moveTo(xAt(startLeft.x), yAt(startLeft.y));
    for (const { c1, c2, first, c3, c4, second, curl, base } of left) {
      path.bezierCurveTo(xAt(c1.x), yAt(c1.y), xAt(c2.x), yAt(c2.y), xAt(first.x), yAt(first.y));
      path.bezierCurveTo(xAt(c3.x), yAt(c3.y), xAt(c4.x), yAt(c4.y), xAt(second.x), yAt(second.y));
      path.quadraticCurveTo(xAt(curl.x), yAt(curl.y), xAt(base.x), yAt(base.y));
    }
    path.quadraticCurveTo(xAt(tipLeft.x), yAt(tipLeft.y), xAt(tipX), yAt(tipY));
    const last = right[tufts - 1]!.base;
    path.quadraticCurveTo(xAt(tipRight.x), yAt(tipRight.y), xAt(last.x), yAt(last.y));
    for (let j = tufts - 1; j >= 0; j--) {
      const { c1, c2, first, c3, c4, second, curl } = right[j]!;
      const previous = right[j - 1]?.base ?? startRight;
      path.quadraticCurveTo(xAt(curl.x), yAt(curl.y), xAt(second.x), yAt(second.y));
      path.bezierCurveTo(xAt(c4.x), yAt(c4.y), xAt(c3.x), yAt(c3.y), xAt(first.x), yAt(first.y));
      path.bezierCurveTo(xAt(c2.x), yAt(c2.y), xAt(c1.x), yAt(c1.y), xAt(previous.x), yAt(previous.y));
    }
    path.closePath();
    return path;
  };
}
