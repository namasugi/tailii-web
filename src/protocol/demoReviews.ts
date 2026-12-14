import type { ReviewDeck } from "../domain/reviewCards";
import { t } from "../i18n/locale";
import type { ReviewFile } from "../stores/reviewMediaStore";

export const demoReviewMedia = {
  before: "demo:/elbow-before.webp",
  after: "demo:/elbow-after.webp",
  saves: "demo:/save-preview.html",
  waves: "demo:/wave-preview.html",
} as const;

export const demoAudioPlaySize = 42;
export const demoAudioPlayBottom = 9;

export function createDemoReviewDeck(options: { conversation: string; conversationId: string; title: string; deckId: string }): ReviewDeck {
  const now = new Date().toISOString();
  return { ...options, state: "open", createdAt: now, updatedAt: now, cards: [
    {
      id: "elbow", kind: "look", title: t("肘の重なり", "Elbow overlap"),
      ask: t("肘の重なりは\nこのくらいでいい？", "Does this elbow\noverlap look right?"),
      before: { type: "image", path: demoReviewMedia.before, bytes: 1, mime: "image/webp", width: 550, height: 300, label: t("変更前", "Before") },
      show: [{ type: "image", path: demoReviewMedia.after, bytes: 1, mime: "image/webp", width: 550, height: 300, label: t("今回", "After") }],
      options: [t("もう少し深く重ねる", "Overlap slightly deeper"), t("少し浅くする", "Make overlap shallower"), t("元に戻す", "Revert")],
    },
    {
      id: "save-label", kind: "text", title: t("保存ボタンの文言", "Save button label"),
      ask: t("保存ボタンの文言は\nこれで伝わる？", "Is the save button\nlabel clear enough?"),
      show: [{ type: "html", path: demoReviewMedia.saves, bytes: 1, mime: "text/html", width: 340, label: t("保存ダイアログ", "Save dialog") }],
      options: [t("「保存」だけにする", 'Use just "Save"'), t("閉じる動作を分ける", "Separate close action"), t("別の案を出す", "Suggest another option")],
    },
    {
      id: "wave-player", kind: "look", title: t("再生画面", "Player screen"),
      ask: t("再生画面は\nこれでいい？", "Does this player\nscreen look good?"),
      show: [{ type: "html", path: demoReviewMedia.waves, bytes: 1, mime: "text/html", width: 340, label: t("再生画面", "Player screen") }],
      options: [t("大きくする", "Make it larger"), t("位置を下げる", "Move it lower")],
    },
  ] };
}

function dialogPreview(): string {
  return `<style>
  * { box-sizing: border-box }
  body { margin: 0; font: 700 clamp(12px, 5.3vw, 16px) system-ui; background: #1c1a19; color: #f2ede4 }
  main { min-height: 100vh; display: grid; align-content: center; gap: 12px; padding: 12px clamp(9px, 4vw, 16px) }
  p { margin: 0 }
  nav { display: flex; justify-content: space-between; align-items: center; gap: 4px }
  button { color: inherit; font: inherit; background: transparent; border: 0; padding: 9px clamp(3px, 2vw, 10px); white-space: nowrap }
  .save { color: #0a0908; background: #ff3d8b; padding-inline: clamp(10px, 4vw, 16px);
    clip-path: polygon(7% 0, 100% 0, 93% 100%, 0 100%) }
</style>
<main>
  <p>${t("変更を保存しますか？", "Save your changes?")}</p>
  <nav><button>${t("キャンセル", "Cancel")}</button><button class="save">${t("保存して閉じる", "Save & Close")}</button></nav>
</main>`;
}

function audioPreview(cover: string, waveform: string, previous: string, play: string, next: string): string {
  return `<style>
    * { box-sizing: border-box }
    body { margin: 0; font: 700 16px system-ui; color: #11100f; background: #f2ede4 }
    main { display: grid; justify-items: center; align-content: start; min-height: 100vh; padding: 6px 12px 0; gap: 5px }
    h2 { font-size: 23px; line-height: 1.05; margin: 2px 0 0 }
    .cover { display: block; width: min(170px, 70vw); height: auto; aspect-ratio: 1; object-fit: cover }
    .waveform { display: block; width: min(230px, 90vw); height: 16px; object-fit: fill }
    nav { position: absolute; inset: auto 0 ${demoAudioPlayBottom}px; display: flex; justify-content: center; align-items: center; gap: 25px }
    button { display: grid; place-items: center; padding: 6px; border: 0; color: inherit; background: transparent }
    .play { width: ${demoAudioPlaySize}px; height: ${demoAudioPlaySize}px; border-radius: 50%; background: #11100f }
    .play img { filter: invert(1); translate: 1px 0 }
    button img { width: 22px; height: 22px }
  </style>
  <main>
    <img class="cover" src="${cover}" alt="${t("朱色の太陽と波の木版画", "Woodblock print of vermilion sun and waves")}" width="170" height="170">
    <h2>${t("波の音", "Sound of Waves")}</h2>
    <img class="waveform" src="${waveform}" alt="">
    <nav><button aria-label="${t("前の曲", "Previous track")}"><img src="${previous}" alt=""></button>
      <button class="play" aria-label="${t("再生", "Play")}"><img src="${play}" alt=""></button>
      <button aria-label="${t("次の曲", "Next track")}"><img src="${next}" alt=""></button></nav>
  </main>`;
}

async function bundledFile(path: string, signal: AbortSignal): Promise<Blob> {
  const response = await fetch(import.meta.env.BASE_URL + path, { signal });
  if (!response.ok) throw new Error(t("デモの素材を読み込めませんでした。", "Could not load demo assets."));
  return response.blob();
}

async function dataImage(path: string, mime: string, signal: AbortSignal): Promise<string> {
  const blob = await bundledFile(path, signal);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let data = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    data += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return "data:" + mime + ";base64," + btoa(data);
}

export async function loadDemoReviewMedia(asset: ReviewFile, signal: AbortSignal): Promise<Blob> {
  switch (asset.path) {
    case demoReviewMedia.before: return bundledFile("review-demo/elbow-before.webp", signal);
    case demoReviewMedia.after: return bundledFile("review-demo/elbow-after.webp", signal);
    case demoReviewMedia.saves: return new Blob([dialogPreview()], { type: "text/html" });
    case demoReviewMedia.waves: {
      const [cover, waveform, previous, play, next] = await Promise.all([
        dataImage("review-demo/waves.webp", "image/webp", signal),
        dataImage("review-demo/waveform.webp", "image/webp", signal),
        dataImage("review-icons/player-skip-back-filled.svg", "image/svg+xml", signal),
        dataImage("review-icons/player-play-filled.svg", "image/svg+xml", signal),
        dataImage("review-icons/player-skip-forward-filled.svg", "image/svg+xml", signal),
      ]);
      return new Blob([audioPreview(cover, waveform, previous, play, next)], { type: "text/html" });
    }
    default: throw new Error(t("デモの素材を読み込めませんでした。", "Could not load demo assets."));
  }
}
