// 尻尾から会話を開くときの橋渡し。九尾の舞台が尻尾の芝居の入口を登録し、
// 会話の画面がそれを使って「尻尾が付け根を軸に一周して、通ったところから会話が現れる」動きを作る。

export interface TailPoint {
  x: number;
  y: number;
}

/** 一周ぶんの尻尾の外形。点は画面の座標で、付け根の左 → 毛先 → 付け根の右の順。 */
export interface TailSwingPlan {
  outlines: TailPoint[][];
  /** コマごとに、尻尾が九尾や会話の画面より前へ出ているか。 */
  front: boolean[];
  /** 振り回す向き。1 で時計回り、-1 で反時計回り。 */
  swing: 1 | -1;
}

export interface TailSwingRun {
  /** 1 で開く向き、-1 で閉じる向き。 */
  direction: 1 | -1;
  /** 振り始めにどれだけ逆へ引いてあるか（ラジアン）。 */
  wind: number;
  /** 一周にかける時間（ミリ秒）。 */
  duration: number;
  /** 九尾や会話の画面より前へ出た部分を描く先。 */
  canvas: HTMLCanvasElement;
  onEnd: () => void;
}

export interface TailStage {
  has(key: string): boolean;
  /** 振り回す前のためを始める。 */
  brace(key: string): void;
  /** 芝居をやめて普段の形へ戻す。 */
  rest(key: string): void;
  plan(key: string, count: number, wind: number): TailSwingPlan | undefined;
  swing(key: string, run: TailSwingRun): boolean;
  /** 振り回している途中で向きを反転する。残りの時間（ミリ秒）を返す。 */
  reverse(key: string): number | undefined;
}

/** 1 本の尻尾に結んだ、開く元。 */
export interface TailOrigin {
  has(): boolean;
  rest(): void;
  plan(count: number, wind: number): TailSwingPlan | undefined;
  swing(run: TailSwingRun): boolean;
  reverse(): number | undefined;
}

const openWindowMs = 900;
let stage: TailStage | undefined;
let announced: { key: string; time: number } | undefined;

export function registerTailStage(next: TailStage): () => void {
  stage = next;
  return () => {
    if (stage === next) stage = undefined;
  };
}

/** 尻尾を押して会話を開く直前に呼ぶ。尻尾はためを始め、会話の画面は尻尾を元にして開く。 */
export function announceTailOpen(key: string): void {
  announced = { key, time: performance.now() };
  stage?.brace(key);
}

/** 直前に、この会話を尻尾から開いたか。1 回読むと消える。 */
export function takeTailOpen(key: string): boolean {
  const hit = !!announced && announced.key === key && performance.now() - announced.time < openWindowMs;
  if (announced?.key === key) announced = undefined;
  return hit;
}

export function tailOrigin(key: string): TailOrigin {
  return {
    has: () => !!stage?.has(key),
    rest: () => stage?.rest(key),
    plan: (count, wind) => stage?.plan(key, count, wind),
    swing: (run) => !!stage?.swing(key, run),
    reverse: () => stage?.reverse(key),
  };
}
