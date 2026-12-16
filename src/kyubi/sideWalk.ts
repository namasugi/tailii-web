import { stageHeight, stageWidth, type StagePoint, type StageViewport, type TailPosition } from "./stageLayout";
import { sampleWalkCycle, walkSprite, walkTimeAtDistance } from "./walkSprite";

const anticipationMs = 120;
const turnMs = 155;
const accelerationMs = 350;
const tuckMs = 1050;
const settleMs = 1150;
const fanLeadMs = 150;
const fanMs = 1240;
const staggerMs = 82;

type Side = -1 | 1;
type WalkStop = Side | 0;
type WalkPhase = "anticipate" | "walk" | "dwell" | "settle";

export interface WalkPose {
  offset: number;
  facing?: Side;
  spriteFrame: number;
  // 出発点から進んだ分の周期数。横断で中央を通っても連続する。
  strideCycles: number;
  from: WalkStop;
  to: WalkStop;
  phase: WalkPhase;
  phaseMs: number;
  travelMs: number;
  poseShift: number;
  lookAhead: number;
  tuck: number;
}

function ease(t: number) {
  const unit = Math.max(0, Math.min(1, t));
  return unit * unit * (3 - 2 * unit);
}

function opposite(side: Side): Side {
  return side === 1 ? -1 : 1;
}

function planTravel(from: WalkStop, to: WalkStop, distance: number, stride: number) {
  const sourceDistance = Math.abs(to - from) * distance / stride * walkSprite.stride;
  const sourceMs = walkTimeAtDistance(sourceDistance);
  const rampMs = Math.min(accelerationMs, sourceMs);
  return { sourceDistance, sourceMs, rampMs, duration: sourceMs + rampMs };
}

function walkClock(elapsed: number, { sourceMs, rampMs, duration }: ReturnType<typeof planTravel>) {
  // 加減速でも絵と移動で同じ時刻を使い、足運びと地面を合わせる。
  if (elapsed < rampMs) return elapsed ** 2 / (2 * rampMs);
  if (duration - elapsed < rampMs) return sourceMs - (duration - elapsed) ** 2 / (2 * rampMs);
  return elapsed - rampMs / 2;
}

interface WalkVisit {
  route: readonly WalkStop[];
  leg: number;
  time: number;
  travel: ReturnType<typeof planTravel>;
  dwellMs: number;
}

export function createSideWalk(random = Math.random) {
  const wait = (first: boolean) => first ? 45000 + random() * 30000 : 75000 + random() * 60000;
  const dwell = () => 14000 + random() * 8000;
  let idle = wait(true);
  let visit: WalkVisit | undefined;

  function reset() {
    if (visit) idle = wait(false);
    visit = undefined;
  }

  function elapseIdle(delta: number): number {
    idle = Math.max(0, idle - delta);
    return idle;
  }

  return {
    reset,
    elapseIdle,
    get idleMs() { return idle; },
    frame(delta: number, distance: number, stride: number, interacting: boolean, spriteReady = true): WalkPose | undefined {
      if (distance <= 0 || stride <= 0) return;
      if (!visit) {
        if (interacting || elapseIdle(delta) > 0 || !spriteReady) return;
        const side: Side = random() < .5 ? -1 : 1;
        const route: WalkStop[] = random() >= 2 / 3 ? [0, side, opposite(side), 0] : [0, side, 0];
        visit = {
          route, leg: 0, time: 0,
          travel: planTravel(0, side, distance, stride),
          dwellMs: dwell(),
        };
      } else {
        const from = visit.route[visit.leg]!;
        const to = visit.route[visit.leg + 1]!;
        const arrivedAt = anticipationMs + visit.travel.duration;
        const waitingAtEdge = to !== 0 && visit.time >= arrivedAt + fanMs + 8 * staggerMs + 240;
        if (interacting && visit.time < anticipationMs && from === 0) {
          reset();
          return;
        }
        // 扇が広がったあとや出発直前に触れられたら、次の一歩を待つ。
        if (!interacting || (!waitingAtEdge && visit.time >= anticipationMs)) visit.time += delta;
        const endAt = arrivedAt + (to === 0 ? settleMs : visit.dwellMs);
        if (visit.time >= endAt) {
          if (to === 0) {
            reset();
            return;
          }
          visit.leg++;
          visit.time -= endAt;
          const next = visit.route[visit.leg + 1]!;
          visit.travel = planTravel(to, next, distance, stride);
          visit.dwellMs = next === 0 ? 0 : dwell();
        }
      }

      const { route, leg, time, travel } = visit;
      const from = route[leg]!;
      const to = route[leg + 1]!;
      const direction: Side = to > from ? 1 : -1;
      const travelMs = travel.duration;
      const arrivedAt = anticipationMs + travelMs;
      const phase: WalkPhase = time < anticipationMs ? "anticipate"
        : time < arrivedAt ? "walk" : to === 0 ? "settle" : "dwell";
      const phaseMs = phase === "anticipate" ? time : phase === "walk" ? time - anticipationMs : time - arrivedAt;
      const moving = phase === "walk";
      const gaitMs = moving ? walkClock(phaseMs, travel) : phase === "anticipate" ? 0 : travel.sourceMs;
      const sample = moving ? sampleWalkCycle(gaitMs) : undefined;
      const position = sample ? from + (to - from) * sample.distance / travel.sourceDistance
        : phase === "anticipate" ? from : to;
      const poseShift = moving ? ease(Math.min(phaseMs, travelMs - phaseMs) / turnMs) : 0;
      const lookWeight = phase === "anticipate" ? ease(phaseMs / anticipationMs)
        : moving ? 1 - .36 * poseShift : 1 - ease(phaseMs / 360);
      const tuckWindow = Math.min(tuckMs, travelMs - Math.min(fanLeadMs, travelMs / 2));
      const tuck = phase === "settle" ? 1 - ease(phaseMs / settleMs)
        : from !== 0 || phase === "dwell" ? 1
        : moving ? ease(phaseMs / tuckWindow) : 0;

      return {
        offset: position * distance,
        facing: moving ? direction : undefined,
        spriteFrame: sample?.frame ?? 0,
        strideCycles: gaitMs / walkSprite.cycleMs,
        from,
        to,
        phase,
        phaseMs,
        travelMs,
        poseShift,
        lookAhead: direction * lookWeight,
        tuck,
      };
    },
  };
}

export interface SideTail {
  blend: number;
  stemBlend: number;
  bodyFollow: number;
  settling: boolean;
  sweep: number;
  control1: StagePoint;
  control2: StagePoint;
  end: StagePoint;
  wave: number;
  baseLength: number;
}

const mix = (from: number, to: number, weight: number) => from + (to - from) * weight;
const mixPoint = (from: StagePoint, to: StagePoint, weight: number): StagePoint => ({
  x: mix(from.x, to.x, weight), y: mix(from.y, to.y, weight),
});
const distance = (from: StagePoint, to: StagePoint) => Math.hypot(to.x - from.x, to.y - from.y);

function sweepAroundHip(root: StagePoint, from: StagePoint, to: StagePoint, weight: number): StagePoint {
  if (weight <= 0) return from;
  if (weight >= 1) return to;
  const angle = mix(Math.atan2(from.x - root.x, root.y - from.y), Math.atan2(to.x - root.x, root.y - to.y), weight);
  const reach = mix(distance(root, from), distance(root, to), weight);
  return { x: root.x + Math.sin(angle) * reach, y: root.y - Math.cos(angle) * reach };
}

export function sideTailLayout(
  positions: readonly TailPosition[], pose: WalkPose, root: StagePoint,
  { left, right, bottom }: StageViewport = { left: 0, right: stageWidth, bottom: stageHeight },
): { positions: readonly TailPosition[]; sideTails: SideTail[] } {
  if (pose.from === 0 && pose.phase === "anticipate") return { positions, sideTails: [] };
  const sideTails: SideTail[] = [];
  const behind: Side = pose.to > pose.from ? -1 : 1;
  const count = positions.length;
  const room = (direction: Side) => Math.max(0, direction === 1 ? right - root.x : root.x - left);
  const behindSpace = room(behind);
  const depth = Math.min(23, Math.max(6, (bottom - root.y) * .35));
  const stepAngle = pose.strideCycles * 4 * Math.PI;
  const settling = pose.phase === "settle";
  const walking = pose.phase === "walk";
  const departTime = walking ? pose.phaseMs : 0;
  const sweepTime = Math.min(pose.travelMs * .84, 1130);
  const leavingEdge = !!pose.from && (pose.phase === "anticipate" || (walking && departTime < sweepTime));
  const arriveTime = pose.phase === "dwell" ? pose.phaseMs + fanLeadMs
    : walking ? pose.phaseMs - pose.travelMs + fanLeadMs : -Infinity;

  function edgeFan(edge: Side, order: number) {
    const inside = opposite(edge);
    const across = room(inside);
    const width = Math.min(230, bottom / (.9 * count + 1.25), across * (count === 1 ? .66 : .52));
    // 上辺から向かいの辺、床へ向かって一枚ずつ先端の位置をずらす。
    const arc = count === 1 ? .17 : count === 2 ? mix(.04, .84, order) : order ** 1.20;
    const reach = Math.max(6, across - 20 - width * .34) * (count === 1 ? 1 : .46 + .54 * Math.sin(arc * Math.PI * .76));
    const end = { x: root.x + inside * reach, y: mix(24 + width * .23, bottom - 18 - width * .43, arc) };
    const rise = end.y - root.y;
    return {
      end, width,
      control1: { x: root.x + inside * Math.min(94, reach * .36), y: root.y + Math.max(-12, Math.min(depth * .46, rise * .04 + 4)) },
      control2: { x: root.x + inside * reach * mix(.87, .72, arc), y: root.y + rise * mix(.72, .9, arc) },
    };
  }

  const shifted = positions.map((position, index) => {
    const order = count === 1 ? .5 : index / (count - 1);
    const unfoldTime = arriveTime - index * staggerMs;
    const opening = !!pose.to && unfoldTime > 0;
    const fan = opening ? ease((unfoldTime - 115) / fanMs) : 0;
    const blend = settling ? 1 - (1 - pose.tuck) ** (1 + index * .05)
      : mix(pose.tuck ** (1 + index * .06), 1, fan);
    const stemBlend = walking && pose.from === 0 ? Math.max(blend, ease(departTime / 150)) : blend;
    const sweepProgress = leavingEdge ? ease(departTime / sweepTime) : blend;
    const sweep = 4 * sweepProgress * (1 - sweepProgress);
    // 一周期に二歩。接地より少し遅れて、短い間隔で毛先に伝える。
    const follow = Math.sin(stepAngle - .42 - .32 * index) * pose.poseShift;

    // 腰から後ろへ低く伸ばし、歩幅に遅れて毛先が弾む。
    const bundleWidth = Math.min(position.width * .72, 108, bottom * .26);
    const edgeCurl = 1 - ease((behindSpace - 33) / 106);
    let width = Math.min(bundleWidth, Math.max(18, behindSpace * .62));
    const margin = width * mix(.27, .49, edgeCurl) + mix(8, 5 + 5 * pose.poseShift, edgeCurl);
    const travelReach = Math.min(145 + order * 42, Math.max(8, behindSpace - margin));
    const lift = Math.min(root.y * .72, mix(111 - 56 * order, 171 - order * 36, edgeCurl));
    let control1 = {
      x: root.x + behind * travelReach * mix(.32, .82, edgeCurl), y: root.y + depth * .38,
    };
    let control2 = {
      x: root.x + behind * travelReach * mix(.80, .97, edgeCurl), y: root.y - lift * mix(.18, .58, edgeCurl) + follow * 4,
    };
    let end = { x: root.x + behind * travelReach, y: root.y - lift + follow * 6 };
    let wave = 0;
    if (leavingEdge && pose.from) {
      // 体が横を向く間に根元から回し、中腹と毛先が長い弧を描いて追いつく。
      const origin = edgeFan(pose.from, order);
      const stem = ease(departTime / 160);
      const middle = ease((departTime - 38 - index * 12) / (sweepTime * .72 - 134));
      const tip = ease((departTime - 90 - index * 25) / (sweepTime - 290));
      control1 = sweepAroundHip(root, origin.control1, control1, stem);
      control2 = sweepAroundHip(root, origin.control2, control2, middle);
      end = sweepAroundHip(root, origin.end, end, tip);
      // 先端が古い向きに残る間は、腰と先端の間に上へ逃がす長い曲がり目を作る。
      control1.y -= (stem - middle) * Math.min(65, root.y * .24);
      control2.y -= (middle - tip) * Math.min(60, root.y * .23);
      width = mix(origin.width, width, ease((departTime - 98) / (sweepTime - 98)));
      wave = Math.sin(departTime * .013) * Math.sin(Math.PI * tip) * 9;
    }
    if (opening && pose.to) {
      const target = edgeFan(pose.to, order);
      const tip = ease((unfoldTime - 240) / fanMs);
      control1 = mixPoint(control1, target.control1, ease(unfoldTime / fanMs));
      control2 = mixPoint(control2, target.control2, fan);
      end = mixPoint(end, target.end, tip);
      width = mix(width, target.width, fan);
      wave += Math.sin(unfoldTime * .012) * Math.sin(Math.PI * tip) * 8;
    }

    const sideLength = (distance(root, control1) + distance(control1, control2) + distance(control2, end) + distance(root, end)) / 2;
    const near = mixPoint(mixPoint(root, control1, .65), mixPoint(control1, control2, .65), .65);
    const far = mixPoint(mixPoint(control1, control2, .65), mixPoint(control2, end, .65), .65);
    const aim = mixPoint(near, far, .65);
    const centerAim = {
      x: root.x + Math.sin(position.angle) * position.length * .78,
      y: root.y - Math.cos(position.angle) * position.length * .78,
    };
    sideTails.push({ blend, stemBlend, bodyFollow: pose.poseShift, settling, sweep, control1, control2, end, wave, baseLength: position.length });
    return {
      ...position,
      ...mixPoint(centerAim, aim, blend),
      length: mix(position.length, sideLength, blend),
      width: mix(position.width, width, blend),
    };
  });
  return { positions: shifted, sideTails };
}
