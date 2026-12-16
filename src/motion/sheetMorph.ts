import { motionAllowed, springCurve, type SpringCurve } from "./spring";
import { playTailMorph } from "./tailMorph";
import type { TailOrigin } from "./tailOrigin";

type Box = Pick<DOMRectReadOnly, "left" | "top" | "right" | "bottom">;

/** シートを開いた元の部品。 */
export interface MorphOrigin {
  /** 元の部品の位置（ビューポート座標）。ここから開き、ここへ閉じる。 */
  rect: Box;
  /** 元の部品の見出しの位置。シートの見出しを同じ場所に重ねて始める。 */
  anchor?: Box;
  /** 元の部品そのもの。写しをシートの中身の下に敷き、シートの中身へ入れ替わるまで見せる。 */
  ghost?: HTMLElement;
  /** 写しの中で隠す要素。シートの見出しが同じ場所に立つので、二重に見せない。 */
  ghostHide?: string;
  /** 九尾の尻尾から開いたとき。切り抜きは四角ではなく、尻尾の形から広げる（motion/tailMorph.ts）。 */
  tail?: TailOrigin;
}

export interface MorphGeometry {
  /** シートを切り抜く幅。上・右・下・左（px）。 */
  inset: [number, number, number, number];
  /** 見出しを重ねるための中身のずれ（px）。anchor があるときは見出しと本体の両方に使う。 */
  shiftX: number;
  shiftY: number;
  /** 見出しの文字だけに足す横のずれ（px）。 */
  anchorX: number;
  /** 見出しを重ねて始めるか。偽なら、見出しは動かさず本体だけを元の部品の側から寄せる。 */
  anchored: boolean;
}

const drift = 22;

function clamp(value: number, limit: number): number {
  return Math.max(-limit, Math.min(limit, value));
}

/**
 * 開いた元の部品の位置から、シートの切り抜きと中身のずれを決める。
 * sheetAnchor はシートの見出しの、動かす前の位置。
 */
export function morphGeometry(sheet: Box, origin: MorphOrigin, sheetAnchor?: Box, inPane = false): MorphGeometry {
  const width = sheet.right - sheet.left;
  const height = sheet.bottom - sheet.top;
  // 元の部品がシートの外にあるときは、近い辺から開く。
  const left = Math.max(0, Math.min(width, origin.rect.left - sheet.left));
  const right = Math.max(0, Math.min(width - left, sheet.right - origin.rect.right));
  const top = Math.max(0, Math.min(height, origin.rect.top - sheet.top));
  const bottom = Math.max(0, Math.min(height - top, sheet.bottom - origin.rect.bottom));
  const inset: MorphGeometry["inset"] = [top, right, bottom, left];
  if (origin.anchor && sheetAnchor) {
    return {
      inset, anchored: true, shiftX: 0,
      // 行の高さが違っても文字が重なるよう、縦は中心で合わせる。
      shiftY: (origin.anchor.top + origin.anchor.bottom - sheetAnchor.top - sheetAnchor.bottom) / 2,
      // 2 列では一覧に元の題を残し、右列の題を境界から同じ高さで出す。
      anchorX: inPane && (origin.rect.right <= sheet.left || origin.rect.left >= sheet.right)
        ? 0 : origin.anchor.left - sheetAnchor.left,
    };
  }
  const originX = (origin.rect.left + origin.rect.right) / 2;
  const originY = (origin.rect.top + origin.rect.bottom) / 2;
  return {
    inset, anchored: false, anchorX: 0,
    shiftX: clamp((originX - (sheet.left + sheet.right) / 2) * .06, drift),
    shiftY: clamp((originY - (sheet.top + sheet.bottom) / 2) * .06, drift),
  };
}

export function insetPath(inset: readonly [number, number, number, number]): string {
  return `inset(${inset.map(value => `${Math.round(value * 100) / 100}px`).join(" ")})`;
}

export interface SheetMorph {
  /** 動きが終わるか、打ち切られたときに 1 回だけ呼ばれる。 */
  done: Promise<void>;
  /** その場で終わりの姿にする。 */
  finish(): void;
  /**
   * 開く途中なら、いまの位置から元の部品へ巻き戻す。
   * 巻き戻せたときは、終わりを知らせる Promise と残り時間（ミリ秒）を返す。
   */
  reverse(): { closed: Promise<void>; duration: number } | undefined;
  duration: number;
  /** 動きの種類。スタイル側で背景の出し方を変えるときに使う。 */
  kind?: string;
}

export interface SheetParts {
  dialog: HTMLElement;
  header: HTMLElement;
  body: HTMLElement;
}

function shift(x: number, y: number): string {
  return `translate3d(${Math.round(x * 100) / 100}px, ${Math.round(y * 100) / 100}px, 0)`;
}

/** 元の部品の写しを、シートの中の同じ位置に置く。 */
function mountGhost(dialog: HTMLElement, sheet: Box, origin: MorphOrigin): HTMLElement | undefined {
  const source = origin.ghost;
  if (!source?.isConnected) return;
  const style = getComputedStyle(dialog);
  const clone = source.cloneNode(true) as HTMLElement;
  clone.removeAttribute("id");
  for (const node of clone.querySelectorAll("[id]")) node.removeAttribute("id");
  // 押している間の色や、横に払った位置を持ち越さない。
  const background = getComputedStyle(source).backgroundColor;
  if (background && background !== "rgba(0, 0, 0, 0)" && background !== "transparent") clone.style.background = background;
  clone.style.transform = "none";
  clone.style.transition = "none";
  if (origin.ghostHide) {
    for (const node of clone.querySelectorAll<HTMLElement>(origin.ghostHide)) node.style.visibility = "hidden";
  }
  const ghost = document.createElement("div");
  ghost.className = "morph-ghost";
  ghost.setAttribute("aria-hidden", "true");
  ghost.inert = true;
  ghost.style.left = `${origin.rect.left - sheet.left - (parseFloat(style.borderLeftWidth) || 0)}px`;
  ghost.style.top = `${origin.rect.top - sheet.top - (parseFloat(style.borderTopWidth) || 0)}px`;
  ghost.style.width = `${origin.rect.right - origin.rect.left}px`;
  ghost.style.height = `${origin.rect.bottom - origin.rect.top}px`;
  ghost.append(clone);
  dialog.append(ghost);
  return ghost;
}

/**
 * シートを元の部品の位置から開く、またはそこへ閉じる。
 * 動かせないとき（動きを減らす設定・元の部品が無い）は undefined を返し、呼び出し側の既定の動きに任せる。
 */
export function playSheetMorph(parts: SheetParts, origin: MorphOrigin | undefined, direction: "enter" | "exit"): SheetMorph | undefined {
  const { dialog, header, body } = parts;
  if (!origin || !motionAllowed() || typeof dialog.animate !== "function") return;
  if (origin.tail) return playTailMorph(parts, origin.tail, direction);
  const sheet = dialog.getBoundingClientRect();
  if (sheet.width <= 0 || sheet.height <= 0) return;
  const anchorElement = header.querySelector<HTMLElement>("[data-morph-anchor]") ?? undefined;
  const inPane = dialog.hasAttribute("data-in-pane");
  const geometry = morphGeometry(sheet, origin, origin.anchor ? anchorElement?.getBoundingClientRect() : undefined, inPane);
  const entering = direction === "enter";
  const curve: SpringCurve = springCurve(entering ? "open" : "close");
  const timing: KeyframeAnimationOptions = { duration: curve.duration, easing: curve.easing, fill: entering ? "none" : "forwards" };
  const order = <T,>(from: T, to: T): T[] => entering ? [from, to] : [to, from];
  const animations: Animation[] = [];

  animations.push(dialog.animate(
    order({ clipPath: insetPath(geometry.inset) }, { clipPath: "inset(0px 0px 0px 0px)" }), timing,
  ));
  const offset = shift(geometry.shiftX, geometry.shiftY);
  const rest = shift(0, 0);
  if (geometry.anchored) {
    animations.push(header.animate(order({ transform: offset }, { transform: rest }), timing));
    if (anchorElement && geometry.anchorX) {
      animations.push(anchorElement.animate(
        order({ transform: shift(geometry.anchorX, 0) }, { transform: rest }), timing,
      ));
    }
  }
  animations.push(body.animate(order({ transform: offset }, { transform: rest }), timing));

  // 元の部品に無かった要素は、位置を動かさずに出し入れする。
  const quick = Math.round(curve.duration * (entering ? .42 : .3));
  for (const element of dialog.querySelectorAll<HTMLElement>("[data-morph-fade]")) {
    animations.push(element.animate(order({ opacity: 0 }, { opacity: 1 }), {
      duration: quick, easing: "ease-out", fill: entering ? "backwards" : "forwards",
      delay: entering ? Math.round(curve.duration * .08) : 0,
    }));
  }
  const ghost = inPane ? undefined : mountGhost(dialog, sheet, origin);
  if (ghost) {
    // 写しは見出しと一緒に動き、シートの中身と入れ替わる。
    const swap = Math.round(curve.duration * .4);
    if (geometry.anchored) {
      animations.push(ghost.animate(
        order({ transform: rest }, { transform: shift(-geometry.shiftX, -geometry.shiftY) }), timing,
      ));
    }
    animations.push(ghost.animate(order({ opacity: 1 }, { opacity: 0 }), {
      duration: swap, easing: "ease-out", fill: "both",
      delay: entering ? 0 : curve.duration - swap,
    }));
  } else if (!entering) {
    // 写しが無いときは、閉じ終わりだけシートを薄くして元の部品へ渡す。
    // 開くときは薄くしない。下の画面が透けて二重に見えるため。
    animations.push(dialog.animate([{ opacity: 1 }, { opacity: 1, offset: .74 }, { opacity: 0 }], {
      duration: curve.duration, easing: "linear", fill: "forwards",
    }));
  }

  let settled = false;
  let reversing = false;
  let release!: () => void;
  const done = new Promise<void>((resolve) => { release = resolve; });
  const settle = () => {
    if (settled) return;
    settled = true;
    release();
    // 閉じるときは、呼び出し側がシートを片付けたあとに写しを外す。
    queueMicrotask(() => ghost?.remove());
  };
  const [lead] = animations;
  lead?.finished.then(() => { if (!reversing) settle(); }, () => { if (!reversing) settle(); });
  return {
    done,
    duration: curve.duration,
    finish() {
      for (const animation of animations) {
        try {
          if (entering && !reversing) animation.cancel();
          else animation.finish();
        } catch { /* すでに終わっている */ }
      }
      settle();
    },
    reverse() {
      if (!entering || settled || reversing || lead?.playState !== "running") return;
      reversing = true;
      for (const animation of animations) {
        try {
          // 巻き戻し終わりに、開いた姿へ一瞬戻らないようにする。
          animation.effect?.updateTiming({ fill: "both" });
          animation.reverse();
        } catch { /* すでに終わっている */ }
      }
      const closed = new Promise<void>((resolve) => { lead.finished.then(() => resolve(), () => resolve()); });
      const remaining = Math.max(0, Number(lead.currentTime ?? 0));
      return { closed, duration: remaining };
    },
  };
}
