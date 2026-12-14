import { afterEach, describe, expect, it, vi } from "vitest";
import { createLocalAudio, mouthLevel, type AudioStatus } from "../src/kyubi/lab/localAudio";

afterEach(() => vi.unstubAllGlobals());

describe("九尾の音声確認", () => {
  it("無音は口を閉じ、波形の正負に関係なく音量から開きを求める", () => {
    expect(mouthLevel(new Float32Array([0, .002, -.002]))).toBe(0);
    const quiet = mouthLevel(new Float32Array([.035, -.035]));
    const loud = mouthLevel(new Float32Array([.16, -.16]));
    expect(quiet).toBeGreaterThan(0);
    expect(loud).toBeGreaterThan(quiet);
    expect(mouthLevel(new Float32Array([1, -1]))).toBe(1);
  });

  it("ファイルの選択だけでは再生せず、停止後に遅れて再生が確定しても同期を再開しない", async () => {
    let finishPlay: () => void = () => {};
    const media = Object.assign(new EventTarget(), {
      currentTime: 0,
      play: vi.fn(() => new Promise<void>((resolve) => { finishPlay = resolve; })),
      pause: vi.fn(),
      removeAttribute: vi.fn(),
      load: vi.fn(),
    });
    const node = { connect: vi.fn(), disconnect: vi.fn() };
    vi.stubGlobal("Audio", function () { return media; });
    vi.stubGlobal("AudioContext", function () {
      return {
        createAnalyser: () => ({ ...node, fftSize: 0 }),
        createMediaElementSource: () => node,
        resume: async () => {},
        close: async () => {},
      };
    });
    const states: AudioStatus[] = [];
    const audio = createLocalAudio((status) => states.push(status));
    try {
      audio.select(new File(["data"], "sample.wav"));
      expect(media.play).not.toHaveBeenCalled();
      audio.toggle();
      expect(states.at(-1)?.playback).toBe("starting");
      audio.stop();
      finishPlay();
      await Promise.resolve();
      await Promise.resolve();
      expect(states.at(-1)?.message).toBe("停止中");
      expect(audio.amplitude()).toBe(0);
      audio.clear();
      expect(states.at(-1)?.playback).toBe("empty");
      expect(media.removeAttribute).toHaveBeenCalledWith("src");
    } finally {
      audio.dispose();
    }
  });
});
