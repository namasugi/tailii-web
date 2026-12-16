import { describe, expect, it, vi } from "vitest";
import { createConversationHistory } from "../src/components/conversationHistory";

const appUrl = "http://127.0.0.1:5197/#review-demo";
const previousUrl = "http://127.0.0.1:5197/";
const baseState = { anotherOwner: ["list", 1] };

function setup() {
  const events = new EventTarget();
  const entries = [{ url: previousUrl, state: null as unknown }, { url: appUrl, state: baseState }];
  const requestedMoves: number[] = [];
  const location = { href: appUrl };
  let position = 1;
  let current: string | undefined;
  const navigate = (delta: number) => {
    const destination = entries[position + delta];
    if (!destination) return;
    position += delta;
    location.href = destination.url;
    events.dispatchEvent(Object.assign(new Event("popstate"), { state: destination.state }));
  };
  const history = {
    get state() { return entries[position]?.state; },
    pushState: vi.fn((state: unknown, _: string, url?: string) => {
      entries.splice(++position, entries.length, { url: url ?? location.href, state });
    }),
    go: vi.fn((delta: number) => { requestedMoves.push(delta); }),
  };
  const route = createConversationHistory(Object.assign(events, { history, location }), () => { current = undefined; });
  route.listen();
  const open = (name: string) => {
    const show = () => { current = name; };
    route.open(show, () => { show(); return true; });
  };
  const register = (dismissSynchronously = true) => {
    const dismiss = vi.fn(() => {
      if (dismissSynchronously) unregister();
      return true;
    });
    const unregister = route.registerSheet(dismiss);
    return { dismiss, unregister };
  };
  return {
    history, route, open, register, entries, navigate,
    flushMove: () => { const delta = requestedMoves.shift(); if (delta !== undefined) navigate(delta); },
    current: () => current,
    url: () => location.href,
  };
}

describe("conversation history", () => {
  it("uses the existing URL and leaves the previous state intact when going back and forward", () => {
    const app = setup();
    app.open("first");
    app.open("second");
    expect(app.history.pushState).toHaveBeenCalledTimes(1);
    expect(app.url()).toBe(appUrl);
    expect(JSON.stringify(app.history.state)).not.toContain("second");
    app.navigate(-1);
    expect(app.current()).toBeUndefined();
    expect(app.history.state).toBe(baseState);
    expect(app.history.go).not.toHaveBeenCalled();
    app.navigate(1);
    expect(app.current()).toBe("second");
    app.navigate(-1);
    app.navigate(-1);
    expect(app.url()).toBe(previousUrl);
  });

  it("releases a dismissed conversation and ignores an immediate forward to it", () => {
    const app = setup();
    app.open("first");
    app.route.close();
    expect(app.current()).toBeUndefined();
    app.flushMove();
    expect(app.history.state).toBe(baseState);
    app.navigate(1);
    expect(app.current()).toBeUndefined();
    app.flushMove();
    expect(app.history.state).toBe(baseState);
    app.open("second");
    expect(app.entries).toHaveLength(3);
    app.navigate(-1);
    app.navigate(-1);
    expect(app.url()).toBe(previousUrl);
  });

  it("puts a rapid reopen on the list entry after the requested traversal completes", () => {
    const app = setup();
    app.open("first");
    app.route.close();
    app.open("second");
    expect(app.history.pushState).toHaveBeenCalledTimes(1);
    app.flushMove();
    expect(app.current()).toBe("second");
    expect(app.entries).toHaveLength(3);
    app.navigate(-1);
    expect(app.current()).toBeUndefined();
    expect(app.history.state).toBe(baseState);
  });

  it("dismisses only the top child on Back and does not restore dismissed children on Forward", () => {
    const app = setup();
    app.open("first");
    const child = app.register();
    const nested = app.register();
    app.navigate(-1);
    expect(nested.dismiss).toHaveBeenCalledOnce();
    expect(child.dismiss).not.toHaveBeenCalled();
    expect(app.history.go).not.toHaveBeenCalled();
    expect(app.current()).toBe("first");
    app.navigate(1);
    app.flushMove();
    expect(app.current()).toBe("first");
    expect(nested.dismiss).toHaveBeenCalledOnce();
    child.unregister();
    expect(app.history.go).toHaveBeenCalledWith(-1);
    app.flushMove();
    app.navigate(-1);
    expect(app.current()).toBeUndefined();
    expect(app.history.state).toBe(baseState);
  });

  it("adds a child opened during another child's cleanup from the conversation entry", () => {
    const app = setup();
    app.open("first");
    app.register().unregister();
    const next = app.register();
    expect(app.history.pushState).toHaveBeenCalledTimes(2);
    app.flushMove();
    expect(app.history.pushState).toHaveBeenCalledTimes(3);
    expect(app.entries).toHaveLength(4);
    app.navigate(-1);
    expect(next.dismiss).toHaveBeenCalledOnce();
    expect(app.current()).toBe("first");
  });

  it("closes a sheet opened from the list before Back can leave the app", () => {
    const app = setup();
    const sheet = app.register();
    expect(app.url()).toBe(appUrl);
    expect(app.entries).toHaveLength(3);
    app.navigate(-1);
    expect(sheet.dismiss).toHaveBeenCalledOnce();
    expect(app.history.state).toBe(baseState);
    expect(app.history.go).not.toHaveBeenCalled();
    app.navigate(1);
    app.flushMove();
    expect(sheet.dismiss).toHaveBeenCalledOnce();
    expect(app.history.state).toBe(baseState);
    app.navigate(-1);
    expect(app.url()).toBe(previousUrl);
  });

  it("keeps Back available for a list sheet after the conversation closes", () => {
    const app = setup();
    app.open("first");
    const settings = app.register();
    app.route.close();
    expect(app.current()).toBeUndefined();
    expect(app.history.go).not.toHaveBeenCalled();

    app.navigate(-1);
    expect(settings.dismiss).toHaveBeenCalledWith(true);
    expect(app.url()).toBe(appUrl);
    app.flushMove();
    expect(app.history.state).toBe(baseState);
    expect(app.current()).toBeUndefined();
  });

  it("returns to the list when conversation-owned sheets unmount with their conversation", () => {
    const app = setup();
    app.open("first");
    const child = app.register();
    const nested = app.register();
    app.route.close();
    child.unregister();
    nested.unregister();

    expect(app.history.go).toHaveBeenCalledWith(-3);
    app.flushMove();
    expect(app.history.state).toBe(baseState);
    expect(child.dismiss).not.toHaveBeenCalled();
    expect(nested.dismiss).not.toHaveBeenCalled();
  });

  it("opens the created conversation after the new-session sheet returns to the list entry", () => {
    const app = setup();
    app.register().unregister();
    app.open("created");
    expect(app.current()).toBeUndefined();
    app.flushMove();
    expect(app.current()).toBe("created");
    expect(app.entries).toHaveLength(3);
    app.navigate(-1);
    expect(app.current()).toBeUndefined();
    expect(app.history.state).toBe(baseState);
  });

  it("does not traverse again when native Back precedes the end of a sheet's exit animation", () => {
    const app = setup();
    app.open("first");
    const parent = app.register();
    const front = app.register(false);
    app.navigate(-1);
    front.unregister();
    expect(front.dismiss).toHaveBeenCalledOnce();
    expect(parent.dismiss).not.toHaveBeenCalled();
    expect(app.history.go).not.toHaveBeenCalled();
    expect(app.current()).toBe("first");
  });

  it("adds a standalone sheet opened while a previous standalone sheet returns to the list", () => {
    const app = setup();
    app.register().unregister();
    const next = app.register();
    expect(app.history.pushState).toHaveBeenCalledTimes(1);
    app.flushMove();
    expect(app.history.pushState).toHaveBeenCalledTimes(2);
    expect(app.entries).toHaveLength(3);
    app.navigate(-1);
    expect(next.dismiss).toHaveBeenCalledOnce();
    expect(app.history.state).toBe(baseState);
  });

  it("keeps app controls available when the browser rejects history changes", () => {
    const app = setup();
    app.history.pushState.mockImplementationOnce(() => { throw new DOMException("Inactive", "SecurityError"); });
    app.open("first");
    expect(app.current()).toBe("first");
    expect(app.history.state).toBe(baseState);
    app.route.close();
    expect(app.current()).toBeUndefined();
    expect(app.history.go).not.toHaveBeenCalled();

    app.open("second");
    app.history.go.mockImplementationOnce(() => { throw new DOMException("Throttled", "SecurityError"); });
    app.route.close();
    app.open("third");
    expect(app.current()).toBe("third");
    expect(app.entries).toHaveLength(3);
    app.navigate(-1);
    expect(app.current()).toBeUndefined();
    expect(app.history.state).toBe(baseState);
  });

  it("never traverses a state that belongs to another same-document navigation", () => {
    const app = setup();
    app.open("first");
    const externalState = { foreign: true };
    app.history.pushState(externalState, "", previousUrl);
    app.route.close();
    expect(app.current()).toBeUndefined();
    expect(app.history.state).toBe(externalState);
    expect(app.history.go).not.toHaveBeenCalled();
  });

  it("returns to the list if Forward targets a conversation that is no longer available", () => {
    const app = setup();
    const reopen = vi.fn(() => false);
    app.route.open(vi.fn(), reopen);
    app.navigate(-1);
    app.navigate(1);
    expect(reopen).toHaveBeenCalledOnce();
    app.flushMove();
    expect(app.current()).toBeUndefined();
    expect(app.history.state).toBe(baseState);
  });

  it("allows a queued open even if a browser silently ignores go()", () => {
    vi.useFakeTimers();
    try {
      const app = setup();
      app.history.go.mockImplementationOnce(() => {});
      app.open("first");
      app.route.close();
      app.open("second");
      vi.runOnlyPendingTimers();
      expect(app.current()).toBe("second");
      expect(app.entries).toHaveLength(3);
      app.navigate(-1);
      expect(app.current()).toBeUndefined();
      expect(app.history.state).toBe(baseState);
    } finally {
      vi.useRealTimers();
    }
  });

  it("dismisses stacked child sheets immediately when popping directly back to depth 0", () => {
    const app = setup();
    app.open("first");
    const child = app.register();
    app.navigate(-2);
    expect(child.dismiss).toHaveBeenCalledWith(true);
    expect(app.current()).toBeUndefined();
  });
});
