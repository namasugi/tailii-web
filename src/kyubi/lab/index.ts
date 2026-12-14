import { t } from "../../i18n/locale";
import type { State } from "../kyubi-rig.mjs";
import { createLocalAudio, type AudioStatus } from "./localAudio";
import { createPreview } from "./preview";
import "./lab.css";

const elements = new AbortController();
const { signal } = elements;
const motion = matchMedia("(prefers-reduced-motion: reduce)");
const lookPad = document.querySelector<HTMLElement>("#look-pad")!;
const lookValue = document.querySelector("#look-value")!;
const mouth = document.querySelector<HTMLInputElement>("#mouth")!;
const mouthValue = document.querySelector("#mouth-value")!;
const tint = document.querySelector<HTMLInputElement>("#tint")!;
const tintValue = document.querySelector("#tint-value")!;
const fileInput = document.querySelector<HTMLInputElement>("#audio-file")!;
const transport = document.querySelector<HTMLElement>("#audio-transport")!;
const play = document.querySelector<HTMLButtonElement>("#audio-play")!;
const stop = document.querySelector<HTMLButtonElement>("#audio-stop")!;
const clear = document.querySelector<HTMLButtonElement>("#audio-clear")!;
const meter = document.querySelector<HTMLElement>("#audio-meter")!;
const meterBar = meter.querySelector("span")!;
const audioStatus = document.querySelector("#audio-status")!;
const expressions = [...document.querySelectorAll<HTMLButtonElement>("[data-expression]")];
const previews = (["stand", "lie"] as const).map((stance) =>
  createPreview(document.querySelector<HTMLElement>(`[data-pose=${stance}]`)!, stance, requestDraw),
);

let expression = "jito";
let look = { x: 0, y: 0 };
let pointer: number | undefined;
let playingAudio = false;
let amplitude = 0;
let renderedTint = 0;
let renderedMouth: number | undefined;
let frame: number | undefined;
let lastFrame: number | undefined;
const audio = createLocalAudio(syncAudioControls);

function smooth(current: number, target: number, ms: number, timeConstant: number) {
  if (motion.matches || Math.abs(current - target) < .002) return target;
  return current + (target - current) * (1 - Math.exp(-ms / timeConstant));
}

function requestDraw() {
  if (frame === undefined && !signal.aborted && !document.hidden) frame = requestAnimationFrame(draw);
}

function draw(now: number) {
  frame = undefined;
  const elapsed = lastFrame === undefined ? 16 : Math.min(50, now - lastFrame);
  lastFrame = now;
  const audioTarget = playingAudio ? audio.amplitude() : 0;
  amplitude = smooth(amplitude, audioTarget, elapsed, amplitude < audioTarget ? 30 : 100);
  if (playingAudio) meterBar.style.transform = `scaleX(${amplitude})`;
  const aperture = mouth.valueAsNumber;
  renderedMouth = aperture < 0 ? undefined : smooth(renderedMouth ?? 0, aperture / 100, elapsed, 45);
  renderedTint = smooth(renderedTint, tint.valueAsNumber / 100, elapsed, 55);
  const state: State = {
    mood: "idle",
    expression,
    look,
    mouthOpen: playingAudio ? amplitude : renderedMouth,
    tint: renderedTint,
  };
  for (const preview of previews) preview.draw(now, state);
  if (playingAudio || (!motion.matches && previews.some((preview) => preview.drawable()))) requestDraw();
}

function updateMouthReadout() {
  const value = mouth.valueAsNumber;
  const text = playingAudio
    ? t("音声に同期中", "Synced to audio")
    : value < 0 ? t("表情に連動", "Follows expression") : `${value}%`;
  mouthValue.textContent = text;
  mouth.setAttribute("aria-valuetext", text);
  requestDraw();
}

function syncAudioControls({ name, playback, message, canPlay }: AudioStatus) {
  playingAudio = playback === "playing";
  if (!playingAudio) {
    amplitude = 0;
    meterBar.style.transform = "scaleX(0)";
  }
  mouth.disabled = playingAudio;
  transport.hidden = !name;
  meter.hidden = !playingAudio;
  play.disabled = !canPlay;
  play.textContent = playingAudio || playback === "starting" ? t("一時停止", "Pause") : t("再生", "Play");
  stop.disabled = !canPlay || playback === "ready";
  audioStatus.textContent = name ? `${name}${t("・", " · ")}${message}` : message;
  updateMouthReadout();
}

function setLook(x: number, y: number) {
  look = { x: Math.min(1, Math.max(-1, x)), y: Math.min(1, Math.max(-1, y)) };
  lookPad.style.setProperty("--look-x", `${(1 + look.x) * 50}%`);
  lookPad.style.setProperty("--look-y", `${(1 + look.y) * 50}%`);
  lookValue.textContent = `X ${look.x.toFixed(2)}　Y ${look.y.toFixed(2)}`;
  requestDraw();
}

function pointAt(event: PointerEvent) {
  const bounds = lookPad.getBoundingClientRect();
  setLook(2 * (event.clientX - bounds.left) / bounds.width - 1, 2 * (event.clientY - bounds.top) / bounds.height - 1);
}

lookPad.addEventListener("pointerdown", (event) => {
  if (pointer !== undefined || event.button !== 0) return;
  pointer = event.pointerId;
  lookPad.setPointerCapture(pointer);
  lookPad.focus({ preventScroll: true });
  pointAt(event);
}, { signal });
lookPad.addEventListener("pointermove", (event) => {
  if (pointer === event.pointerId) pointAt(event);
}, { signal });
lookPad.addEventListener("lostpointercapture", (event) => {
  if (pointer === event.pointerId) pointer = undefined;
}, { signal });
lookPad.addEventListener("keydown", (event) => {
  const step = event.shiftKey ? .25 : .1;
  switch (event.key) {
    case "ArrowLeft": setLook(look.x - step, look.y); break;
    case "ArrowRight": setLook(look.x + step, look.y); break;
    case "ArrowUp": setLook(look.x, look.y - step); break;
    case "ArrowDown": setLook(look.x, look.y + step); break;
    case "Home": setLook(0, 0); break;
    default: return;
  }
  event.preventDefault();
}, { signal });
document.querySelector("#look-center")!.addEventListener("click", () => setLook(0, 0), { signal });
for (const button of expressions) {
  button.addEventListener("click", () => {
    expression = button.dataset.expression!;
    for (const option of expressions) option.setAttribute("aria-pressed", String(option === button));
    requestDraw();
  }, { signal });
}
mouth.addEventListener("input", updateMouthReadout, { signal });
tint.addEventListener("input", () => {
  const value = tint.valueAsNumber;
  const text = value === 0
    ? t("中立", "Neutral")
    : `${value < 0 ? t("寒色", "Cool") : t("暖色", "Warm")} ${Math.abs(value)}%`;
  tintValue.textContent = text;
  tint.setAttribute("aria-valuetext", text);
  requestDraw();
}, { signal });
fileInput.addEventListener("change", () => {
  const file = fileInput.files?.[0];
  if (file) audio.select(file);
  fileInput.value = "";
}, { signal });
play.addEventListener("click", audio.toggle, { signal });
stop.addEventListener("click", audio.stop, { signal });
clear.addEventListener("click", () => {
  audio.clear();
  fileInput.focus();
}, { signal });

function updateMotion() {
  for (const preview of previews) preview.setMotion(motion.matches);
  requestDraw();
}

function cancelDraw() {
  if (frame !== undefined) cancelAnimationFrame(frame);
  frame = undefined;
  lastFrame = undefined;
}

function dispose() {
  elements.abort();
  cancelDraw();
  audio.dispose();
  for (const preview of previews) preview.dispose();
}

motion.addEventListener("change", updateMotion, { signal });
document.addEventListener("visibilitychange", () => {
  if (document.hidden) cancelDraw();
  else requestDraw();
}, { signal });
window.addEventListener("pagehide", (event) => {
  if (event.persisted) audio.pause();
  else dispose();
}, { signal });
import.meta.hot?.dispose(dispose);
updateMotion();
