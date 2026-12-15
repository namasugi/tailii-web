import type { MorphOrigin } from "./sheetMorph";
import { tailOrigin, takeTailOpen } from "./tailOrigin";

// 直前に押された部品を覚えておき、シートを「押した場所から開く」ために使う。
// キーボードで開いたときは、Enter / Space を押した部品を使う。
// 押していないのに開くシート（自動で出る確認カードなど）は、元の部品を持たない。

const pressWindowMs = 900;
let lastPress: { target: Element; time: number } | undefined;
let listening = false;

export function trackPressOrigin(): () => void {
  if (listening || typeof document === "undefined") return () => {};
  listening = true;
  const remember = (event: Event) => {
    if (event.target instanceof Element) lastPress = { target: event.target, time: performance.now() };
  };
  const rememberKey = (event: KeyboardEvent) => {
    if (event.key === "Enter" || event.key === " ") remember(event);
  };
  document.addEventListener("pointerdown", remember, true);
  document.addEventListener("click", remember, true);
  document.addEventListener("keydown", rememberKey, true);
  return () => {
    listening = false;
    lastPress = undefined;
    document.removeEventListener("pointerdown", remember, true);
    document.removeEventListener("click", remember, true);
    document.removeEventListener("keydown", rememberKey, true);
  };
}

/** 直前に押した部品のうち、selector に合うもの。 */
export function pressedElement(selector: string): HTMLElement | undefined {
  if (!lastPress || performance.now() - lastPress.time > pressWindowMs || !lastPress.target.isConnected) return;
  const match = lastPress.target.closest(selector);
  return match instanceof HTMLElement ? match : undefined;
}

function visibleBox(element: Element): DOMRect | undefined {
  if (!element.isConnected) return;
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  if (rect.bottom <= 0 || rect.top >= window.innerHeight || rect.right <= 0 || rect.left >= window.innerWidth) return;
  // 一覧の外へスクロールして切れている行は、元の場所として使わない。
  const scroller = element.closest(".session-results-list");
  if (scroller) {
    const frame = scroller.getBoundingClientRect();
    if (rect.bottom <= frame.top + 4 || rect.top >= frame.bottom - 4) return;
  }
  return rect;
}

export function elementOrigin(
  element: HTMLElement | undefined, options: { anchor?: string; ghost?: boolean } = {},
): MorphOrigin | undefined {
  const rect = element && visibleBox(element);
  if (!element || !rect) return;
  const anchor = options.anchor ? element.querySelector(options.anchor)?.getBoundingClientRect() : undefined;
  const anchored = anchor && anchor.width > 0 ? anchor : undefined;
  return {
    rect, anchor: anchored,
    ghost: options.ghost ? element : undefined,
    ghostHide: options.ghost && anchored ? options.anchor : undefined,
  };
}

const sessionSources = ".session-row, .tail-slot, .approval-strip";

function sessionRow(key: string): HTMLElement | undefined {
  for (const row of document.querySelectorAll<HTMLElement>(".session-row[data-session-key]")) {
    if (row.dataset.sessionKey === key) return row;
  }
}

/**
 * 会話を開いた元の部品。開くときは押した部品（行・尻尾・確認待ちの帯）、
 * 閉じるときは一覧に見えている行を優先し、無ければ開いた部品へ戻す。
 */
export function createSessionOrigin(key: () => string): () => MorphOrigin | undefined {
  let opened: HTMLElement | undefined;
  let fromTail = false;
  let first = true;
  return () => {
    if (first) {
      first = false;
      fromTail = takeTailOpen(key());
      opened = fromTail ? undefined : pressedElement(sessionSources) ?? sessionRow(key());
    }
    if (fromTail) {
      // 尻尾が見えているあいだは尻尾から開き、尻尾へ閉じる。隠れていれば下の行を使う。
      const tail = tailOrigin(key());
      const stage = document.querySelector(".kyubi-tail-canvas")?.getBoundingClientRect();
      if (stage && stage.width > 0 && tail.has()) return { rect: stage, tail };
    }
    const row = sessionRow(key());
    const source = opened?.matches(".session-row") ? (row ?? opened) : (opened ?? row);
    return sessionSourceOrigin(source) ?? sessionSourceOrigin(row);
  };
}

function sessionSourceOrigin(source: HTMLElement | undefined): MorphOrigin | undefined {
  // 尻尾は canvas に描いているので写しを作らない。行と帯は写しを重ねる。
  if (source?.matches(".tail-slot")) return elementOrigin(source);
  return elementOrigin(source, { anchor: ".session-title-text", ghost: true });
}

const controls = "button, a, summary, label, [role=button], [role=tab], [role=menuitem], .session-row";

/**
 * 押した部品そのものから開くシート用。開いたときに押していた部品を覚え、閉じるときもそこへ戻す。
 * 何も押さずに開いたときは undefined を返し続ける。
 */
export function createPressOrigin(): () => MorphOrigin | undefined {
  let source: HTMLElement | undefined;
  let first = true;
  return () => {
    if (first) {
      first = false;
      source = pressedElement(controls);
    }
    return elementOrigin(source);
  };
}
