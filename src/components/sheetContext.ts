import { createContext } from "solid-js";

export type SheetReveal = (phase: number | "cancel" | "dismiss") => void;

export const SheetContext = createContext<{
  revealBackground: SheetReveal;
} | null>(null);
