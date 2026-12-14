import type { KyubiTailSlot } from "../domain/sessionFilters";
import type { SideTail } from "./sideWalk";
import { designHeaderHeight, stageHeight, stageWidth, type characterLayout, type StagePoint, type StageViewport, type TailPosition } from "./stageLayout";
import {
  createTailMotion, createTailOutline, projectTailCoordinate, sampleTail, stepTail,
  tailCoordinateScale, tailRandom, tailSample, tailTopProjection, tailViewportProjection, type TailMotion,
} from "./tailGeometry";

const ink = "#0A0908";
const bone = "#F2EDE4";
const colors = { idle: "#8C867C", run: "#FF8C5C", you: "#FF3D8B", err: "#FF3B1F" };
// 背景色へ混ぜ、文字の抜きやしっぽ同士の重なりはそのまま表す。
const recoveringColors = { idle: "#726D65", run: "#CE724B", you: "#CE3371", err: "#CE311A" };
const staleColors = { idle: "#504D47", run: "#8E5035", you: "#8E254F", err: "#8E2414" };
const titleFont = "400 100px 'Dela Gothic One', 'Hiragino Sans', sans-serif";
const logFont = "700 9px 'JetBrains Mono', ui-monospace, monospace";
const tileWidth = 260;
const lineHeight = 10;
const tileRows = 12;
const tileHeight = lineHeight * tileRows;

interface Glyph {
  text: string;
  center: number;
  sideways: boolean;
  scale: number;
}
interface Lettering {
  number: number;
  title: string;
  glyphs: Glyph[];
  period: number;
}
interface CanvasProjection {
  sx: number;
  sy: number;
  x: number;
}

function measureLettering(context: CanvasRenderingContext2D, number: number, title: string, widths: Map<string, number>): Lettering {
  context.font = titleFont;
  const glyphs: Glyph[] = [{ text: String(number).padStart(2, "0"), center: .5, sideways: false, scale: .72 }];
  let cursor = 1;
  for (const [token] of title.matchAll(/[A-Za-z0-9]+|[\s\S]/gu)) {
    if (/^[A-Za-z0-9]+$/.test(token)) {
      cursor += .18;
      for (const text of token) {
        let width = widths.get(text);
        if (width === undefined) {
          width = context.measureText(text).width / 100 * 1.1;
          widths.set(text, width);
        }
        glyphs.push({ text, center: cursor + width / 2, sideways: true, scale: 1 });
        cursor += width;
      }
      cursor += .18;
    } else {
      if (token.trim()) glyphs.push({ text: token, center: cursor + .5, sideways: token === "ー", scale: 1 });
      cursor++;
    }
  }
  return { number, title, glyphs, period: cursor + 1 };
}

function firstGlyph(glyphs: Glyph[], position: number) {
  let start = 0;
  let end = glyphs.length;
  while (start < end) {
    const middle = (start + end) >>> 1;
    if (glyphs[middle]!.center < position) start = middle + 1;
    else end = middle;
  }
  return start;
}

function paintLettering(
  ctx: CanvasRenderingContext2D, motion: TailMotion, lettering: Lettering, sample: ReturnType<typeof tailSample>,
  { sx, sy, x }: CanvasProjection, fit: ReturnType<typeof tailViewportProjection>, time: number,
) {
  const { period, glyphs } = lettering;
  const { index, cell, length, still, state } = motion;
  const phase = (still ? motion.initialPhase : motion.letteringPhase) % period;
  const start = phase - length * .95 / cell;
  const end = phase - length * .04 / cell;
  const jitter = state === "err" && !still;
  const tick = Math.floor(time * 12);
  const seed = index * 7.3 + 1;
  ctx.font = titleFont;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  // Walk the visible portion of each repeat. A long title costs only as much as the visible text.
  for (let repeat = Math.floor(start / period); repeat <= Math.floor(end / period); repeat++) {
    const offset = repeat * period;
    const last = end - offset;
    for (let i = firstGlyph(glyphs, start - offset); i < glyphs.length && glyphs[i]!.center <= last; i++) {
      const glyph = glyphs[i]!;
      const distance = (phase - glyph.center - offset) * cell;
      sampleTail(motion, distance / length, sample);
      const size = sample.halfWidth * 2 * .66;
      if (size < 9) continue;
      const scale = size * glyph.scale / 100;
      const cos = glyph.sideways ? -sample.ny : sample.nx;
      const sin = glyph.sideways ? sample.nx : sample.ny;
      const drift = jitter
        ? (tailRandom(i * 3.3 + Math.floor(distance / (period * cell)) * 1.9 + tick * 7.1 + seed) - .5) * size * .28
        : 0;
      const glyphX = sample.x + sample.nx * drift;
      const glyphY = sample.y + sample.ny * drift;
      const glyphSx = sx * tailCoordinateScale(glyphX, fit.x);
      const glyphSy = sy * tailCoordinateScale(glyphY, fit.y);
      ctx.setTransform(glyphSx * scale * cos, glyphSy * scale * sin, -glyphSx * scale * sin, glyphSy * scale * cos,
        x + sx * projectTailCoordinate(glyphX, fit.x), sy * projectTailCoordinate(glyphY, fit.y));
      ctx.fillText(glyph.text, 0, 0);
    }
  }
}

function makePattern(ctx: CanvasRenderingContext2D, color: string, alert: boolean, text: string, density: number) {
  const tile = document.createElement("canvas");
  tile.width = Math.round(tileWidth * density);
  tile.height = Math.round(tileHeight * density);
  const log = tile.getContext("2d");
  if (!log) return null;
  log.setTransform(tile.width / tileWidth, 0, 0, tile.height / tileHeight, 0, 0);
  log.fillStyle = ink;
  log.fillRect(0, 0, tileWidth, tileHeight);
  log.fillStyle = color;
  log.globalAlpha = alert ? .6 : .5;
  log.font = logFont;
  log.textBaseline = "top";
  const lines = (text.match(/.{1,32}/gu) ?? []).map((line) => line.trim()).filter(Boolean).map((line) => {
    const phrase = line + "  ";
    return phrase.repeat(Math.ceil((tileWidth + 60) / Math.max(1, log.measureText(phrase).width)));
  });
  for (let row = 0; row < tileRows && lines.length; row++) {
    log.fillText(lines[row % lines.length]!, -(row * 37 % 60), row * lineHeight + .5);
  }
  return ctx.createPattern(tile, "repeat");
}

interface LogTile {
  pattern: CanvasPattern | null;
  color: string;
  text: string;
  generation: number;
  updatedAt: number;
}

function logText(slot: KyubiTailSlot) {
  const title = slot.item.title.slice(0, 64).replace(/\s+/g, " ").trim();
  const snippet = slot.snippet.slice(0, 192).replace(/\s+/g, " ").trim();
  return snippet === title ? title : [snippet, title].filter(Boolean).join("  ");
}

interface Tail {
  slot: KyubiTailSlot;
  motion: TailMotion;
  logText: string;
  log?: LogTile;
  lettering?: Lettering;
  path?: Path2D;
}

const focusPositions = [.69, .75, .81, .87, .93, .97, .63, .56];
const focusOffsets = [0, -.42, .42, -.69, .69];

function compareLayer(a: Tail, b: Tail) {
  return (a.motion.beckon - b.motion.beckon) || (Math.abs(b.motion.angle) - Math.abs(a.motion.angle))
    || (a.motion.index - b.motion.index);
}

export function createTailRenderer(context: CanvasRenderingContext2D) {
  const tails = new Map<string, Tail>();
  const layers: Tail[] = [];
  const widths = new Map<string, number>();
  const outline = createTailOutline();
  const sample = tailSample();
  const patternPosition: DOMMatrix2DInit = { a: 1, d: 1, e: 0, f: 0 };
  let density = 0;
  let previousSlots: readonly KyubiTailSlot[] | undefined;
  let previousTime: number | undefined;
  let fontRefresh = false;
  let tileGeneration = 0;
  let focus: { key: string; point: StagePoint } | undefined;

  function hitPath(x: number, y: number) {
    // Use the same path and paint order for pointer hits, including when tails overlap.
    for (let index = layers.length - 1; index >= 0; index--) {
      const { slot, path } = layers[index]!;
      if (path && context.isPointInPath(path, x, y)) return slot;
    }
  }

  function placeFocus(key: string, { sx, sy, x: offset }: CanvasProjection, top: ReturnType<typeof tailTopProjection>, viewport: StageViewport | undefined) {
    const tail = tails.get(key);
    if (!tail) return;
    const belongsToTail = (x: number, y: number) => hitPath(sx * x + offset, sy * y)?.item.key === key;
    if (focus?.key === key && belongsToTail(focus.point.x, focus.point.y)) return focus;
    const fit = tailViewportProjection(tail.motion, top, viewport);
    // Drawn tails overlap. Follow a visible part of this tail instead of its approximate screen position.
    for (const across of focusOffsets) {
      for (const progress of focusPositions) {
        sampleTail(tail.motion, progress, sample);
        const distance = across * sample.halfWidth;
        const x = projectTailCoordinate(sample.x + sample.nx * distance, fit.x);
        const y = projectTailCoordinate(sample.y + sample.ny * distance, fit.y);
        if (belongsToTail(x, y)) return { key, point: { x, y } };
      }
    }
  }

  function drawTail(
    tail: Tail, path: Path2D, attention: string | undefined, time: number, projection: CanvasProjection,
    fit: ReturnType<typeof tailViewportProjection>,
  ) {
    const { sx, sy } = projection;
    const { motion } = tail;
    const { still, state } = motion;
    const alert = state === "err";
    const { recovery } = tail.slot.item;
    const color = (recovery === "stale" ? staleColors : recovery ? recoveringColors : colors)[state];
    const highlight = tail.slot.item.key === attention;
    const flash = alert && !recovery && !still && time - motion.errorAt < .09;
    context.lineJoin = alert ? "miter" : "round";
    context.miterLimit = 8;
    context.lineWidth = highlight || (alert && !flash) ? 3 : 2.5;
    context.strokeStyle = highlight ? bone : alert && !flash ? color : ink;
    if (flash) {
      context.fillStyle = bone;
      context.fill(path);
      context.stroke(path);
      return;
    }
    const log = tail.log;
    // Coalesce rapid progress updates while animating. Status, font and density changes apply immediately.
    if (log?.color !== color || log.generation !== tileGeneration
      || (log.text !== tail.logText && (still || time - log.updatedAt >= .5))) {
      tail.log = {
        pattern: makePattern(context, color, alert, tail.logText, density),
        color, text: tail.logText, generation: tileGeneration, updatedAt: time,
      };
    }
    const pattern = tail.log?.pattern;
    patternPosition.e = -Math.round(((motion.index * 7.3 + 1) * 53 % tileWidth) * sx) / sx;
    patternPosition.f = -Math.round((motion.logY % tileHeight + designHeaderHeight) * sy) / sy;
    pattern?.setTransform(patternPosition);
    context.fillStyle = alert ? pattern ?? ink : color;
    context.fill(path);
    context.save();
    context.clip(path);
    context.fillStyle = alert ? color : ink;
    if (!alert) context.globalCompositeOperation = "destination-out";
    paintLettering(context, motion, tail.lettering!, sample, projection, fit, time);
    context.restore();
    if (!alert) {
      context.globalCompositeOperation = "destination-over";
      context.fillStyle = pattern ?? ink;
      context.fill(path);
      context.globalCompositeOperation = "source-over";
    }
    context.stroke(path);
  }

  const draw = (
    slots: readonly KyubiTailSlot[], positions: readonly TailPosition[], { root }: ReturnType<typeof characterLayout>,
    attention: string | undefined, elapsed: number, reducedMotion: boolean, pinFlick?: { key: string; seconds: number },
    revealSeconds?: number, sideTails?: readonly SideTail[], viewport?: StageViewport, focusKey?: string,
  ) => {
    const { canvas } = context;
    if (!canvas.clientWidth || !canvas.clientHeight) return false;
    const nextDensity = Math.min(globalThis.devicePixelRatio || 1, 2);
    const width = Math.round(canvas.clientWidth * nextDensity);
    const height = Math.round(canvas.clientHeight * nextDensity);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    if (density !== nextDensity) {
      density = nextDensity;
      patternPosition.a = tileWidth / Math.round(tileWidth * density);
      patternPosition.d = tileHeight / Math.round(tileHeight * density);
      tileGeneration++;
    }
    const left = viewport?.left ?? 0;
    const span = (viewport?.right ?? stageWidth) - left;
    const sx = width / span;
    const sy = height / stageHeight;
    const top = viewport?.top === undefined ? undefined : tailTopProjection(root.y, viewport.top);
    const standingViewport = viewport?.top === undefined ? undefined : viewport;
    const projection = { sx, sy, x: -left * sx };
    context.setTransform(sx, 0, 0, sy, projection.x, 0);
    context.clearRect(left, 0, span, stageHeight);
    const time = elapsed / 1000;
    const dt = Math.min(.05, Math.max(0, time - (previousTime ?? time)));
    previousTime = time;

    if (slots !== previousSlots) {
      previousSlots = slots;
      const active = new Set(slots.map(({ item }) => item.key));
      for (const key of tails.keys()) if (!active.has(key)) tails.delete(key);
    }
    layers.length = 0;
    for (let index = 0; index < slots.length; index++) {
      const slot = slots[index]!;
      const position = positions[index]!;
      const { fanIndex } = position;
      let tail = tails.get(slot.item.key);
      if (!tail) {
        tail = { slot, logText: logText(slot), motion: createTailMotion(fanIndex, slot.state) };
        tails.set(slot.item.key, tail);
      }
      if (tail.slot !== slot) tail.logText = logText(slot);
      tail.slot = slot;
      if (fontRefresh || tail.lettering?.number !== slot.number || tail.lettering.title !== slot.item.title) {
        tail.lettering = measureLettering(context, slot.number, slot.item.title, widths);
      }
      const pinSeconds = pinFlick?.key === slot.item.key ? pinFlick.seconds : undefined;
      stepTail(tail.motion, fanIndex, slot.state, position, root, time, dt, reducedMotion, pinSeconds, revealSeconds, sideTails?.[index]);
      layers.push(tail);
    }
    fontRefresh = false;
    layers.sort(compareLayer);
    for (const tail of layers) {
      const fit = tailViewportProjection(tail.motion, top, standingViewport);
      tail.path = outline(tail.motion, time, fit);
      drawTail(tail, tail.path, attention, time, projection, fit);
    }
    focus = focusKey === undefined ? undefined : placeFocus(focusKey, projection, top, standingViewport);
    return true;
  };

  return {
    draw,
    focusPoint: () => focus,
    invalidateFonts() {
      tileGeneration++;
      widths.clear();
      fontRefresh = true;
    },
    hit(clientX: number, clientY: number) {
      const { canvas } = context;
      const bounds = canvas.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      const x = (clientX - bounds.left) * canvas.width / bounds.width;
      const y = (clientY - bounds.top) * canvas.height / bounds.height;
      return hitPath(x, y);
    },
  };
}
