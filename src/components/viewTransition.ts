import { flush } from "solid-js";

type Direction = "forward" | "back";
const running = new WeakMap<HTMLElement, Animation>();

export function withViewTransition(update: () => void, surface: () => HTMLElement | undefined, direction: Direction): void {
  update();
  flush();
  const target = surface();
  if (!target) return;
  running.get(target)?.cancel();
  if (!target.animate || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  // 操作先は先に描画する。画面のコピーを重ねて入力を覆わない。
  const sign = direction === "forward" ? 1 : -1;
  const animation = target.animate([
    { offset: 0, transform: `translate3d(${sign * 17}px, 3px, 0) scale(.995)`, opacity: .58, easing: "cubic-bezier(.16,.65,.26,1)" },
    { offset: .74, transform: `translate3d(${sign * -1.5}px, 0, 0)`, opacity: 1, easing: "ease-out" },
    { offset: 1, transform: "none", opacity: 1 },
  ], { duration: 214 });
  running.set(target, animation);
  const clear = () => { if (running.get(target) === animation) running.delete(target); };
  animation.onfinish = clear;
  animation.oncancel = clear;
}
