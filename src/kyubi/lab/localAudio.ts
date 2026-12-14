import { t } from "../../i18n/locale";

type Playback = "empty" | "ready" | "starting" | "playing" | "paused" | "ended" | "error";

export interface AudioStatus {
  name: string;
  playback: Playback;
  message: string;
  canPlay: boolean;
}

export function mouthLevel(samples: Float32Array): number {
  let energy = 0;
  for (const sample of samples) energy += sample * sample;
  const rms = Math.sqrt(energy / Math.max(1, samples.length));
  return Math.sqrt(Math.min(1, Math.max(0, (rms - .008) * 4.8)));
}

export function createLocalAudio(onChange: (status: AudioStatus) => void) {
  const media = new Audio();
  const listeners = new AbortController();
  media.preload = "metadata";
  let context: AudioContext | undefined;
  let source: MediaElementAudioSourceNode | undefined;
  let analyser: AnalyserNode | undefined;
  const samples = new Float32Array(1024);
  let url: string | undefined;
  let name = "";
  let playback: Playback = "empty";
  let playable = false;
  let attempt = 0;

  function publish(next: Playback, message: string) {
    playback = next;
    onChange({ name, playback, message, canPlay: playable });
  }

  function active() {
    return playback === "playing" || playback === "starting";
  }

  function unload() {
    ++attempt;
    media.pause();
    if (url) {
      media.removeAttribute("src");
      media.load();
      URL.revokeObjectURL(url);
      url = undefined;
    }
    name = "";
    playable = false;
  }

  async function play() {
    if (!playable || active()) return;
    const currentAttempt = ++attempt;
    publish("starting", t("再生を準備中", "Preparing playback"));
    try {
      if (!context) {
        context = new AudioContext();
        analyser = context.createAnalyser();
        analyser.fftSize = samples.length;
        source = context.createMediaElementSource(media);
        source.connect(analyser);
        analyser.connect(context.destination);
      }
      if (media.ended) media.currentTime = 0;
      // Start both while the user's click is still active.
      await Promise.all([context.resume(), media.play()]);
      if (currentAttempt === attempt) publish("playing", t("再生中・口に同期", "Playing · lip-synced"));
    } catch {
      if (currentAttempt !== attempt) return;
      media.pause();
      if (!source) {
        if (context) void context.close().catch(() => {});
        context = undefined;
        analyser = undefined;
      }
      publish("error", t("再生できませんでした", "Could not play audio"));
    }
  }

  function pause() {
    if (!active()) return;
    ++attempt;
    media.pause();
    publish("paused", t("一時停止中", "Paused"));
  }

  media.addEventListener("pause", () => {
    if (!media.ended && media.paused && active()) pause();
  }, { signal: listeners.signal });
  media.addEventListener("ended", () => {
    if (!media.ended || !active()) return;
    ++attempt;
    publish("ended", t("再生終了", "Playback finished"));
  }, { signal: listeners.signal });
  media.addEventListener("error", () => {
    if (!url || !media.error) return;
    ++attempt;
    playable = false;
    publish("error", t("音声を読み込めませんでした", "Could not load audio"));
  }, { signal: listeners.signal });

  return {
    select(file: File) {
      unload();
      name = file.name;
      if (!file.size) {
        publish("error", t("空の音声ファイルです", "Empty audio file"));
        return;
      }
      url = URL.createObjectURL(file);
      media.src = url;
      playable = true;
      publish("ready", t("再生できます", "Ready to play"));
    },
    toggle() {
      if (active()) pause();
      else void play();
    },
    pause,
    stop() {
      if (!playable) return;
      ++attempt;
      media.pause();
      media.currentTime = 0;
      publish("ready", t("停止中", "Stopped"));
    },
    clear() {
      unload();
      publish("empty", t("音声はこの端末内で再生します。", "Audio plays locally on this device."));
    },
    amplitude() {
      if (!analyser || context?.state !== "running" || playback !== "playing" || media.paused || media.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) return 0;
      analyser.getFloatTimeDomainData(samples);
      return mouthLevel(samples);
    },
    dispose() {
      listeners.abort();
      unload();
      source?.disconnect();
      analyser?.disconnect();
      if (context) void context.close().catch(() => {});
    },
  };
}
