import type { SfxId } from "./catalog";

interface ToneSpec {
  type: OscillatorType;
  freq: number;
  endFreq?: number;
  start: number;
  duration: number;
  gain: number;
  attack?: number;
}

const MIN_GAIN = 0.0001;

function clampVolume(volume: number): number {
  if (!Number.isFinite(volume)) return 0;
  return Math.max(0, Math.min(1, volume));
}

function scheduleTone(ctx: AudioContext, masterVolume: number, spec: ToneSpec): void {
  const peak = Math.max(MIN_GAIN, spec.gain * masterVolume);
  const start = Math.max(ctx.currentTime, spec.start);
  const attack = Math.min(spec.attack ?? 0.006, spec.duration * 0.4);
  const peakTime = start + Math.max(0.002, attack);
  const decayEnd = start + Math.max(spec.duration, attack + 0.01);
  const silenceTime = decayEnd + 0.008;

  const osc = ctx.createOscillator();
  const env = ctx.createGain();
  osc.type = spec.type;
  osc.frequency.setValueAtTime(Math.max(20, spec.freq), start);
  if (spec.endFreq !== undefined && spec.endFreq !== spec.freq) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, spec.endFreq), decayEnd);
  }

  env.gain.setValueAtTime(MIN_GAIN, start);
  env.gain.linearRampToValueAtTime(peak, peakTime);
  env.gain.exponentialRampToValueAtTime(MIN_GAIN, decayEnd);
  env.gain.linearRampToValueAtTime(0, silenceTime);

  osc.connect(env);
  env.connect(ctx.destination);
  osc.onended = () => {
    try {
      osc.disconnect();
      env.disconnect();
    } catch {
      // Ignore disconnect errors after context close.
    }
  };
  osc.start(start);
  osc.stop(silenceTime + 0.005);
}

function woodblockTap(ctx: AudioContext, volume: number, start: number, freq: number, gain = 0.24): void {
  scheduleTone(ctx, volume, {
    type: "triangle",
    freq,
    endFreq: freq * 0.62,
    start,
    duration: 0.055,
    gain,
    attack: 0.003,
  });
  scheduleTone(ctx, volume, {
    type: "sine",
    freq: freq * 1.92,
    endFreq: freq * 1.4,
    start,
    duration: 0.032,
    gain: gain * 0.45,
    attack: 0.002,
  });
}

function kotoPluck(ctx: AudioContext, volume: number, start: number, freq: number, duration: number, gain = 0.2): void {
  scheduleTone(ctx, volume, {
    type: "triangle",
    freq,
    start,
    duration,
    gain,
    attack: 0.004,
  });
  scheduleTone(ctx, volume, {
    type: "sine",
    freq: freq * 2,
    start,
    duration: duration * 0.65,
    gain: gain * 0.35,
    attack: 0.003,
  });
}

function softBell(ctx: AudioContext, volume: number, start: number, freq: number, duration: number, gain = 0.18): void {
  scheduleTone(ctx, volume, {
    type: "sine",
    freq,
    start,
    duration,
    gain,
    attack: 0.006,
  });
  scheduleTone(ctx, volume, {
    type: "sine",
    freq: freq * 2.756,
    start,
    duration: duration * 0.45,
    gain: gain * 0.22,
    attack: 0.004,
  });
}

export function playSynthSfx(ctx: AudioContext, id: SfxId, volume: number): void {
  const clamped = clampVolume(volume);
  if (clamped <= 0) return;

  const t = ctx.currentTime;
  switch (id) {
    case "tap":
      woodblockTap(ctx, clamped, t, 760, 0.2);
      break;
    case "send":
      woodblockTap(ctx, clamped, t, 640, 0.12);
      kotoPluck(ctx, clamped, t + 0.015, 659.25, 0.11, 0.18);
      kotoPluck(ctx, clamped, t + 0.06, 987.77, 0.15, 0.16);
      break;
    case "receive":
      softBell(ctx, clamped, t, 783.99, 0.22, 0.17);
      woodblockTap(ctx, clamped, t, 520, 0.09);
      break;
    case "complete":
      // Japanese yo-scale pentatonic ascent (D5 -> E5 -> A5 -> D6)
      kotoPluck(ctx, clamped, t, 587.33, 0.18, 0.17);
      kotoPluck(ctx, clamped, t + 0.075, 659.25, 0.18, 0.16);
      kotoPluck(ctx, clamped, t + 0.15, 880.0, 0.24, 0.17);
      softBell(ctx, clamped, t + 0.225, 1174.66, 0.36, 0.19);
      break;
    case "approval":
      woodblockTap(ctx, clamped, t, 720, 0.13);
      softBell(ctx, clamped, t + 0.02, 880.0, 0.22, 0.2);
      softBell(ctx, clamped, t + 0.14, 1318.51, 0.3, 0.19);
      break;
    case "question":
      kotoPluck(ctx, clamped, t, 659.25, 0.17, 0.17);
      softBell(ctx, clamped, t + 0.1, 830.61, 0.19, 0.17);
      softBell(ctx, clamped, t + 0.19, 987.77, 0.26, 0.16);
      break;
    case "error":
      woodblockTap(ctx, clamped, t, 310, 0.22);
      scheduleTone(ctx, clamped, {
        type: "triangle",
        freq: 293.66,
        endFreq: 261.63,
        start: t + 0.015,
        duration: 0.16,
        gain: 0.16,
        attack: 0.005,
      });
      woodblockTap(ctx, clamped, t + 0.12, 240, 0.2);
      break;
    case "pose":
      scheduleTone(ctx, clamped, {
        type: "sine",
        freq: 523.25,
        endFreq: 880.0,
        start: t,
        duration: 0.11,
        gain: 0.13,
        attack: 0.012,
      });
      softBell(ctx, clamped, t + 0.055, 1174.66, 0.18, 0.12);
      break;
    case "pin":
      woodblockTap(ctx, clamped, t, 880, 0.22);
      kotoPluck(ctx, clamped, t + 0.035, 1046.5, 0.18, 0.16);
      softBell(ctx, clamped, t + 0.07, 1567.98, 0.2, 0.13);
      break;
    case "reviewOk":
      woodblockTap(ctx, clamped, t, 740, 0.14);
      kotoPluck(ctx, clamped, t + 0.02, 783.99, 0.18, 0.16);
      kotoPluck(ctx, clamped, t + 0.09, 987.77, 0.2, 0.16);
      softBell(ctx, clamped, t + 0.16, 1174.66, 0.28, 0.18);
      break;
    case "reviewIssue":
      woodblockTap(ctx, clamped, t, 540, 0.2);
      woodblockTap(ctx, clamped, t + 0.09, 440, 0.2);
      scheduleTone(ctx, clamped, {
        type: "triangle",
        freq: 440,
        endFreq: 392,
        start: t + 0.095,
        duration: 0.15,
        gain: 0.12,
        attack: 0.005,
      });
      break;
    case "sheetOpen":
      scheduleTone(ctx, clamped, {
        type: "sine",
        freq: 440,
        endFreq: 659.25,
        start: t,
        duration: 0.13,
        gain: 0.12,
        attack: 0.015,
      });
      woodblockTap(ctx, clamped, t + 0.03, 620, 0.08);
      break;
    case "sheetClose":
      scheduleTone(ctx, clamped, {
        type: "sine",
        freq: 622.25,
        endFreq: 415.3,
        start: t,
        duration: 0.12,
        gain: 0.11,
        attack: 0.01,
      });
      woodblockTap(ctx, clamped, t + 0.04, 480, 0.09);
      break;
    default: {
      const exhaustive: never = id;
      void exhaustive;
    }
  }
}
