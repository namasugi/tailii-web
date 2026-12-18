import { afterEach, describe, expect, it, vi } from "vitest";
import { bindFocusInput } from "../src/components/focusInput";

class FakeElement {
  private readonly attrs = new Map<string, string>();
  constructor(
    private readonly matchedSelectors: ReadonlySet<string> = new Set(),
    attrs?: Record<string, string>,
  ) {
    if (attrs) {
      for (const [key, value] of Object.entries(attrs)) this.attrs.set(key, value);
    }
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }

  closest(selector: string): FakeElement | null {
    for (const part of selector.split(",").map(item => item.trim())) {
      if (this.matchedSelectors.has(part)) return this;
    }
    return null;
  }
}

function setup() {
  vi.stubGlobal("Element", FakeElement);
  const root = new FakeElement();
  const listeners = new Map<string, Set<EventListener>>();
  const doc = {
    documentElement: root,
    addEventListener(type: string, listener: EventListener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: EventListener) {
      listeners.get(type)?.delete(listener);
    },
  };
  const dispose = bindFocusInput(doc as unknown as Document);

  function emit(type: string, event: Record<string, unknown>) {
    for (const listener of listeners.get(type) ?? []) {
      listener(event as unknown as Event);
    }
  }

  return { root, emit, dispose };
}

describe("bindFocusInput", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("pointerdown で mouse / touch を判定して属性を設定し、未信頼や空の pointerType を無視する", () => {
    const { root, emit, dispose } = setup();

    emit("pointerdown", { isTrusted: false, pointerType: "touch" });
    expect(root.hasAttribute("data-tailii-pointer")).toBe(false);
    expect(root.getAttribute("data-tailii-focus-input")).toBeNull();

    emit("pointerdown", { isTrusted: true, pointerType: "" });
    expect(root.hasAttribute("data-tailii-pointer")).toBe(false);

    emit("pointerdown", { isTrusted: true, pointerType: "mouse" });
    expect(root.getAttribute("data-tailii-pointer")).toBe("");
    expect(root.getAttribute("data-tailii-focus-input")).toBe("mouse");

    emit("pointerdown", { isTrusted: true, pointerType: "touch" });
    expect(root.getAttribute("data-tailii-pointer")).toBe("");
    expect(root.getAttribute("data-tailii-focus-input")).toBe("touch");

    emit("pointerdown", { isTrusted: true, pointerType: "pen" });
    expect(root.getAttribute("data-tailii-pointer")).toBe("");
    expect(root.getAttribute("data-tailii-focus-input")).toBe("touch");

    dispose();
  });

  it("touchstart で touch 入力として属性を設定し、未信頼イベントは無視する", () => {
    const { root, emit, dispose } = setup();

    emit("touchstart", { isTrusted: false });
    expect(root.hasAttribute("data-tailii-pointer")).toBe(false);

    emit("touchstart", { isTrusted: true });
    expect(root.getAttribute("data-tailii-pointer")).toBe("");
    expect(root.getAttribute("data-tailii-focus-input")).toBe("touch");

    dispose();
  });

  it("編集欄での通常キーや Tab 以外のナビゲーションキーではキーボード扱いに切り替えず、Tab では切り替える", () => {
    const { root, emit, dispose } = setup();
    emit("touchstart", { isTrusted: true });

    const input = new FakeElement(new Set(["input"]));
    const textarea = new FakeElement(new Set(["textarea"]));
    const select = new FakeElement(new Set(["select"]));
    const contentEditable = new FakeElement(new Set(["[contenteditable]"]), { contenteditable: "true" });

    for (const target of [input, textarea, select, contentEditable]) {
      emit("keydown", { isTrusted: true, key: "a", target });
      emit("keydown", { isTrusted: true, key: "Enter", target });
      emit("keydown", { isTrusted: true, key: "ArrowDown", target });
      emit("keydown", { isTrusted: true, key: " ", target });
      expect(root.hasAttribute("data-tailii-pointer")).toBe(true);
      expect(root.getAttribute("data-tailii-focus-input")).toBe("touch");
    }

    emit("keydown", { isTrusted: true, key: "Tab", shiftKey: true, target: input });
    expect(root.hasAttribute("data-tailii-pointer")).toBe(false);
    expect(root.getAttribute("data-tailii-focus-input")).toBe("keyboard");

    dispose();
  });

  it("contenteditable=false の要素上では編集欄とみなさずフォーカス移動キーで keyboard に切り替える", () => {
    const { root, emit, dispose } = setup();
    emit("touchstart", { isTrusted: true });

    const nonEditable = new FakeElement(new Set(["[contenteditable]"]), { contenteditable: "false" });
    emit("keydown", { isTrusted: true, key: "ArrowRight", target: nonEditable });
    expect(root.hasAttribute("data-tailii-pointer")).toBe(false);
    expect(root.getAttribute("data-tailii-focus-input")).toBe("keyboard");

    dispose();
  });

  it("非編集時のフォーカス移動キーで keyboard に切り替え、通常文字キーは無視する", () => {
    const { root, emit, dispose } = setup();
    const button = new FakeElement();

    const navKeys = [
      "Tab", "Escape", "Enter", " ",
      "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown",
      "Home", "End", "PageUp", "PageDown", "ContextMenu", "F10",
    ];
    for (const key of navKeys) {
      emit("touchstart", { isTrusted: true });
      emit("keydown", { isTrusted: true, key, target: button });
      expect(root.hasAttribute("data-tailii-pointer")).toBe(false);
      expect(root.getAttribute("data-tailii-focus-input")).toBe("keyboard");
    }

    emit("touchstart", { isTrusted: true });
    emit("keydown", { isTrusted: true, key: "a", target: button });
    expect(root.hasAttribute("data-tailii-pointer")).toBe(true);
    expect(root.getAttribute("data-tailii-focus-input")).toBe("touch");

    dispose();
  });

  it("isComposing・修飾キー・未信頼の keydown を無視する", () => {
    const { root, emit, dispose } = setup();
    const button = new FakeElement();
    emit("touchstart", { isTrusted: true });

    emit("keydown", { isTrusted: false, key: "Tab", target: button });
    emit("keydown", { isTrusted: true, isComposing: true, key: "Enter", target: button });
    emit("keydown", { isTrusted: true, altKey: true, key: "ArrowLeft", target: button });
    emit("keydown", { isTrusted: true, ctrlKey: true, key: "Tab", target: button });
    emit("keydown", { isTrusted: true, metaKey: true, key: "Enter", target: button });

    expect(root.hasAttribute("data-tailii-pointer")).toBe(true);
    expect(root.getAttribute("data-tailii-focus-input")).toBe("touch");

    dispose();
  });

  it("cleanup でリスナーを解除し属性を削除する", () => {
    const { root, emit, dispose } = setup();
    emit("pointerdown", { isTrusted: true, pointerType: "mouse" });
    expect(root.hasAttribute("data-tailii-pointer")).toBe(true);
    expect(root.getAttribute("data-tailii-focus-input")).toBe("mouse");

    dispose();
    expect(root.hasAttribute("data-tailii-pointer")).toBe(false);
    expect(root.getAttribute("data-tailii-focus-input")).toBeNull();

    emit("touchstart", { isTrusted: true });
    emit("keydown", { isTrusted: true, key: "Tab", target: new FakeElement() });
    expect(root.hasAttribute("data-tailii-pointer")).toBe(false);
    expect(root.getAttribute("data-tailii-focus-input")).toBeNull();
  });
});
