import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { get } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startWebServer } from "../server/wsServer.js";
import { createAudioEngine } from "../src/audio/audioEngine";
import { SFX_IDS, VOICE_CATALOG, type AudioManifest } from "../src/audio/catalog";
import { playSynthSfx } from "../src/audio/sfxSynth";
import type { BrowserStorage } from "../src/domain/sessionFilters";
import { setLocale } from "../src/i18n/locale";
import { animateStage } from "../src/kyubi/animateStage";
import { AUDIO_PREFERENCES_KEY, createAudioStore } from "../src/stores/audioStore";

const { mount } = vi.hoisted(() => ({ mount: vi.fn() }));
vi.mock("../src/kyubi/kyubi-rig.mjs", () => ({ mount }));

interface MockOscillator {
  type: OscillatorType;
  frequency: {
    setValueAtTime: ReturnType<typeof vi.fn>;
    exponentialRampToValueAtTime: ReturnType<typeof vi.fn>;
  };
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  onended: (() => void) | null;
}

interface MockBufferSource {
  buffer: AudioBuffer | null;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  onended: (() => void) | null;
}

interface MockAudioContextInstance {
  state: AudioContextState;
  currentTime: number;
  destination: Record<string, never>;
  oscillators: MockOscillator[];
  bufferSources: MockBufferSource[];
  analyserSamples: Float32Array;
  resume: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  decodeAudioData: ReturnType<typeof vi.fn>;
  createOscillator: ReturnType<typeof vi.fn>;
  createGain: ReturnType<typeof vi.fn>;
  createBufferSource: ReturnType<typeof vi.fn>;
  createAnalyser: ReturnType<typeof vi.fn>;
}

function createMockAudioContextClass(options: { initialState?: AudioContextState; decodeFails?: boolean } = {}) {
  const instances: MockAudioContextInstance[] = [];

  class MockAudioContext implements MockAudioContextInstance {
    state: AudioContextState = options.initialState ?? "running";
    currentTime = 1.0;
    destination = {};
    oscillators: MockOscillator[] = [];
    bufferSources: MockBufferSource[] = [];
    analyserSamples = new Float32Array(1024);

    resume = vi.fn(async () => {
      this.state = "running";
    });

    close = vi.fn(async () => {
      this.state = "closed";
    });

    decodeAudioData = vi.fn(async (buf: ArrayBuffer) => {
      if (options.decodeFails) throw new Error("decode error");
      return { length: buf.byteLength, duration: 1 } as unknown as AudioBuffer;
    });

    createOscillator = vi.fn(() => {
      const osc: MockOscillator = {
        type: "sine",
        frequency: {
          setValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        onended: null,
      };
      this.oscillators.push(osc);
      return osc;
    });

    createGain = vi.fn(() => ({
      gain: {
        value: 1,
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    }));

    createBufferSource = vi.fn(() => {
      const source: MockBufferSource = {
        buffer: null,
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        onended: null,
      };
      this.bufferSources.push(source);
      return source;
    });

    createAnalyser = vi.fn(() => ({
      fftSize: 1024,
      connect: vi.fn(),
      disconnect: vi.fn(),
      getFloatTimeDomainData: vi.fn((target: Float32Array) => {
        target.set(this.analyserSamples.subarray(0, target.length));
      }),
    }));

    constructor() {
      instances.push(this);
    }
  }

  return {
    AudioContextCtor: MockAudioContext as unknown as new () => AudioContext,
    instances,
  };
}

function memoryStorage(initial: Record<string, string> = {}): BrowserStorage & { map: Map<string, string> } {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

describe("sfxSynth", () => {
  it("synthesizes all 13 SFX IDs cleanly and skips when volume is 0", () => {
    const { AudioContextCtor, instances } = createMockAudioContextClass();
    const ctx = new AudioContextCtor();
    const mock = instances[0]!;

    playSynthSfx(ctx, "tap", 0);
    playSynthSfx(ctx, "tap", -0.5);
    expect(mock.oscillators).toHaveLength(0);

    for (const id of SFX_IDS) {
      const before = mock.oscillators.length;
      playSynthSfx(ctx, id, 0.7);
      expect(mock.oscillators.length, id).toBeGreaterThan(before);
    }
    // Verify cleanup callback disconnects cleanly
    for (const osc of mock.oscillators) {
      expect(osc.start).toHaveBeenCalledOnce();
      expect(osc.stop).toHaveBeenCalledOnce();
      osc.onended?.();
      expect(osc.disconnect).toHaveBeenCalledOnce();
    }
  });
});

describe("audioEngine", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    mount.mockReset();
    setLocale("ja", memoryStorage());
  });

  it("falls back to empty manifest gracefully and never fetches unlisted mp3s", async () => {
    const { AudioContextCtor, instances } = createMockAudioContextClass();
    const fetchMock = vi.fn(async () => new Response("not found", { status: 404 }));

    const engine = createAudioEngine({
      baseUrl: "/",
      fetch: fetchMock as unknown as typeof fetch,
      AudioContext: AudioContextCtor,
    });

    const manifest = await engine.loadManifest();
    expect(manifest).toEqual({ version: 1, sfx: {}, voice: { ja: {}, en: {} } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("/audio/manifest.json", expect.any(Object));

    const sfxRes = await engine.playSfx("tap", 0.6);
    expect(sfxRes).toEqual({ played: true, source: "synth" });
    expect(instances[0]!.oscillators.length).toBeGreaterThan(0);

    const voiceRes = await engine.playVoice("greet", "ja", 0.8);
    expect(voiceRes).toEqual({
      played: false,
      source: "missing",
      text: VOICE_CATALOG.greet.text.ja,
    });
    // Zero MP3 fetches were attempted
    expect(fetchMock).toHaveBeenCalledTimes(1);
    engine.dispose();
  });

  it("fetches, decodes, and caches SFX & Voice assets listed in manifest", async () => {
    const { AudioContextCtor, instances } = createMockAudioContextClass();
    const populated: AudioManifest = {
      version: 1,
      sfx: { tap: "sfx/tap.mp3" },
      voice: {
        ja: { greet: "voice/ja/greet.mp3", approval: "voice/ja/approval.mp3" },
        en: { greet: "voice/en/greet.mp3" },
      },
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/app/audio/manifest.json") {
        return new Response(JSON.stringify(populated), { status: 200 });
      }
      if (url.endsWith(".mp3")) {
        return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
      }
      return new Response("missing", { status: 404 });
    });

    let clock = 1000;
    const engine = createAudioEngine({
      baseUrl: "/app/",
      fetch: fetchMock as unknown as typeof fetch,
      AudioContext: AudioContextCtor,
      now: () => clock,
    });

    await engine.loadManifest();
    expect(engine.getManifest().sfx.tap).toBe("sfx/tap.mp3");

    // First SFX call fetches and decodes
    const first = await engine.playSfx("tap", 0.7);
    expect(first).toEqual({ played: true, source: "asset" });
    // Second SFX call uses cached AudioBuffer (no extra fetch)
    const second = await engine.playSfx("tap", 0.7);
    expect(second).toEqual({ played: true, source: "asset" });
    const mp3Fetches = fetchMock.mock.calls.filter(([u]) => String(u) === "/app/audio/sfx/tap.mp3");
    expect(mp3Fetches).toHaveLength(1);

    // Unlisted SFX still uses synth without fetching
    const unlisted = await engine.playSfx("send", 0.7);
    expect(unlisted).toEqual({ played: true, source: "synth" });
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("send.mp3"))).toBe(false);
    engine.dispose();
  });

  it("does not schedule audio or stick speaking=true when AudioContext stays suspended/interrupted", async () => {
    const { AudioContextCtor, instances } = createMockAudioContextClass({ initialState: "interrupted" as AudioContextState });
    const populated: AudioManifest = {
      version: 1,
      sfx: {},
      voice: { ja: { greet: "voice/ja/greet.mp3" }, en: {} },
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("manifest.json")) return new Response(JSON.stringify(populated), { status: 200 });
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    });

    const engine = createAudioEngine({
      baseUrl: "/",
      fetch: fetchMock as unknown as typeof fetch,
      AudioContext: AudioContextCtor,
    });
    await engine.loadManifest();
    // Make resume() hang forever without switching to "running"
    await engine.unlock();
    const ctx = instances[0]!;
    ctx.state = "interrupted";
    ctx.resume.mockImplementation(() => new Promise<void>(() => {}));

    const sfx = await engine.playSfx("tap", 0.7);
    expect(sfx).toEqual({ played: false, source: "none" });
    expect(ctx.oscillators).toHaveLength(0);

    const voice = await engine.playVoice("greet", "ja", 0.8);
    expect(voice.played).toBe(false);
    expect(voice.source).toBe("muted");
    expect(engine.isSpeakingVoice()).toBe(false);
    engine.dispose();
  });

  it("returns muted (not missing) when an in-flight voice is superseded by a newer voice", async () => {
    const { AudioContextCtor } = createMockAudioContextClass({ initialState: "running" });
    const populated: AudioManifest = {
      version: 1,
      sfx: {},
      voice: {
        ja: { greet: "voice/ja/greet.mp3", approval: "voice/ja/approval.mp3" },
        en: {},
      },
    };
    let resolveFirstFetch!: () => void;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("manifest.json")) return new Response(JSON.stringify(populated), { status: 200 });
      if (url.endsWith("greet.mp3")) {
        await new Promise<void>(r => { resolveFirstFetch = r; });
      }
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    });

    const engine = createAudioEngine({
      baseUrl: "/",
      fetch: fetchMock as unknown as typeof fetch,
      AudioContext: AudioContextCtor,
    });
    await engine.loadManifest();

    const firstPromise = engine.playVoice("greet", "ja", 0.8, { force: true });
    await Promise.resolve();
    const secondPromise = engine.playVoice("approval", "ja", 0.8, { force: true });
    resolveFirstFetch();

    const [first, second] = await Promise.all([firstPromise, secondPromise]);
    expect(first).toEqual({ played: false, source: "muted", text: VOICE_CATALOG.greet.text.ja });
    expect(second).toEqual({ played: true, source: "asset", text: VOICE_CATALOG.approval.text.ja });
    engine.dispose();
  });

  it("keeps voice playback test continuation intact", async () => {
    const { AudioContextCtor, instances } = createMockAudioContextClass();
    const populated: AudioManifest = {
      version: 1,
      sfx: { tap: "sfx/tap.mp3" },
      voice: {
        ja: { greet: "voice/ja/greet.mp3", approval: "voice/ja/approval.mp3" },
        en: { greet: "voice/en/greet.mp3" },
      },
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/app/audio/manifest.json") return new Response(JSON.stringify(populated), { status: 200 });
      if (url.endsWith(".mp3")) return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
      return new Response("missing", { status: 404 });
    });
    let clock = 1000;
    const engine = createAudioEngine({
      baseUrl: "/app/",
      fetch: fetchMock as unknown as typeof fetch,
      AudioContext: AudioContextCtor,
      now: () => clock,
    });
    await engine.loadManifest();

    // Voice playback + AnalyserNode amplitude + cancellation
    const v1 = await engine.playVoice("greet", "ja", 0.85);
    expect(v1).toEqual({
      played: true,
      source: "asset",
      text: VOICE_CATALOG.greet.text.ja,
    });
    expect(engine.isSpeakingVoice()).toBe(true);

    const ctx = instances[0]!;
    ctx.analyserSamples.fill(0.15);
    expect(engine.voiceAmplitude()).toBeGreaterThan(0.5);

    // Playing same voice within cooldown is skipped unless forced
    const throttled = await engine.playVoice("greet", "ja", 0.85);
    expect(throttled.source).toBe("cooldown");
    expect(throttled.played).toBe(false);

    // Playing another voice stops previous AudioBufferSourceNode cleanly
    const prevSource = ctx.bufferSources.at(-1)!;
    const v2 = await engine.playVoice("approval", "ja", 0.85);
    expect(v2.played).toBe(true);
    expect(prevSource.stop).toHaveBeenCalledOnce();
    expect(engine.isSpeakingVoice()).toBe(true);

    // stopVoice clears speaking state and amplitude drops to 0
    engine.stopVoice();
    expect(engine.isSpeakingVoice()).toBe(false);
    expect(engine.voiceAmplitude()).toBe(0);

    // Force bypasses cooldown
    clock += 100;
    const forced = await engine.playVoice("approval", "ja", 0.85, { force: true });
    expect(forced.played).toBe(true);
    const activeSource = ctx.bufferSources.at(-1)!;
    activeSource.onended?.();
    expect(engine.isSpeakingVoice()).toBe(false);

    engine.dispose();
    expect(ctx.close).toHaveBeenCalledOnce();
  });

  it("falls back to synth SFX when asset decode fails", async () => {
    const { AudioContextCtor } = createMockAudioContextClass({ decodeFails: true });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("manifest.json")) {
        return new Response(JSON.stringify({ version: 1, sfx: { pin: "sfx/pin.mp3" }, voice: { ja: {}, en: {} } }));
      }
      return new Response(new Uint8Array([9, 9, 9]), { status: 200 });
    });

    const engine = createAudioEngine({
      fetch: fetchMock as unknown as typeof fetch,
      AudioContext: AudioContextCtor,
    });

    const res = await engine.playSfx("pin", 0.5);
    expect(res).toEqual({ played: true, source: "synth" });
    engine.dispose();
  });

  it("unlocks suspended AudioContext on user gesture", async () => {
    const { AudioContextCtor, instances } = createMockAudioContextClass({ initialState: "suspended" });
    const engine = createAudioEngine({ AudioContext: AudioContextCtor });
    await engine.unlock();
    expect(instances[0]!.resume).toHaveBeenCalledOnce();
    expect(instances[0]!.state).toBe("running");
    engine.dispose();
  });

  it("recovers from WebKit 'interrupted' state and closed AudioContext after task switching", async () => {
    const doc = Object.assign(new EventTarget(), { hidden: false });
    const win = new EventTarget();
    vi.stubGlobal("document", doc);
    vi.stubGlobal("window", win);

    const { AudioContextCtor, instances } = createMockAudioContextClass({ initialState: "running" });
    const engine = createAudioEngine({ AudioContext: AudioContextCtor });
    await engine.unlock();
    const firstCtx = instances[0]!;

    // Simulate iOS Safari backgrounding -> WebKit "interrupted" state
    doc.hidden = true;
    (firstCtx as { state: string }).state = "interrupted";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(firstCtx.resume).not.toHaveBeenCalled();

    // Returning to foreground resumes interrupted context automatically
    doc.hidden = false;
    doc.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(firstCtx.resume).toHaveBeenCalledOnce());
    expect(firstCtx.state).toBe("running");

    // If AudioContext gets closed by OS, next unlock/play recreates a fresh AudioContext
    firstCtx.state = "closed";
    const sfx = await engine.playSfx("tap", 0.6);
    expect(sfx.played).toBe(true);
    expect(instances).toHaveLength(2);
    expect(instances[1]!.state).toBe("running");

    engine.dispose();
  });
});

describe("audioStore", () => {
  afterEach(() => {
    setLocale("ja", memoryStorage());
  });

  it("persists preferences, respects trigger toggles, and enforces event cooldown", async () => {
    const { AudioContextCtor } = createMockAudioContextClass();
    const manifest: AudioManifest = {
      version: 1,
      sfx: { approval: "sfx/approval.mp3" },
      voice: {
        ja: { approval: "voice/ja/approval.mp3", complete: "voice/ja/complete.mp3" },
        en: { approval: "voice/en/approval.mp3" },
      },
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("manifest.json")) {
        return new Response(JSON.stringify(manifest), { status: 200 });
      }
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    });

    let clock = 5000;
    const storage = memoryStorage();
    const engine = createAudioEngine({
      fetch: fetchMock as unknown as typeof fetch,
      AudioContext: AudioContextCtor,
      now: () => clock,
    });
    const store = createAudioStore({
      engine,
      storage,
      now: () => clock,
      voiceCooldownMs: 1500,
      autoLoadManifest: false,
    });

    await store.reloadManifest();
    expect(store.manifestLoaded()).toBe(true);
    expect(store.sfxAssetCount()).toBe(1);
    expect(store.voiceAssetCount("ja")).toBe(2);
    expect(store.voiceAssetCount("en")).toBe(1);

    // Preferences update and persist
    store.setSfxVolume(0.4);
    store.setVoiceVolume(1.5); // clamped to 1
    expect(store.preferences().sfxVolume).toBe(0.4);
    expect(store.preferences().voiceVolume).toBe(1);
    const saved = JSON.parse(storage.map.get(AUDIO_PREFERENCES_KEY)!) as { sfxVolume: number; voiceVolume: number };
    expect(saved.sfxVolume).toBe(0.4);
    expect(saved.voiceVolume).toBe(1);

    // notifyEvent triggers SFX + voice and emits lastVoiceCue
    const first = await store.notifyEvent("approval");
    expect(first.sfx?.source).toBe("asset");
    expect(first.voice?.source).toBe("asset");
    expect(store.lastVoiceCue()).toMatchObject({
      id: "approval",
      text: VOICE_CATALOG.approval.text.ja,
      hasAudio: true,
    });

    // Rapid duplicate event within 1500ms skips voice due to anti-spam cooldown
    clock += 500;
    const rapid = await store.notifyEvent("approval");
    expect(rapid.sfx?.played).toBe(true);
    expect(rapid.voice).toBeUndefined();

    // After cooldown, English locale plays EN line
    clock += 1200;
    setLocale("en", memoryStorage());
    const afterCooldown = await store.notifyEvent("approval");
    expect(afterCooldown.voice?.text).toBe(VOICE_CATALOG.approval.text.en);
    expect(store.lastVoiceCue()?.text).toBe(VOICE_CATALOG.approval.text.en);

    // Disabling trigger blocks both SFX and voice
    store.setTrigger("approval", false);
    clock += 2000;
    const gated = await store.notifyEvent("approval");
    expect(gated.sfx).toBeUndefined();
    expect(gated.voice).toBeUndefined();

    // Missing voice asset still emits lastVoiceCue with hasAudio: false for synthetic lip-sync
    const missingRes = await store.playVoice("greet", { force: true, locale: "en" });
    expect(missingRes.played).toBe(false);
    expect(missingRes.source).toBe("missing");
    expect(store.lastVoiceCue()).toMatchObject({
      id: "greet",
      text: VOICE_CATALOG.greet.text.en,
      hasAudio: false,
    });

    // Reloading preferences from storage into a new store preserves settings
    const restored = createAudioStore({ storage, autoLoadManifest: false });
    expect(restored.preferences().sfxVolume).toBe(0.4);
    expect(restored.preferences().triggers.approval).toBe(false);
    restored.dispose();
    store.dispose();
  });
});

describe("Kyubi stage real-time voice lip-sync & wsServer audio MIME types", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    mount.mockReset();
  });

  it("drives Kyubi mouthOpen from live voiceAmplitude and falls back to voiceCue mouthBeats when hasAudio is false", async () => {
    const rig = {
      frame: vi.fn<(now: number, state: { mouthOpen?: number }) => boolean>(() => true),
      dispose: vi.fn(),
    };
    mount.mockResolvedValue(rig);

    let nextFrame = 0;
    const frames = new Map<number, FrameRequestCallback>();
    const doc = Object.assign(new EventTarget(), { hidden: false, fonts: new EventTarget() });
    const media = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal("window", Object.assign(new EventTarget(), { devicePixelRatio: 1 }));
    vi.stubGlobal("document", doc);
    vi.stubGlobal("matchMedia", () => media);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.set(++nextFrame, cb);
      return nextFrame;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));

    const tailCanvas = Object.assign(new EventTarget(), {
      getContext: () => null,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 390, height: 526 }),
    });
    const charCanvas = Object.assign(new EventTarget(), {
      width: 300,
      height: 150,
      getBoundingClientRect: () => ({ left: 123, top: 334, width: 144, height: 192 }),
    });

    let liveAmplitude = 0;
    const stage = animateStage(
      tailCanvas as unknown as HTMLCanvasElement,
      charCanvas as unknown as HTMLCanvasElement,
      vi.fn(),
      vi.fn(),
      () => true,
      undefined,
      undefined,
      () => liveAmplitude,
    );
    const step = (now: number) => {
      const current = [...frames.values()];
      frames.clear();
      for (const cb of current) cb(now);
    };

    stage.update({ stance: "stand", slots: [], positions: [], attention: undefined });
    await vi.dynamicImportSettled();

    // Live audio amplitude drives mouthOpen smoothly
    liveAmplitude = 0.8;
    step(16);
    step(32);
    const openWhileSpeaking = (rig.frame.mock.lastCall?.[1] as { mouthOpen?: number } | undefined)?.mouthOpen;
    expect(openWhileSpeaking).toBeGreaterThan(0.5);

    // Silence decays mouth back to undefined
    liveAmplitude = 0;
    for (let t = 48; t <= 400; t += 16) step(t);
    expect((rig.frame.mock.lastCall?.[1] as { mouthOpen?: number } | undefined)?.mouthOpen).toBeUndefined();

    // Missing audio voiceCue triggers synthetic mouthBeats
    stage.update({
      stance: "stand",
      slots: [],
      positions: [],
      attention: undefined,
      voiceCue: { seq: 1, text: "おかえり。", hasAudio: false },
    });
    step(500);
    step(560);
    const syntheticOpen = (rig.frame.mock.lastCall?.[1] as { mouthOpen?: number } | undefined)?.mouthOpen;
    expect(syntheticOpen).toBeGreaterThan(0.2);

    stage.dispose();
  });

  it("serves static audio files with proper audio MIME types in wsServer", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "tailii-audio-mime-"));
    try {
      await mkdir(join(tempDir, "audio", "sfx"), { recursive: true });
      await writeFile(join(tempDir, "audio", "sfx", "tap.mp3"), Buffer.from("ID3"));
      await writeFile(join(tempDir, "audio", "sfx", "tone.wav"), Buffer.from("RIFF"));
      await writeFile(join(tempDir, "audio", "sfx", "clip.ogg"), Buffer.from("OggS"));
      await writeFile(join(tempDir, "audio", "sfx", "voice.m4a"), Buffer.from("ftyp"));
      await writeFile(join(tempDir, "audio", "sfx", "beep.aac"), Buffer.from("ADTS"));

      const server = await startWebServer({
        port: 0,
        staticDir: tempDir,
        heartbeatIntervalMs: 0,
        createEngine: async () => {},
      });
      try {
        const cases = [
          ["/audio/sfx/tap.mp3", "audio/mpeg"],
          ["/audio/sfx/tone.wav", "audio/wav"],
          ["/audio/sfx/clip.ogg", "audio/ogg"],
          ["/audio/sfx/voice.m4a", "audio/mp4"],
          ["/audio/sfx/beep.aac", "audio/aac"],
        ] as const;

        for (const [path, expectedMime] of cases) {
          const contentType = await new Promise<string | undefined>((resolve, reject) => {
            const req = get(`http://127.0.0.1:${server.port}${path}`, (res) => {
              res.resume();
              res.on("end", () => resolve(res.headers["content-type"]));
            });
            req.on("error", reject);
          });
          expect(contentType, path).toBe(expectedMime);
        }
      } finally {
        await server.close();
      }
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
