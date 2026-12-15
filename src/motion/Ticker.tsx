import { createEffect } from "solid-js";
import { motionAllowed, springCurve } from "./spring";

/**
 * 変わった数字を、増えたら下から・減ったら上から転がして入れ替える。
 * 最初の表示では動かさない。
 */
export function Ticker(props: { value: number | string; class?: string; "aria-hidden"?: "true" }) {
  let element!: HTMLSpanElement;
  let previous: number | string | undefined;
  createEffect(() => props.value, (value) => {
    const before = previous;
    previous = value;
    if (before === undefined || before === value || !element?.isConnected || !motionAllowed()) return;
    const up = Number.parseFloat(String(value)) >= Number.parseFloat(String(before));
    const curve = springCurve("snap");
    for (const animation of element.getAnimations()) animation.cancel();
    element.animate(
      [{ transform: `translate3d(0, ${up ? 62 : -62}%, 0)`, opacity: 0 }, { transform: "translate3d(0, 0, 0)", opacity: 1 }],
      { duration: curve.duration, easing: curve.easing },
    );
  });
  return <span class={["ticker", props.class]} ref={element} aria-hidden={props["aria-hidden"]}>{props.value}</span>;
}
