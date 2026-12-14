import { swipeVerdict } from "./reviewDraft";

export type ReviewSwipeDirection = "ok" | "fix";

export interface ReviewSwipeMotion {
  x: number;
  y: number;
  rotation: number;
  intensity: number;
  direction?: ReviewSwipeDirection;
  ready: boolean;
}

const bound = (value: number, limit: number) => Math.min(Math.max(value, -limit), limit);

export function reviewSwipeMotion(dx: number, dy: number, elapsedMs: number, width: number): ReviewSwipeMotion {
  const x = bound(dx, width);
  const direction = Math.abs(dx) > 14 ? dx > 0 ? "ok" : "fix" : undefined;
  return {
    x,
    y: bound(dy * .38, 38),
    rotation: bound(x / Math.max(width, 1) * 20, 16),
    intensity: Math.min(Math.abs(dx) / Math.max(width * .26, 54), 1),
    direction,
    ready: swipeVerdict(dx, dy, elapsedMs, width) !== undefined,
  };
}
