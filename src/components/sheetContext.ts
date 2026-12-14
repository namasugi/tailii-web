import { createContext } from "solid-js";

export type SheetReveal = (phase: number | "cancel" | "dismiss") => void;

export const SheetContext = createContext<{
  registerHistory: (dismiss: (immediate?: boolean) => boolean) => () => void;
  revealBackground: SheetReveal;
} | null>(null);
