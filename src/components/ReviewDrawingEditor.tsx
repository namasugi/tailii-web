import { Portal, Show, type JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, onCleanup, onSettled, untrack } from "solid-js";
import type { ReviewDrawing, ReviewPin } from "../domain/reviewDraft";
import {
  exportReviewDrawing, fittedReviewView, limitReviewView, renderReviewStrokes, reviewGestureIntent, reviewMediaRect,
  reviewPointLimit, reviewSourcePoint, reviewStrokeLimit, zoomReviewView,
  type ReviewPoint, type ReviewSize,
} from "../domain/reviewDrawingView";
import { t } from "../i18n/locale";
import "./reviewDrawing.css";

export function ReviewInk(props: { size: ReviewSize; strokes: readonly number[][] }) {
  let canvas!: HTMLCanvasElement;
  const scale = () => Math.min(1, 1600 / Math.max(props.size.width, props.size.height));
  const width = () => Math.max(1, Math.round(props.size.width * scale()));
  const height = () => Math.max(1, Math.round(props.size.height * scale()));
  createEffect(
    () => [props.strokes, width(), height()] as const,
    ([strokes, w, h]) => {
      if (!canvas) return;
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      const context = canvas.getContext("2d");
      if (context) {
        context.clearRect(0, 0, w, h);
        renderReviewStrokes(context, w, h, strokes);
      }
    },
  );
  return <canvas ref={canvas} class="review-drawing-ink" aria-hidden="true" />;
}

interface ReviewDrawingEditorProps {
  asset: string;
  label: string;
  size: ReviewSize;
  drawing?: ReviewDrawing;
  pin?: ReviewPin;
  imageSource?: string;
  startDrawing?: boolean;
  canDraw: boolean;
  marking?: boolean;
  onChange: (drawing: ReviewDrawing | undefined) => void;
  onDrawingBusyChange?: (busy: boolean) => void;
  onEditorActiveChange?: (active: boolean) => void;
  onDrawingOpenChange: (open: boolean) => void;
  historyMount?: HTMLElement;
  onReadHtml?: () => void;
  children: JSX.Element;
}

const midpoint = (a: ReviewPoint, b: ReviewPoint) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const distance = (a: ReviewPoint, b: ReviewPoint) => Math.hypot(a.x - b.x, a.y - b.y);

function UndoIcon(props: { reverse?: boolean }) {
  return <span aria-hidden="true" class="review-icon review-drawing-icon"
    data-reverse={props.reverse ? "true" : undefined}
    style={{ "--review-icon": `url(${import.meta.env.BASE_URL}review-icons/arrow-back-up.svg)` }} />;
}

type Gesture =
  | { type: "intent"; id: number; origin: ReviewPoint }
  | { type: "ink"; id: number; points: number[]; previous: ReviewPoint }
  | { type: "pinch"; first: number; second: number; center: ReviewPoint; distance: number }
  | { type: "pinch-end"; id: number; previous: ReviewPoint };

export function ReviewDrawingEditor(props: ReviewDrawingEditorProps) {
  const strokes = () => props.drawing?.asset === props.asset ? props.drawing.strokes : [];
  const [undone, setUndone] = createSignal<number[][]>([]);
  const [pending, setPending] = createSignal<number[]>();
  const [view, setView] = createSignal(fittedReviewView);
  const [viewport, setViewport] = createSignal<ReviewSize>({ width: 1, height: 1 });
  const [saving, setSaving] = createSignal(false);
  const [replacePrompt, setReplacePrompt] = createSignal(false);
  const [replaceAllowed, setReplaceAllowed] = createSignal(false);
  const pointsUsed = createMemo(() => strokes().reduce((sum, line) => sum + line.length / 2, 0));
  const atCapacity = () => strokes().length >= reviewStrokeLimit || pointsUsed() >= reviewPointLimit;
  const footprint = createMemo(() => reviewMediaRect(viewport(), props.size, view()));
  const dimensionalScale = () => footprint().width / props.size.width;
  const drawing = () => !!props.startDrawing && props.canDraw && !replacePrompt();
  const active = () => !!props.startDrawing || view().zoom > 1.01;
  const pointers = new Map<number, ReviewPoint>();
  let gesture: Gesture | undefined;
  let clip!: HTMLDivElement;
  let disposed = false;
  let revision = 0;
  let wasEditing = false;

  onCleanup(() => {
    disposed = true;
    const releaseBusy = (untrack(saving) || gesture?.type === "ink") && props.onDrawingBusyChange;
    const releaseEditor = untrack(active) && props.onEditorActiveChange;
    queueMicrotask(() => {
      if (releaseBusy) releaseBusy(false);
      if (releaseEditor) releaseEditor(false);
    });
  });

  createEffect(() => props.startDrawing === true, start => {
    if (start) {
      if (props.drawing && props.drawing.asset !== props.asset && !replaceAllowed()) setReplacePrompt(true);
      props.onEditorActiveChange?.(true);
    } else if (wasEditing) {
      if (gesture?.type === "ink" && !saving()) props.onDrawingBusyChange?.(false);
      gesture = undefined;
      pointers.clear();
      setPending(undefined);
      setReplacePrompt(false);
      setReplaceAllowed(false);
      setView(fittedReviewView);
      props.onEditorActiveChange?.(false);
    }
    wasEditing = start;
  });

  function begin() {
    if (props.marking) return;
    const canDraw = props.canDraw;
    if (!canDraw && view().zoom <= 1.01) {
      props.onEditorActiveChange?.(false);
      return;
    }
    props.onEditorActiveChange?.(true);
    if (canDraw && !props.startDrawing) props.onDrawingOpenChange(true);
  }

  onSettled(() => {
    const resize = () => {
      const size = { width: clip.clientWidth, height: clip.clientHeight };
      if (!size.width || !size.height) return;
      setViewport(size);
      setView(previous => limitReviewView(size, props.size, previous));
    };
    const observer = new ResizeObserver(resize);
    const wheel = (event: WheelEvent) => {
      if (props.marking || !event.deltaY || (!event.ctrlKey && !event.metaKey)) return;
      event.preventDefault();
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      setZoom(view().zoom * Math.exp(-delta * .002), location(event));
      begin();
    };
    observer.observe(clip);
    resize();
    clip.addEventListener("wheel", wheel, { passive: false });
    return () => {
      observer.disconnect();
      clip.removeEventListener("wheel", wheel);
    };
  });

  function location(event: MouseEvent): ReviewPoint {
    const rect = clip.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function setZoom(zoom: number, from = { x: viewport().width / 2, y: viewport().height / 2 }, to = from) {
    setView(previous => zoomReviewView(viewport(), props.size, previous, zoom, from, to));
  }

  function pan(previous: ReviewPoint, current: ReviewPoint) {
    setView(value => limitReviewView(viewport(), props.size, {
      zoom: value.zoom, x: value.x + current.x - previous.x, y: value.y + current.y - previous.y,
    }));
  }

  function beginInk(event: PointerEvent, origin: ReviewPoint): boolean {
    if (!props.canDraw || replacePrompt() || atCapacity()) return false;
    if (props.drawing && props.drawing.asset !== props.asset && !replaceAllowed()) return false;
    const start = reviewSourcePoint(viewport(), props.size, view(), origin);
    if (!start) return false;
    event.preventDefault();
    event.stopPropagation();
    clip.setPointerCapture(event.pointerId);
    gesture = { type: "ink", id: event.pointerId, points: [start.x, start.y], previous: origin };
    setPending([start.x, start.y]);
    props.onDrawingBusyChange?.(true);
    return true;
  }

  function pointerDown(event: PointerEvent) {
    if (event.button !== 0 || pointers.size >= 2 || props.marking) return;
    const current = location(event);
    pointers.set(event.pointerId, current);
    if (pointers.size === 2) {
      const [[first, a], [second, b]] = Array.from(pointers) as [[number, ReviewPoint], [number, ReviewPoint]];
      clip.setPointerCapture(first);
      clip.setPointerCapture(second);
      gesture = { type: "pinch", first, second, center: midpoint(a, b), distance: Math.max(1, distance(a, b)) };
      setPending(undefined);
      props.onDrawingBusyChange?.(true);
      return;
    }
    if ((drawing() || event.pointerType === "pen") && beginInk(event, current)) return;
    gesture = { type: "intent", id: event.pointerId, origin: current };
  }

  function pointerMove(event: PointerEvent) {
    if (!pointers.has(event.pointerId)) return;
    const current = location(event);
    pointers.set(event.pointerId, current);
    if (!gesture) return;
    if (gesture.type === "intent") {
      if (gesture.id !== event.pointerId) return;
      const choice = reviewGestureIntent(current.x - gesture.origin.x, current.y - gesture.origin.y);
      if (choice === "swipe") {
        gesture = undefined;
        return;
      }
      if (choice !== "ink") return;
      if (!beginInk(event, gesture.origin)) {
        gesture = undefined;
        return;
      }
    }
    event.stopPropagation();
    if (gesture.type === "pinch") {
      const a = pointers.get(gesture.first);
      const b = pointers.get(gesture.second);
      if (!a || !b) return;
      const center = midpoint(a, b);
      const span = Math.max(1, distance(a, b));
      setZoom(view().zoom * span / gesture.distance, gesture.center, center);
      gesture.center = center;
      gesture.distance = span;
    } else if (gesture.id === event.pointerId && gesture.type === "pinch-end") {
      pan(gesture.previous, current);
      gesture.previous = current;
    } else if (gesture.id === event.pointerId && gesture.type === "ink") {
      if (distance(gesture.previous, current) < 1.25 || pointsUsed() + gesture.points.length / 2 >= reviewPointLimit) return;
      const point = reviewSourcePoint(viewport(), props.size, view(), current, true);
      if (!point) return;
      gesture.previous = current;
      gesture.points.push(point.x, point.y);
      setPending([...gesture.points]);
    }
  }

  function pointerEnd(event: PointerEvent, cancelled: boolean) {
    if (!pointers.delete(event.pointerId)) return;
    const ended = gesture;
    gesture = undefined;
    if (ended && ended.type !== "intent") event.stopPropagation();
    if (ended?.type === "ink" && ended.id === event.pointerId) {
      if (!cancelled) {
        begin();
        commit([...strokes(), ended.points]);
        setUndone([]);
      } else if (!saving()) props.onDrawingBusyChange?.(false);
    } else if (ended?.type === "intent" && !cancelled && props.canDraw && !props.startDrawing
      && distance(ended.origin, location(event)) < 8) {
      begin();
    }
    setPending(undefined);
    const remaining = pointers.entries().next().value;
    if (remaining) gesture = { type: "pinch-end", id: remaining[0], previous: remaining[1] };
    else if (ended?.type === "pinch" || ended?.type === "pinch-end") {
      if (!cancelled) begin();
      if (!saving()) props.onDrawingBusyChange?.(false);
    }
  }

  function undo() {
    const last = strokes().at(-1);
    if (!last || gesture?.type === "ink") return;
    setUndone(previous => [last, ...previous]);
    commit(strokes().slice(0, -1));
  }

  function redo() {
    const first = undone()[0];
    if (!first || gesture?.type === "ink") return;
    commit([...strokes(), first]);
    setUndone(previous => previous.slice(1));
  }

  function commit(lines: number[][]) {
    const current = ++revision;
    const value = lines.length ? { asset: props.asset, ...props.size, strokes: lines } : undefined;
    const busy = !!value;
    setSaving(busy);
    props.onDrawingBusyChange?.(busy);
    props.onChange(value);
    if (!value) return;
    void exportReviewDrawing(props.size, lines, props.imageSource).catch(() => undefined).then(png => {
      if (disposed || current !== revision) return;
      if (png && props.drawing?.asset === value.asset) props.onChange({ ...value, png });
      setSaving(false);
      if (!gesture || gesture.type === "intent") props.onDrawingBusyChange?.(false);
    });
  }

  function keyDown(event: KeyboardEvent) {
    if (event.key === "+" || event.key === "=" || event.key === "-") {
      event.preventDefault();
      setZoom(view().zoom * (event.key === "-" ? 1 / 1.4 : 1.4));
      begin();
    } else if (event.key === "Enter" && !props.startDrawing && props.canDraw) {
      event.preventDefault();
      begin();
    } else if (event.key === "0" && active()) {
      event.preventDefault();
      setView(fittedReviewView);
      if (!props.startDrawing) props.onEditorActiveChange?.(false);
    } else if (event.key.startsWith("Arrow") && active()) {
      event.preventDefault();
      pan({ x: 0, y: 0 }, {
        x: event.key === "ArrowLeft" ? 24 : event.key === "ArrowRight" ? -24 : 0,
        y: event.key === "ArrowUp" ? 24 : event.key === "ArrowDown" ? -24 : 0,
      });
    }
  }

  function historyButtons() {
    return <div class="review-drawing-toolbar review-drawing-history" role="group" aria-label={t("描き込みの編集履歴", "Drawing history")} data-review-no-swipe="">
      <button type="button" aria-label={t("取り消し", "Undo")} disabled={!strokes().length} onClick={undo}><UndoIcon /></button>
      <button type="button" aria-label={t("やり直し", "Redo")} disabled={!undone().length} onClick={redo}><UndoIcon reverse /></button>
    </div>;
  }

  return <div class="review-drawing-inline" data-engaged={active() ? "true" : undefined}>
    <div ref={clip} class="review-drawing-viewport" tabindex={0} role="region" aria-label={t(`${props.label}のプレビュー`, `Preview of ${props.label}`)}
      data-review-no-swipe={props.startDrawing ? "" : undefined}
      data-drawing={drawing() ? "true" : "false"}
      onPointerDown={pointerDown} onPointerMove={pointerMove}
      onPointerUp={event => pointerEnd(event, false)} onPointerCancel={event => pointerEnd(event, true)}
      onLostPointerCapture={event => { if (event.target === event.currentTarget) pointerEnd(event, true); }}
      onPointerLeave={event => {
        if ((!gesture || gesture.type === "intent") && !event.currentTarget.hasPointerCapture(event.pointerId)) pointerEnd(event, true);
      }} onKeyDown={keyDown}>
      <div class="review-drawing-plane" style={{
        width: props.size.width + "px", height: props.size.height + "px",
        transform: `translate(${footprint().x}px, ${footprint().y}px) scale(${dimensionalScale()})`,
      }}>
        {props.children}
        <ReviewInk size={props.size} strokes={strokes()} />
        <Show when={pending()}>{stroke => <ReviewInk size={props.size} strokes={[stroke()]} />}</Show>
        <Show when={props.pin}>{pin =>
          <span class="review-media-pin" aria-hidden="true" style={{ left: pin().x + "%", top: pin().y + "%" }} />
        }</Show>
      </div>
    </div>
    <Show when={props.startDrawing && !props.marking && props.canDraw}>
      <Show when={strokes().length || undone().length}>
        <Show when={props.historyMount} keyed fallback={historyButtons()}>{host =>
          <Portal mount={host}>{historyButtons()}</Portal>
        }</Show>
      </Show>
    </Show>
    <Show when={props.startDrawing && !props.marking && props.canDraw && (atCapacity() || replacePrompt())}>
      <div class="review-drawing-actions" data-review-no-swipe="">
        <Show when={drawing() && atCapacity()}>
          <p role="status">{t("これ以上は描けません。線を取り消せます。", "Stroke limit reached. You can undo previous strokes.")}</p>
        </Show>
        <Show when={replacePrompt()}>
          <p role="alert">{t("別の素材の描き込みがあります。", "Another asset already has a drawing.")}</p>
          <div class="review-drawing-toolbar">
            <button type="button" onClick={() => { setReplaceAllowed(true); setReplacePrompt(false); }}>{t("この素材に描く", "Draw on This Asset")}</button>
            <button type="button" onClick={() => props.onDrawingOpenChange(false)}>{t("戻る", "Back")}</button>
          </div>
        </Show>
      </div>
    </Show>
    <Show when={!active() && !props.marking && props.onReadHtml}>
      <button type="button" class="review-html-read" data-review-no-swipe="" onClick={() => props.onReadHtml?.()}>{t("ページを見る", "View Page")}</button>
    </Show>
  </div>;
}
