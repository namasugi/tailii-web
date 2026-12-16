import { t } from "../../i18n/locale";
import type { KyubiRig, State } from "../kyubi-rig.mjs";

type Stance = "stand" | "lie";

export function createPreview(figure: HTMLElement, stance: Stance, redraw: () => void) {
  const canvas = figure.querySelector("canvas")!;
  const image = figure.querySelector("img")!;
  const status = figure.querySelector<HTMLElement>("[data-status]")!;
  const listeners = new AbortController();
  let rig: KyubiRig | undefined;
  let desiredMotion: boolean | undefined;
  let loading = false;
  let lost = false;
  let misses = 0;
  let fallbackFailed = image.complete && !image.naturalWidth;
  let measuredWidth = 0;
  let measuredHeight = 0;

  function show(mode: "ready" | "loading" | "fallback" | "missing") {
    if (figure.dataset.mode === mode) return;
    figure.dataset.mode = mode;
    status.textContent = {
      ready: "",
      loading: t("読み込み中", "Loading"),
      fallback: t("静止画表示", "Static preview"),
      missing: t("表示できません", "Unavailable"),
    }[mode];
  }

  function fallback() {
    show(fallbackFailed ? "missing" : "fallback");
  }

  function measure() {
    const bounds = canvas.getBoundingClientRect();
    measuredWidth = bounds.width;
    measuredHeight = bounds.height;
    redraw();
  }

  async function load(reducedMotion: boolean) {
    loading = true;
    show("loading");
    try {
      const { mount } = await import("../kyubi-rig.mjs");
      if (desiredMotion !== reducedMotion) return;
      const options = {
        stance,
        reducedMotion,
        partUrl: (id: string) => `${import.meta.env.BASE_URL}kyubi/model/parts/${encodeURIComponent(id)}.webp`,
      };
      const mounted = await mount(canvas, options);
      if (desiredMotion === reducedMotion) rig = mounted;
      else mounted.dispose();
    } catch {
      if (desiredMotion === reducedMotion) fallback();
    } finally {
      loading = false;
      if (!lost && desiredMotion !== undefined && desiredMotion !== reducedMotion) void load(desiredMotion);
      redraw();
    }
  }

  function drawable() {
    return !!rig && !lost && misses < 3;
  }

  canvas.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    lost = true;
    fallback();
  }, { signal: listeners.signal });
  canvas.addEventListener("webglcontextrestored", () => {
    lost = false;
    misses = 0;
    if (!rig && !loading && desiredMotion !== undefined) void load(desiredMotion);
    redraw();
  }, { signal: listeners.signal });
  image.addEventListener("error", () => {
    fallbackFailed = true;
    if (figure.dataset.mode === "fallback") fallback();
  }, { signal: listeners.signal });
  const resize = new ResizeObserver(measure);
  resize.observe(canvas);
  window.addEventListener("resize", measure, { signal: listeners.signal });

  return {
    setMotion(reducedMotion: boolean) {
      if (reducedMotion === desiredMotion) return;
      desiredMotion = reducedMotion;
      rig?.dispose();
      rig = undefined;
      misses = 0;
      if (!loading && !lost) void load(reducedMotion);
    },
    drawable,
    draw(now: number, state: State) {
      if (!rig || !drawable() || !measuredWidth || !measuredHeight) return;
      const scale = Math.min(2, window.devicePixelRatio || 1);
      const width = Math.round(measuredWidth * scale);
      const height = Math.round(measuredHeight * scale);
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      try {
        if (rig.frame(now, state)) {
          misses = 0;
          show("ready");
        } else {
          fallback();
          if (++misses < 3) redraw();
        }
      } catch {
        rig.dispose();
        rig = undefined;
        fallback();
      }
    },
    dispose() {
      desiredMotion = undefined;
      listeners.abort();
      resize.disconnect();
      rig?.dispose();
      rig = undefined;
    },
  };
}
