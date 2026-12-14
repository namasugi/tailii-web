export interface ReviewPoint { x: number; y: number }
export interface ReviewSize { width: number; height: number }
export interface ReviewView extends ReviewPoint { zoom: number }

export const fittedReviewView: ReviewView = { zoom: 1, x: 0, y: 0 };
export const reviewZoomLimit = 8;
export const reviewStrokeLimit = 32;
export const reviewPointLimit = 8_000;

export function reviewGestureIntent(dx: number, dy: number): "swipe" | "ink" | undefined {
  const horizontal = Math.abs(dx);
  const vertical = Math.abs(dy);
  if (horizontal >= 9 && horizontal >= vertical * 1.3) return "swipe";
  if (vertical >= 7 && vertical >= horizontal * 1.03) return "ink";
  return undefined;
}

export function reviewFit(viewport: ReviewSize, media: ReviewSize): number {
  return Math.min(viewport.width / media.width, viewport.height / media.height, 1);
}

export function reviewMediaRect(viewport: ReviewSize, media: ReviewSize, view: ReviewView) {
  const scale = reviewFit(viewport, media) * view.zoom;
  const width = media.width * scale;
  const height = media.height * scale;
  return { x: (viewport.width - width) / 2 + view.x, y: (viewport.height - height) / 2 + view.y, width, height };
}

export function limitReviewView(viewport: ReviewSize, media: ReviewSize, view: ReviewView): ReviewView {
  const { width, height } = reviewMediaRect(viewport, media, view);
  const constrain = (offset: number, available: number, rendered: number) => {
    const limit = Math.max(0, (rendered - available) / 2);
    return limit ? Math.min(limit, Math.max(-limit, offset)) : 0;
  };
  return { zoom: view.zoom, x: constrain(view.x, viewport.width, width), y: constrain(view.y, viewport.height, height) };
}

export function zoomReviewView(viewport: ReviewSize, media: ReviewSize, view: ReviewView,
  zoom: number, from: ReviewPoint, to = from): ReviewView {
  const value = Math.min(reviewZoomLimit, Math.max(1, zoom));
  const scale = value / view.zoom;
  const x = viewport.width / 2;
  const y = viewport.height / 2;
  return limitReviewView(viewport, media, {
    zoom: value, x: to.x - x + (x + view.x - from.x) * scale,
    y: to.y - y + (y + view.y - from.y) * scale,
  });
}

export function reviewSourcePoint(viewport: ReviewSize, media: ReviewSize, view: ReviewView,
  point: ReviewPoint, clamp = false): ReviewPoint | undefined {
  const rect = reviewMediaRect(viewport, media, view);
  if (!rect.width || !rect.height) return;
  const x = (point.x - rect.x) / rect.width;
  const y = (point.y - rect.y) / rect.height;
  if (!clamp && (x < 0 || x > 1 || y < 0 || y > 1)) return;
  const round = (value: number) => Math.round(Math.max(0, Math.min(1, value)) * 1e5) / 1e5;
  return { x: round(x), y: round(y) };
}

export function renderReviewStrokes(context: CanvasRenderingContext2D, width: number, height: number,
  strokes: readonly number[][]): void {
  const lineWidth = Math.max(1.5, Math.min(width, height) * .012);
  context.lineCap = "round";
  context.lineJoin = "round";
  for (const stroke of strokes) {
    if (stroke.length < 2) continue;
    const startX = stroke[0]! * width;
    const startY = stroke[1]! * height;
    context.beginPath();
    context.moveTo(startX, startY);
    if (stroke.length === 2) context.lineTo(startX + .05, startY);
    for (let index = 2; index < stroke.length - 1; index += 2) context.lineTo(stroke[index]! * width, stroke[index + 1]! * height);
    context.lineWidth = lineWidth * 1.65;
    context.strokeStyle = "#f2ede4";
    context.stroke();
    context.lineWidth = lineWidth;
    context.strokeStyle = "#e60965";
    context.stroke();
  }
}

export async function exportReviewDrawing(size: ReviewSize, strokes: readonly number[][], source?: string): Promise<string | undefined> {
  if (!strokes.length) return;
  let image: HTMLImageElement | undefined;
  if (source) {
    try {
      image = new Image();
      image.src = source;
      await image.decode();
    } catch {
      image = undefined;
    }
  }
  const maximumDataLength = 4 * Math.floor(512 * 1024 / 3);
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (!context) return;
  for (const maxSide of [1280, 960, 720, 540, 360, 240]) {
    const scale = Math.min(1, maxSide / Math.max(size.width, size.height));
    canvas.width = Math.max(1, Math.round(size.width * scale));
    canvas.height = Math.max(1, Math.round(size.height * scale));
    if (image) context.drawImage(image, 0, 0, canvas.width, canvas.height);
    renderReviewStrokes(context, canvas.width, canvas.height, strokes);
    const png = canvas.toDataURL("image/png");
    if (png.startsWith("data:image/png;base64,") && png.length - 22 <= maximumDataLength) return png;
  }
  return undefined;
}
