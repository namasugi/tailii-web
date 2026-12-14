import { createSignal } from "solid-js";
import { createAudioEngine, type AudioEngine, type PlaySfxResult, type PlayVoiceResult } from "../audio/audioEngine";
import {
  emptyAudioManifest,
  VOICE_CATALOG,
  type AudioManifest,
  type SfxId,
  type VoiceId,
} from "../audio/catalog";
import { readStored, writeStored, type BrowserStorage } from "../domain/sessionFilters";
import { locale, type Locale } from "../i18n/locale";

export const AUDIO_PREFERENCES_KEY = "tailii.web.audio.v1";

export interface AudioEventTriggers {
  approval: boolean;
  question: boolean;
  complete: boolean;
  error: boolean;
  interaction: boolean;
  notice: boolean;
  connection: boolean;
}

export interface AudioPreferences {
  sfxEnabled: boolean;
  voiceEnabled: boolean;
  sfxVolume: number;
  voiceVolume: number;
  triggers: AudioEventTriggers;
}

export interface VoiceCue {
  id: VoiceId;
  text: string;
  seq: number;
  hasAudio: boolean;
}

export type AudioNotifyEvent =
  | "approval"
  | "question"
  | "complete"
  | "error"
  | "stand"
  | "lie"
  | "pin"
  | "reviewReady"
  | "connected"
  | "disconnected"
  | "notice"
  | "greet";

export const DEFAULT_AUDIO_PREFERENCES: AudioPreferences = {
  sfxEnabled: true,
  voiceEnabled: true,
  sfxVolume: 0.65,
  voiceVolume: 0.85,
  triggers: {
    approval: true,
    question: true,
    complete: true,
    error: true,
    interaction: true,
    notice: true,
    connection: true,
  },
};

const EVENT_MAP: Record<AudioNotifyEvent, { trigger: keyof AudioEventTriggers; sfx: SfxId; voice: VoiceId }> = {
  approval: { trigger: "approval", sfx: "approval", voice: "approval" },
  question: { trigger: "question", sfx: "question", voice: "question" },
  complete: { trigger: "complete", sfx: "complete", voice: "complete" },
  error: { trigger: "error", sfx: "error", voice: "error" },
  stand: { trigger: "interaction", sfx: "pose", voice: "stand" },
  lie: { trigger: "interaction", sfx: "pose", voice: "lie" },
  pin: { trigger: "interaction", sfx: "pin", voice: "pin" },
  reviewReady: { trigger: "notice", sfx: "receive", voice: "reviewReady" },
  connected: { trigger: "connection", sfx: "receive", voice: "connected" },
  disconnected: { trigger: "connection", sfx: "error", voice: "disconnected" },
  notice: { trigger: "notice", sfx: "receive", voice: "notice" },
  greet: { trigger: "interaction", sfx: "tap", voice: "greet" },
};

function safeBrowserStorage(): BrowserStorage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

function clampVolume(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(1, value));
}

function normalizePreferences(raw: unknown): AudioPreferences {
  if (!raw || typeof raw !== "object") {
    return {
      ...DEFAULT_AUDIO_PREFERENCES,
      triggers: { ...DEFAULT_AUDIO_PREFERENCES.triggers },
    };
  }
  const obj = raw as Partial<AudioPreferences>;
  const rawTriggers: Partial<AudioEventTriggers> = obj.triggers && typeof obj.triggers === "object"
    ? obj.triggers
    : {};
  return {
    sfxEnabled: typeof obj.sfxEnabled === "boolean" ? obj.sfxEnabled : DEFAULT_AUDIO_PREFERENCES.sfxEnabled,
    voiceEnabled: typeof obj.voiceEnabled === "boolean" ? obj.voiceEnabled : DEFAULT_AUDIO_PREFERENCES.voiceEnabled,
    sfxVolume: clampVolume(obj.sfxVolume, DEFAULT_AUDIO_PREFERENCES.sfxVolume),
    voiceVolume: clampVolume(obj.voiceVolume, DEFAULT_AUDIO_PREFERENCES.voiceVolume),
    triggers: {
      approval: typeof rawTriggers.approval === "boolean" ? rawTriggers.approval : DEFAULT_AUDIO_PREFERENCES.triggers.approval,
      question: typeof rawTriggers.question === "boolean" ? rawTriggers.question : DEFAULT_AUDIO_PREFERENCES.triggers.question,
      complete: typeof rawTriggers.complete === "boolean" ? rawTriggers.complete : DEFAULT_AUDIO_PREFERENCES.triggers.complete,
      error: typeof rawTriggers.error === "boolean" ? rawTriggers.error : DEFAULT_AUDIO_PREFERENCES.triggers.error,
      interaction: typeof rawTriggers.interaction === "boolean" ? rawTriggers.interaction : DEFAULT_AUDIO_PREFERENCES.triggers.interaction,
      notice: typeof rawTriggers.notice === "boolean" ? rawTriggers.notice : DEFAULT_AUDIO_PREFERENCES.triggers.notice,
      connection: typeof rawTriggers.connection === "boolean" ? rawTriggers.connection : DEFAULT_AUDIO_PREFERENCES.triggers.connection,
    },
  };
}

export interface AudioStoreOptions {
  engine?: AudioEngine;
  storage?: BrowserStorage;
  now?: () => number;
  voiceCooldownMs?: number;
  autoLoadManifest?: boolean;
}

export function createAudioStore(options: AudioStoreOptions = {}) {
  const storage = options.storage ?? safeBrowserStorage();
  const engine = options.engine ?? createAudioEngine();
  const now = options.now ?? (() => Date.now());
  const voiceCooldownMs = options.voiceCooldownMs ?? 1500;

  const initialPrefs = normalizePreferences(readStored<unknown>(storage, AUDIO_PREFERENCES_KEY, null));
  const [preferences, setPreferences] = createSignal<AudioPreferences>(initialPrefs);
  const [manifest, setManifest] = createSignal<AudioManifest>(engine.getManifest() ?? emptyAudioManifest());
  const [manifestLoaded, setManifestLoaded] = createSignal<boolean>(engine.isManifestLoaded());
  const [lastVoiceCue, setLastVoiceCue] = createSignal<VoiceCue | undefined>(undefined);

  let cueSeq = 0;
  const lastEventVoiceAt = new Map<AudioNotifyEvent, number>();

  function updatePreferences(updater: (prev: AudioPreferences) => AudioPreferences): void {
    const next = updater(preferences());
    setPreferences(next);
    writeStored(storage, AUDIO_PREFERENCES_KEY, next);
  }

  function setSfxEnabled(enabled: boolean): void {
    updatePreferences((prev) => ({ ...prev, sfxEnabled: enabled }));
  }

  function setVoiceEnabled(enabled: boolean): void {
    updatePreferences((prev) => ({ ...prev, voiceEnabled: enabled }));
    if (!enabled) engine.stopVoice();
  }

  function setSfxVolume(volume: number): void {
    updatePreferences((prev) => ({ ...prev, sfxVolume: clampVolume(volume, prev.sfxVolume) }));
  }

  function setVoiceVolume(volume: number): void {
    updatePreferences((prev) => ({ ...prev, voiceVolume: clampVolume(volume, prev.voiceVolume) }));
  }

  function setTrigger(key: keyof AudioEventTriggers, enabled: boolean): void {
    updatePreferences((prev) => ({
      ...prev,
      triggers: { ...prev.triggers, [key]: enabled },
    }));
  }

  function syncManifestState(): void {
    setManifest(engine.getManifest());
    setManifestLoaded(engine.isManifestLoaded());
  }

  async function reloadManifest(): Promise<AudioManifest> {
    const loaded = await engine.loadManifest(true);
    setManifest(loaded);
    setManifestLoaded(true);
    return loaded;
  }

  function sfxAssetCount(): number {
    return Object.keys(manifest().sfx).length;
  }

  function voiceAssetCount(loc: Locale): number {
    return Object.keys(manifest().voice[loc]).length;
  }

  async function playSfx(id: SfxId, playOptions?: { force?: boolean }): Promise<PlaySfxResult> {
    const prefs = preferences();
    if (!playOptions?.force && !prefs.sfxEnabled) {
      return { played: false, source: "none" };
    }
    const result = await engine.playSfx(id, prefs.sfxVolume);
    syncManifestState();
    return result;
  }

  async function playVoice(
    id: VoiceId,
    playOptions?: { force?: boolean; locale?: Locale; cooldownMs?: number },
  ): Promise<PlayVoiceResult> {
    const prefs = preferences();
    const loc = playOptions?.locale ?? locale();
    const text = VOICE_CATALOG[id].text[loc];
    if (!playOptions?.force && !prefs.voiceEnabled) {
      return { played: false, source: "muted", text };
    }
    const result = await engine.playVoice(id, loc, prefs.voiceVolume, {
      force: playOptions?.force,
      cooldownMs: playOptions?.cooldownMs,
    });
    syncManifestState();
    if (result.source === "asset" || result.source === "missing") {
      setLastVoiceCue({
        id,
        text: result.text,
        seq: ++cueSeq,
        hasAudio: result.played,
      });
    }
    return result;
  }

  async function notifyEvent(event: AudioNotifyEvent): Promise<{
    sfx?: PlaySfxResult;
    voice?: PlayVoiceResult;
  }> {
    const mapping = EVENT_MAP[event];
    const prefs = preferences();
    if (!prefs.triggers[mapping.trigger]) {
      return {};
    }

    const tasks: {
      sfx?: Promise<PlaySfxResult>;
      voice?: Promise<PlayVoiceResult>;
    } = {};

    if (prefs.sfxEnabled) {
      tasks.sfx = playSfx(mapping.sfx);
    }

    if (prefs.voiceEnabled) {
      const timestamp = now();
      const last = lastEventVoiceAt.get(event);
      if (last === undefined || timestamp - last >= voiceCooldownMs) {
        lastEventVoiceAt.set(event, timestamp);
        tasks.voice = playVoice(mapping.voice, { cooldownMs: 0 });
      }
    }

    const [sfx, voice] = await Promise.all([tasks.sfx, tasks.voice]);
    return { sfx, voice };
  }

  function stopVoice(): void {
    engine.stopVoice();
  }

  function voiceAmplitude(): number {
    return engine.voiceAmplitude();
  }

  function unlock(): Promise<void> {
    return engine.unlock();
  }

  function dispose(): void {
    engine.dispose();
  }

  const shouldAutoLoad = options.autoLoadManifest ?? (typeof window !== "undefined");
  if (shouldAutoLoad) {
    void engine.loadManifest().then((loaded) => {
      setManifest(loaded);
      setManifestLoaded(true);
    });
  }

  return {
    preferences,
    setSfxEnabled,
    setVoiceEnabled,
    setSfxVolume,
    setVoiceVolume,
    setTrigger,
    manifest,
    manifestLoaded,
    sfxAssetCount,
    voiceAssetCount,
    lastVoiceCue,
    playSfx,
    playVoice,
    stopVoice,
    notifyEvent,
    voiceAmplitude,
    unlock,
    reloadManifest,
    dispose,
  };
}

export type AudioStore = ReturnType<typeof createAudioStore>;
