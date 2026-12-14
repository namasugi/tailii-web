import { afterEach, describe, expect, it, vi } from "vitest";
import { bindSearchScroll } from "../src/components/searchScroll";

class FakeElement extends EventTarget {
  clientHeight = 120;
  clientWidth = 120;

  constructor(
    private selector = "",
    readonly scrollHeight = 120,
    readonly scrollWidth = 120,
  ) { super(); }

  closest(selectors: string): FakeElement | null {
    return selectors.split(", ").includes(this.selector) ? this : null;
  }
}

function startSearch() {
  vi.stubGlobal("Element", FakeElement);
  const shell = new FakeElement();
  const stop = bindSearchScroll(shell as unknown as HTMLElement);
  const drag = (target: FakeElement, x: number, y: number) => {
    const fire = (type: string, clientX: number, clientY: number) => {
      const event = new Event(type, { cancelable: true });
      Object.defineProperties(event, {
        target: { value: target },
        touches: { value: [{ clientX, clientY }] },
      });
      shell.dispatchEvent(event);
      return event.defaultPrevented;
    };
    fire("touchstart", 0, 0);
    return fire("touchmove", x, y);
  };
  return { stop, drag };
}

afterEach(() => vi.unstubAllGlobals());

describe("search scrolling", () => {
  it("blocks vertical movement outside the list and releases it when search ends", () => {
    const { stop, drag } = startSearch();
    const heading = new FakeElement(".app-header");
    expect(drag(heading, 0, -40)).toBe(true);
    stop();
    expect(drag(heading, 0, -40)).toBe(false);
  });

  it("allows vertical movement in a scrolling list and blocks movement in a fully visible list", () => {
    const { drag } = startSearch();
    expect(drag(new FakeElement(".session-results-list", 230), 0, -40)).toBe(false);
    expect(drag(new FakeElement(".session-results-list"), 0, -40)).toBe(true);
    expect(drag(new FakeElement(".filter-tray", 230), 0, -40)).toBe(false);
  });

  it("allows only horizontal movement on a scrolling tab ribbon", () => {
    const { drag } = startSearch();
    const ribbon = new FakeElement(".filter-tab-ribbon", 120, 240);
    expect(drag(ribbon, -40, 5)).toBe(false);
    expect(drag(ribbon, 5, -40)).toBe(true);
    expect(drag(new FakeElement(".filter-tab-ribbon"), -40, 5)).toBe(true);
  });
});
