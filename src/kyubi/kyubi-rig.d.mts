// Public embedding interface of the vendored kyubi-rig.mjs.
export interface State {
  mood: "idle" | "you" | "err";
  /** Each axis is in [-1, 1]. Positive points right or down on the canvas. */
  look?: { x: number; y: number };
  expression?: string;
  /** Aperture in [0, 1]. Omit to use the expression's mouth. */
  mouthOpen?: number;
  /** Lighting in [-1, 1], from cool shadow to warm light. */
  tint?: number;
}

export interface KyubiRig {
  frame(nowMs: number, state: State): boolean;
  dispose(): void;
}

export function mount(canvas: HTMLCanvasElement, options: {
  partUrl: (partId: string) => string;
  reducedMotion: boolean;
  stance?: "stand" | "lie";
}): Promise<KyubiRig>;
