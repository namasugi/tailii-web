import { motionAllowed, springCurve } from "./spring";

export type RowMotion =
  /** 前の位置からの縦のずれ（px）。そこから今の位置へ動かす。 */
  | { kind: "move"; from: number }
  /**
   * 前の並びに無かった行。高さ 0 から開く。from は開き始めの縦のずれ（px）。
   * 直前の残る行の下端に付けたまま開くので、行どうしは重ならず、すき間も空かない。
   */
  | { kind: "enter"; from: number };

/**
 * 行の高さが一定の一覧で、並びの変化を行ごとの動きに直す。
 * 画面の外から来る行は、遠くから飛ばさず maxTravel の位置から入れる。
 */
export function planListMotion(
  previous: readonly string[], next: readonly string[], rowHeight: number, maxTravel: number,
): Map<string, RowMotion> {
  const plan = new Map<string, RowMotion>();
  if (!previous.length) return plan;
  const before = new Map<string, number>();
  previous.forEach((key, index) => { before.set(key, index); });
  const limit = (value: number) => Math.max(-maxTravel, Math.min(maxTravel, value));
  // 直前の残る行が、今の位置より何行ぶん上（負）か下（正）から動き出すか。
  let anchorShift = 0;
  // 直前の残る行（無ければ一覧の先頭）から数えた、新しい行の数。
  let run = 0;
  next.forEach((key, index) => {
    const was = before.get(key);
    if (was === undefined) {
      // 上に続く新しい行はまだ高さ 0 なので、そのぶん上から始める。
      plan.set(key, { kind: "enter", from: limit((anchorShift - run) * rowHeight) });
      run += 1;
      return;
    }
    anchorShift = was - index;
    run = 0;
    if (was !== index) plan.set(key, { kind: "move", from: limit(anchorShift * rowHeight) });
  });
  return plan;
}

const running = new WeakMap<Element, Animation>();

/**
 * 終わった動きを、終わりの姿を保ったまま 2 コマ置いてから外す。
 * 一覧（virtua）は、新しく出した行を大きさを測り終えるまで visibility: hidden にしている。
 * その間に始めた動きを終わりと同時に外すと、WebKit は直後の 1 コマだけ始まりの姿（畳んだ行）を描き、
 * 「増えた行が一瞬減ってまた増える」ように見える。終わりの姿を保っておくと起きない。
 */
function releaseAfterFrames(animation: Animation): void {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    try { animation.cancel(); } catch { /* すでに外れている */ }
  }));
}

/** 動いている途中の行が、いま見えている位置から続けられるように縦のずれを読む。 */
function currentShift(element: Element): number {
  if (!running.has(element)) return 0;
  const transform = getComputedStyle(element).transform;
  if (!transform || transform === "none") return 0;
  const matrix = new DOMMatrixReadOnly(transform);
  return matrix.m42;
}

/**
 * 並びが変わった直後に呼ぶ。行は消えて現れず、前の位置から今の位置へ動く。
 * rows は描画済みの行と、そのキー。
 */
export function playListMotion(rows: Iterable<readonly [string, HTMLElement]>, plan: ReadonlyMap<string, RowMotion>): void {
  if (!plan.size || !motionAllowed()) return;
  const glide = springCurve("glide");
  for (const [key, element] of rows) {
    const motion = plan.get(key);
    if (!motion || typeof element.animate !== "function") continue;
    const shift = currentShift(element);
    running.get(element)?.cancel();
    const timing: KeyframeAnimationOptions = { duration: glide.duration, easing: glide.easing, fill: "forwards" };
    const animation = motion.kind === "move"
      ? element.animate(
        [{ transform: `translate3d(0, ${motion.from + shift}px, 0)` }, { transform: "translate3d(0, 0, 0)" }], timing,
      )
      // 高さ 0 から開く。前後の行と同じばねで動くので、開く途中も行は積み重なったままになる。
      : element.animate(
        [
          { transform: `translate3d(0, ${motion.from}px, 0)`, clipPath: "inset(0 0 100% 0)" },
          { transform: "translate3d(0, 0, 0)", clipPath: "inset(0 0 0 0)" },
        ],
        timing,
      );
    running.set(element, animation);
    const clear = () => { if (running.get(element) === animation) running.delete(element); };
    animation.onfinish = () => {
      clear();
      releaseAfterFrames(animation);
    };
    animation.oncancel = clear;
  }
}
