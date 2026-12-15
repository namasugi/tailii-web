import { motionAllowed, springCurve } from "./spring";

// 確認待ちの帯の出入り。帯は上から開いて下の一覧を押し下げ、消えるときは畳まれて一覧が上がる。
// 帯の中身だけが替わるときは、文だけを入れ替える。

const strips = ".approval-strip:not([data-ghost])";
const closed = "inset(0 0 100% 0)";
const opened = "inset(0 0 0 0)";

export function createBandMotion(stage: () => HTMLElement | undefined) {
  let seeded = false;
  let lastKey: string | undefined;
  let snapshot: { clone: HTMLElement; height: number } | undefined;
  let ghost: HTMLElement | undefined;

  const dropGhost = () => {
    ghost?.remove();
    ghost = undefined;
  };

  return {
    /** 帯の表示が変わった直後に呼ぶ。key は表示中の確認待ち。無ければ undefined。 */
    sync(key: string | undefined): void {
      const section = stage();
      const previous = lastKey;
      const first = !seeded;
      seeded = true;
      lastKey = key;
      if (!section) return;
      const strip = section.querySelector<HTMLElement>(strips);
      const animated = !first && motionAllowed() && typeof section.animate === "function";
      if (strip) {
        dropGhost();
        const height = strip.offsetHeight;
        if (animated && previous === undefined) {
          const curve = springCurve("glide");
          strip.animate(
            [{ marginBottom: `${-height}px`, clipPath: closed }, { marginBottom: "0px", clipPath: opened }],
            { duration: curve.duration, easing: curve.easing },
          );
        } else if (animated && previous !== key) {
          const curve = springCurve("snap");
          strip.querySelector(".approval-copy")?.animate(
            [{ transform: "translate3d(0, 10px, 0)", opacity: 0 }, { transform: "translate3d(0, 0, 0)", opacity: 1 }],
            { duration: curve.duration, easing: curve.easing },
          );
        }
        snapshot = { clone: strip.cloneNode(true) as HTMLElement, height };
        return;
      }
      const last = snapshot;
      snapshot = undefined;
      if (!animated || previous === undefined || !last) return;
      // 消えた帯の写しを同じ場所に置き、畳みながら一覧を上げる。
      dropGhost();
      const leaving = last.clone;
      leaving.dataset.ghost = "";
      leaving.setAttribute("aria-hidden", "true");
      leaving.inert = true;
      section.append(leaving);
      ghost = leaving;
      const curve = springCurve("close");
      const animation = leaving.animate(
        [{ marginBottom: "0px", clipPath: opened }, { marginBottom: `${-last.height}px`, clipPath: closed }],
        { duration: curve.duration, easing: curve.easing, fill: "forwards" },
      );
      const done = () => { if (ghost === leaving) dropGhost(); };
      animation.onfinish = done;
      animation.oncancel = done;
    },
    dispose: dropGhost,
  };
}
