import { motionAllowed, springCurve } from "./spring";

// 押した部品が指の下で少し沈み、離すとばねで戻る。
// 画面ごとに書かず、ここで一括して付ける。飾りではなく「受け取った」の返事なので、全部の操作に同じ量で付ける。

const pressable = "button, summary, a.action-button, [role=button], [role=tab], [role=menuitem]";
// 当たり判定だけの透明なボタンや、指に付いて動く部品には付けない。
// 入力欄まわり（送信・添付）にも付けない。入力の経路には演出を挟まない決まり。
const excluded = ".tail-slot, .kyubi-pose-switch, [data-press=none], [data-press=none] *, .review-drawing, [role=slider],"
  + " .chat-composer *, .direct-api-composer *, [data-keyboard-composer] *";
/** 長い辺が縮む量（px）。部品の大きさによらず、沈む深さをそろえる。 */
const travel = 5;
const touchDelayMs = 55;
const cancelDistance = 10;

/** 部品の長い辺から、押したときの倍率を決める。 */
export function pressScale(width: number, height: number): number {
  const longest = Math.max(width, height, 1);
  return Math.round((1 - Math.min(.07, Math.max(.012, travel / longest))) * 1000) / 1000;
}

interface Press {
  element: HTMLElement;
  pointer: number;
  x: number;
  y: number;
  scale: number;
  timer?: number;
  hold?: Animation;
}

export function bindPressFeedback(): () => void {
  if (typeof document === "undefined") return () => {};
  let press: Press | undefined;

  const sink = (active: Press) => {
    active.timer = undefined;
    active.hold = active.element.animate(
      [{ scale: "1" }, { scale: String(active.scale) }],
      { duration: 110, easing: "cubic-bezier(.2, .7, .3, 1)", fill: "forwards" },
    );
  };

  const release = (pulse: boolean) => {
    const active = press;
    if (!active) return;
    press = undefined;
    const { element, hold } = active;
    if (active.timer !== undefined) {
      window.clearTimeout(active.timer);
      // 沈み始める前に離した短いタップにも、同じ返事を返す。
      if (pulse) {
        const curve = springCurve("snap");
        element.animate(
          [{ scale: "1", easing: "cubic-bezier(.2, .7, .3, 1)" }, { scale: String(active.scale), offset: .3, easing: curve.easing }, { scale: "1" }],
          { duration: Math.round(curve.duration * .9) },
        );
      }
      return;
    }
    if (!hold) return;
    const from = getComputedStyle(element).scale;
    hold.cancel();
    if (!from || from === "none") return;
    const curve = springCurve("snap");
    element.animate([{ scale: from }, { scale: "1" }], { duration: curve.duration, easing: curve.easing });
  };

  const down = (event: PointerEvent) => {
    if (!event.isPrimary || event.button !== 0 || !motionAllowed()) return;
    release(false);
    const target = event.target instanceof Element ? event.target.closest(pressable) : null;
    if (!(target instanceof HTMLElement) || target.matches(excluded) || typeof target.animate !== "function") return;
    if (target.matches(":disabled, [aria-disabled=true]")) return;
    const { width, height } = target.getBoundingClientRect();
    if (width <= 0 || height <= 0) return;
    const next: Press = {
      element: target, pointer: event.pointerId, x: event.clientX, y: event.clientY, scale: pressScale(width, height),
    };
    press = next;
    // 指でなぞって送るときに沈ませないよう、触れてすぐには動かさない。
    if (event.pointerType === "touch") next.timer = window.setTimeout(() => sink(next), touchDelayMs);
    else sink(next);
  };
  const move = (event: PointerEvent) => {
    if (!press || press.pointer !== event.pointerId) return;
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > cancelDistance) release(false);
  };
  const up = (event: PointerEvent) => { if (press?.pointer === event.pointerId) release(true); };
  const cancel = (event: PointerEvent) => { if (press?.pointer === event.pointerId) release(false); };

  document.addEventListener("pointerdown", down, true);
  document.addEventListener("pointermove", move, true);
  document.addEventListener("pointerup", up, true);
  document.addEventListener("pointercancel", cancel, true);
  return () => {
    release(false);
    document.removeEventListener("pointerdown", down, true);
    document.removeEventListener("pointermove", move, true);
    document.removeEventListener("pointerup", up, true);
    document.removeEventListener("pointercancel", cancel, true);
  };
}
