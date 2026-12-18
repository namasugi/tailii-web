export type FocusInputKind = "touch" | "mouse" | "keyboard";

const FOCUS_NAVIGATION_KEYS = new Set([
  "Tab",
  "Escape",
  "Enter",
  " ",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "ContextMenu",
  "F10",
]);

const EDITABLE_SELECTOR = "input, textarea, select, [contenteditable]";

function isEditableTarget(target: EventTarget | null): boolean {
  let element: Element | null = null;
  if (typeof Element !== "undefined" && target instanceof Element) {
    element = target;
  } else if (typeof Node !== "undefined" && target instanceof Node) {
    element = target.parentElement;
  }
  if (!element) return false;
  const editable = element.closest(EDITABLE_SELECTOR);
  if (!editable) return false;
  if (editable.getAttribute?.("contenteditable") === "false") return false;
  return true;
}

export function bindFocusInput(doc: Document = document): () => void {
  const root = doc.documentElement;
  if (!root) return () => {};

  const setPointer = (kind: "mouse" | "touch") => {
    root.setAttribute("data-tailii-focus-input", kind);
    root.setAttribute("data-tailii-pointer", "");
  };

  const setKeyboard = () => {
    root.setAttribute("data-tailii-focus-input", "keyboard");
    root.removeAttribute("data-tailii-pointer");
  };

  const onPointerDown = (event: PointerEvent) => {
    if (!event.isTrusted || !event.pointerType) return;
    setPointer(event.pointerType === "mouse" ? "mouse" : "touch");
  };

  const onTouchStart = (event: TouchEvent) => {
    if (!event.isTrusted) return;
    setPointer("touch");
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!event.isTrusted || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (!FOCUS_NAVIGATION_KEYS.has(event.key)) return;
    if (event.key !== "Tab" && isEditableTarget(event.target)) return;
    setKeyboard();
  };

  const passiveCapture: AddEventListenerOptions = { capture: true, passive: true };
  doc.addEventListener("pointerdown", onPointerDown, passiveCapture);
  doc.addEventListener("touchstart", onTouchStart, passiveCapture);
  doc.addEventListener("keydown", onKeyDown, true);

  return () => {
    doc.removeEventListener("pointerdown", onPointerDown, passiveCapture);
    doc.removeEventListener("touchstart", onTouchStart, passiveCapture);
    doc.removeEventListener("keydown", onKeyDown, true);
    root.removeAttribute("data-tailii-pointer");
    root.removeAttribute("data-tailii-focus-input");
  };
}
