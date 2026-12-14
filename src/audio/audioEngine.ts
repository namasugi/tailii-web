import type { Locale } from "../i18n/locale";
import { mouthLevel } from "../kyubi/lab/localAudio";
import {
  emptyAudioManifest,
  SFX_IDS,
  VOICE_CATALOG,
  VOICE_IDS,
  type AudioManifest,
  type SfxId,
  type VoiceId,
} from "./catalog";
import { playSynthSfx } from "./sfxSynth";

export interface AudioEngineOptions {
  baseUrl?: string;
  fetch?: typeof fetch;
  AudioContext?: new () => AudioContext;
  now?: () => number;
  defaultVoiceCooldownMs?: number;
}

export interface PlaySfxResult {
  played: boolean;
  source: "asset" | "synth" | "none";
}

export interface PlayVoiceOptions {
  force?: boolean;
  cooldownMs?: number;
}

export interface PlayVoiceResult {
  played: boolean;
  source: "asset" | "missing" | "cooldown" | "muted";
  text: string;
}

const SFX_ID_SET: ReadonlySet<string> = new Set(SFX_IDS);
const VOICE_ID_SET: ReadonlySet<string> = new Set(VOICE_IDS);

function clampVolume(volume: number): number {
  if (!Number.isFinite(volume)) return 0;
  return Math.max(0, Math.min(1, volume));
}

function normalizeBaseUrl(raw?: string): string {
  const value = raw ?? (typeof import.meta !== "undefined" ? import.meta.env?.BASE_URL : undefined) ?? "/";
  return value.endsWith("/") ? value : `${value}/`;
}

function sanitizePath(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().replace(/^\/+/, "");
  if (!trimmed || trimmed.includes("..")) return undefined;
  return trimmed;
}

function parseManifest(raw: unknown): AudioManifest {
  const manifest = emptyAudioManifest();
  if (!raw || typeof raw !== "object") return manifest;
  const record = raw as Record<string, unknown>;
  if (record.version !== 1) return manifest;

  if (record.sfx && typeof record.sfx === "object") {
    for (const [key, value] of Object.entries(record.sfx as Record<string, unknown>)) {
      if (!SFX_ID_SET.has(key)) continue;
      const clean = sanitizePath(value);
      if (clean) manifest.sfx[key as SfxId] = clean;
    }
  }

  if (record.voice && typeof record.voice === "object") {
    const voiceObj = record.voice as Record<string, unknown>;
    for (const loc of ["ja", "en"] as const) {
      const bucket = voiceObj[loc];
      if (!bucket || typeof bucket !== "object") continue;
      for (const [key, value] of Object.entries(bucket as Record<string, unknown>)) {
        if (!VOICE_ID_SET.has(key)) continue;
        const clean = sanitizePath(value);
        if (clean) manifest.voice[loc][key as VoiceId] = clean;
      }
    }
  }

  return manifest;
}

function resolveAudioContextCtor(injected?: new () => AudioContext): (new () => AudioContext) | undefined {
  if (injected) return injected;
  const g = globalThis as { AudioContext?: new () => AudioContext; webkitAudioContext?: new () => AudioContext };
  return g.AudioContext ?? g.webkitAudioContext;
}

export function createAudioEngine(options: AudioEngineOptions = {}) {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const fetchImpl = options.fetch ?? (typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : undefined);
  const now = options.now ?? (() => Date.now());
  const defaultVoiceCooldownMs = options.defaultVoiceCooldownMs ?? 800;

  let manifest: AudioManifest = emptyAudioManifest();
  let manifestLoaded = false;
  let manifestPromise: Promise<AudioManifest> | undefined;

  let context: AudioContext | undefined;
  let resumeInFlight: { ctx: AudioContext; promise: Promise<void> } | undefined;
  let voiceAnalyser: AnalyserNode | undefined;
  const voiceSamples = new Float32Array(1024);

  const bufferCache = new Map<string, AudioBuffer>();
  const pendingBuffers = new Map<string, Promise<AudioBuffer | undefined>>();

  let activeVoiceSource: AudioBufferSourceNode | undefined;
  let activeVoiceGain: GainNode | undefined;
  let speaking = false;
  let voiceSeq = 0;
  let voiceRequestSeq = 0;
  const lastVoicePlayedAt = new Map<string, number>();
  let disposed = false;

  function assetUrl(relPath: string): string {
    return `${baseUrl}audio/${relPath.replace(/^\/+/, "")}`;
  }

  function resetContext(): void {
    stopVoice();
    resumeInFlight = undefined;
    if (voiceAnalyser) {
      try {
        voiceAnalyser.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      voiceAnalyser = undefined;
    }
    bufferCache.clear();
    pendingBuffers.clear();
    if (context) {
      const stale = context;
      context = undefined;
      if (stale.state !== "closed") {
        void stale.close().catch(() => {});
      }
    }
  }

  function ensureContext(): AudioContext | undefined {
    if (disposed) return undefined;
    if (context && context.state !== "closed") return context;
    if (context?.state === "closed") resetContext();
    const Ctor = resolveAudioContextCtor(options.AudioContext);
    if (!Ctor) return undefined;
    try {
      context = new Ctor();
      return context;
    } catch {
      return undefined;
    }
  }

  function ensureVoiceAnalyser(ctx: AudioContext): AnalyserNode {
    if (!voiceAnalyser) {
      voiceAnalyser = ctx.createAnalyser();
      voiceAnalyser.fftSize = voiceSamples.length;
      voiceAnalyser.connect(ctx.destination);
    }
    return voiceAnalyser;
  }

  async function resumeContext(ctx: AudioContext, waitMs = 250): Promise<void> {
    if (disposed) return;
    // Covers standard "suspended" as well as WebKit/iOS Safari's "interrupted" state after app/tab switch.
    if ((ctx.state as string) === "running" || (ctx.state as string) === "closed") return;
    let resuming: Promise<void>;
    if (resumeInFlight && resumeInFlight.ctx === ctx) {
      resuming = resumeInFlight.promise;
    } else {
      resuming = Promise.resolve()
        .then(() => ctx.resume())
        .catch(() => {})
        .finally(() => {
          if (resumeInFlight?.promise === resuming) resumeInFlight = undefined;
        });
      resumeInFlight = { ctx, promise: resuming };
    }
    if (waitMs <= 0) {
      await resuming;
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      resuming,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, waitMs);
      }),
    ]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
  }

  async function ensureRunningContext(waitMs = 250): Promise<AudioContext | undefined> {
    let ctx = ensureContext();
    if (!ctx) return undefined;
    if ((ctx.state as string) === "running") return ctx;
    await resumeContext(ctx, waitMs);
    if (disposed) return undefined;
    if ((ctx.state as string) === "closed") {
      resetContext();
      ctx = ensureContext();
      if (!ctx) return undefined;
      if ((ctx.state as string) !== "running") {
        await resumeContext(ctx, waitMs);
        if (disposed) return undefined;
      }
    }
    return (ctx.state as string) === "running" ? ctx : undefined;
  }

  async function unlock(): Promise<void> {
    if (disposed) return;
    const ctx = ensureContext();
    if (!ctx) return;
    if ((ctx.state as string) === "running") return;
    await resumeContext(ctx, 250);
    // If the AudioContext remains stuck closed after resume, recreate cleanly for the next play.
    if ((ctx.state as string) === "closed") {
      resetContext();
    }
  }

  function onVisibilityChange(): void {
    if (disposed || typeof document === "undefined") return;
    if (document.hidden) {
      stopVoice();
    } else if (context) {
      void unlock();
    }
  }

  function onForeground(): void {
    if (disposed) return;
    if (context && (context.state as string) !== "running") {
      void unlock();
    }
  }

  const hasDoc = typeof document !== "undefined" && typeof document.addEventListener === "function";
  const hasWin = typeof window !== "undefined" && typeof window.addEventListener === "function";
  if (hasDoc) document.addEventListener("visibilitychange", onVisibilityChange);
  if (hasWin) {
    window.addEventListener("pageshow", onForeground);
    window.addEventListener("focus", onForeground);
  }

  async function loadManifest(forceReload = false): Promise<AudioManifest> {
    if (disposed) return manifest;
    if (manifestLoaded && !forceReload) return manifest;
    if (manifestPromise && !forceReload) return manifestPromise;

    if (forceReload) bufferCache.clear();

    const task = (async (): Promise<AudioManifest> => {
      if (!fetchImpl) {
        manifest = emptyAudioManifest();
        manifestLoaded = true;
        return manifest;
      }
      try {
        const response = await fetchImpl(`${baseUrl}audio/manifest.json`, { cache: forceReload ? "no-cache" : "default" });
        if (!response.ok) {
          manifest = emptyAudioManifest();
        } else {
          const json: unknown = await response.json();
          manifest = parseManifest(json);
        }
      } catch {
        manifest = emptyAudioManifest();
      }
      manifestLoaded = true;
      return manifest;
    })().finally(() => {
      if (manifestPromise === task) manifestPromise = undefined;
    });

    manifestPromise = task;
    return task;
  }

  async function loadBuffer(ctx: AudioContext, url: string): Promise<AudioBuffer | undefined> {
    const cached = bufferCache.get(url);
    if (cached) return cached;

    const inflight = pendingBuffers.get(url);
    if (inflight) return inflight;
    if (!fetchImpl) return undefined;

    let task!: Promise<AudioBuffer | undefined>;
    task = (async (): Promise<AudioBuffer | undefined> => {
      try {
        const response = await fetchImpl(url);
        if (!response.ok) return undefined;
        const arrayBuffer = await response.arrayBuffer();
        if (disposed || context !== ctx || arrayBuffer.byteLength === 0) return undefined;
        const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
        if (!disposed && context === ctx) bufferCache.set(url, decoded);
        return context === ctx ? decoded : undefined;
      } catch {
        return undefined;
      } finally {
        if (pendingBuffers.get(url) === task) pendingBuffers.delete(url);
      }
    })();

    pendingBuffers.set(url, task);
    return task;
  }

  function stopVoice(): void {
    ++voiceSeq;
    ++voiceRequestSeq;
    speaking = false;
    const source = activeVoiceSource;
    const gain = activeVoiceGain;
    activeVoiceSource = undefined;
    activeVoiceGain = undefined;
    if (source) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Already stopped or never started.
      }
      try {
        source.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
    }
    if (gain) {
      try {
        gain.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
    }
  }

  async function playSfx(id: SfxId, volume: number): Promise<PlaySfxResult> {
    const clamped = clampVolume(volume);
    if (disposed || clamped <= 0) return { played: false, source: "none" };

    if (!manifestLoaded) await loadManifest();
    if (disposed) return { played: false, source: "none" };

    const ctx = await ensureRunningContext(250);
    if (!ctx || disposed) return { played: false, source: "none" };

    const relPath = manifest.sfx[id];
    if (relPath) {
      const buffer = await loadBuffer(ctx, assetUrl(relPath));
      if (disposed || context !== ctx || (ctx.state as string) !== "running") return { played: false, source: "none" };
      if (buffer) {
        try {
          const source = ctx.createBufferSource();
          const gain = ctx.createGain();
          source.buffer = buffer;
          gain.gain.value = clamped;
          source.connect(gain);
          gain.connect(ctx.destination);
          source.onended = () => {
            try {
              source.disconnect();
              gain.disconnect();
            } catch {
              // Ignore disconnect errors.
            }
          };
          source.start(0);
          return { played: true, source: "asset" };
        } catch {
          // Fall through to procedural Web Audio synth.
        }
      }
    }

    try {
      playSynthSfx(ctx, id, clamped);
      return { played: true, source: "synth" };
    } catch {
      return { played: false, source: "none" };
    }
  }

  async function playVoice(
    id: VoiceId,
    loc: Locale,
    volume: number,
    playOptions: PlayVoiceOptions = {},
  ): Promise<PlayVoiceResult> {
    const text = VOICE_CATALOG[id].text[loc];
    const clamped = clampVolume(volume);
    if (disposed || clamped <= 0) return { played: false, source: "muted", text };

    const key = `${loc}:${id}`;
    const cooldownMs = playOptions.cooldownMs ?? defaultVoiceCooldownMs;
    const timestamp = now();
    if (!playOptions.force && cooldownMs > 0) {
      const last = lastVoicePlayedAt.get(key);
      if (last !== undefined && timestamp - last < cooldownMs) {
        return { played: false, source: "cooldown", text };
      }
    }

    const requestTicket = ++voiceRequestSeq;
    if (!manifestLoaded) await loadManifest();
    if (disposed || voiceRequestSeq !== requestTicket) return { played: false, source: "muted", text };

    const relPath = manifest.voice[loc][id];
    if (!relPath) {
      lastVoicePlayedAt.set(key, now());
      stopVoice();
      return { played: false, source: "missing", text };
    }

    const ctx = await ensureRunningContext(250);
    if (disposed || voiceRequestSeq !== requestTicket) return { played: false, source: "muted", text };
    if (!ctx) {
      // AudioContext が利用不可（未対応環境）の場合は missing、一時停止/中断中なら muted で無音終了し次回タップ時の遅延暴発を防ぐ。
      if (!context) {
        lastVoicePlayedAt.set(key, now());
        stopVoice();
        return { played: false, source: "missing", text };
      }
      return { played: false, source: "muted", text };
    }

    stopVoice();
    const currentSeq = voiceSeq;
    const currentTicket = voiceRequestSeq;
    lastVoicePlayedAt.set(key, now());

    const buffer = await loadBuffer(ctx, assetUrl(relPath));
    if (disposed || currentSeq !== voiceSeq || currentTicket !== voiceRequestSeq) {
      return { played: false, source: "muted", text };
    }
    if (!buffer) {
      return { played: false, source: "missing", text };
    }
    if (context !== ctx || (ctx.state as string) !== "running") {
      return { played: false, source: "muted", text };
    }

    try {
      const analyser = ensureVoiceAnalyser(ctx);
      const source = ctx.createBufferSource();
      const gain = ctx.createGain();
      source.buffer = buffer;
      gain.gain.value = clamped;
      source.connect(gain);
      gain.connect(analyser);

      activeVoiceSource = source;
      activeVoiceGain = gain;
      speaking = true;

      source.onended = () => {
        if (activeVoiceSource === source) {
          activeVoiceSource = undefined;
          activeVoiceGain = undefined;
          speaking = false;
        }
        try {
          source.disconnect();
          gain.disconnect();
        } catch {
          // Ignore disconnect errors.
        }
      };

      source.start(0);
      return { played: true, source: "asset", text };
    } catch {
      stopVoice();
      return { played: false, source: "missing", text };
    }
  }

  function voiceAmplitude(): number {
    if (!speaking || !voiceAnalyser || context?.state !== "running") return 0;
    voiceAnalyser.getFloatTimeDomainData(voiceSamples);
    return mouthLevel(voiceSamples);
  }

  function isSpeakingVoice(): boolean {
    return speaking;
  }

  function getManifest(): AudioManifest {
    return manifest;
  }

  function isManifestLoaded(): boolean {
    return manifestLoaded;
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    if (hasDoc) document.removeEventListener("visibilitychange", onVisibilityChange);
    if (hasWin) {
      window.removeEventListener("pageshow", onForeground);
      window.removeEventListener("focus", onForeground);
    }
    resetContext();
  }

  return {
    unlock,
    loadManifest,
    getManifest,
    isManifestLoaded,
    playSfx,
    playVoice,
    stopVoice,
    voiceAmplitude,
    isSpeakingVoice,
    dispose,
  };
}

export type AudioEngine = ReturnType<typeof createAudioEngine>;
