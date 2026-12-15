// 動きの土台。ばねの式から時間ごとの位置を出し、CSS の linear() に写す。
// 位置と不透明度だけを動かし、合成スレッドで回せる形にする。

export interface SpringSpec {
  /** 動きの長さの目安（秒）。固有周期にあたる。 */
  response: number;
  /** 減衰比。1 で行き過ぎなし、1 未満で少し行き過ぎて戻る。 */
  damping: number;
}

export interface SpringCurve {
  easing: string;
  /** ミリ秒。 */
  duration: number;
}

// 用途ごとに 4 種類だけ持つ。画面ごとに数値を増やさない。
export const springs = {
  /** 印・小さな部品の移動、押した部品の戻り。 */
  snap: { response: .26, damping: .92 },
  /** 行の並び替え、高さの変化。 */
  glide: { response: .36, damping: .9 },
  /** 行や帯が画面に開く。 */
  open: { response: .44, damping: .86 },
  /** 画面が元の場所へ閉じる。行き過ぎず、開くより短い。閉じ終わるまで下の画面を触れないため。 */
  close: { response: .24, damping: 1 },
} as const satisfies Record<string, SpringSpec>;

export type SpringName = keyof typeof springs;

const settleEpsilon = .002;
const frame = 1 / 120;
const maxSeconds = 2.4;

/**
 * 0 から 1 へ向かうばねの、時刻 t（秒）での位置。
 * velocity は開始時の速さ（全体の距離を 1 とした毎秒）。指を離した速さを引き継ぐときに使う。
 */
export function springValue(spec: SpringSpec, t: number, velocity = 0): number {
  if (t <= 0) return 0;
  const omega = (2 * Math.PI) / Math.max(.01, spec.response);
  const zeta = Math.max(.05, spec.damping);
  if (zeta < 1) {
    const damped = omega * Math.sqrt(1 - zeta * zeta);
    const b = (velocity - zeta * omega) / damped;
    return 1 + Math.exp(-zeta * omega * t) * (-Math.cos(damped * t) + b * Math.sin(damped * t));
  }
  if (zeta === 1) return 1 + (-1 + (velocity - omega) * t) * Math.exp(-omega * t);
  const root = omega * Math.sqrt(zeta * zeta - 1);
  const r1 = -zeta * omega + root;
  const r2 = -zeta * omega - root;
  const c1 = (velocity + r2) / (r1 - r2);
  return 1 + c1 * Math.exp(r1 * t) + (-1 - c1) * Math.exp(r2 * t);
}

/** 目標から epsilon 以内に収まり続けるまでの秒数。 */
export function springSettleSeconds(spec: SpringSpec, velocity = 0): number {
  let settled = frame;
  for (let t = frame; t <= maxSeconds; t += frame) {
    if (Math.abs(springValue(spec, t, velocity) - 1) > settleEpsilon) settled = t + frame;
  }
  return Math.min(maxSeconds, Math.max(.08, settled));
}

const curves = new Map<string, SpringCurve>();
let linearSupport: boolean | undefined;

function supportsLinearEasing(): boolean {
  if (linearSupport === undefined) {
    linearSupport = typeof CSS !== "undefined" && typeof CSS.supports === "function"
      && CSS.supports("transition-timing-function", "linear(0, 1)");
  }
  return linearSupport;
}

/** linear() を使えない環境向け。行き過ぎは出ないが、減速の形は近い。 */
function fallbackCurve(seconds: number): SpringCurve {
  return { easing: "cubic-bezier(.2, .82, .24, 1)", duration: Math.round(seconds * 1000 * .72) };
}

export function springLinearEasing(spec: SpringSpec, velocity = 0): SpringCurve {
  const seconds = springSettleSeconds(spec, velocity);
  const steps = Math.min(72, Math.max(8, Math.ceil(seconds * 60)));
  const points: string[] = [];
  for (let index = 0; index <= steps; index += 1) {
    const value = index === steps ? 1 : springValue(spec, (seconds * index) / steps, velocity);
    points.push(String(Math.round(value * 10000) / 10000));
  }
  return { easing: `linear(${points.join(", ")})`, duration: Math.round(seconds * 1000) };
}

/** ばねを CSS / Web Animations で使える形にする。同じ指定は使い回す。 */
export function springCurve(spec: SpringSpec | SpringName, velocity = 0): SpringCurve {
  const resolved = typeof spec === "string" ? springs[spec] : spec;
  const speed = Math.round(Math.max(-40, Math.min(40, velocity)) * 4) / 4;
  const key = `${resolved.response}:${resolved.damping}:${speed}`;
  let curve = curves.get(key);
  if (!curve) {
    curve = supportsLinearEasing()
      ? springLinearEasing(resolved, speed)
      : fallbackCurve(springSettleSeconds(resolved, speed));
    curves.set(key, curve);
  }
  return curve;
}

/** スタイルシートから同じばねを使えるように、ルート要素へ変数として渡す。 */
export function installSpringTokens(root: HTMLElement): void {
  for (const name of Object.keys(springs) as SpringName[]) {
    const curve = springCurve(name);
    root.style.setProperty(`--spring-${name}`, curve.easing);
    root.style.setProperty(`--spring-${name}-ms`, `${curve.duration}ms`);
  }
}

export function motionAllowed(): boolean {
  return typeof window !== "undefined" && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}
