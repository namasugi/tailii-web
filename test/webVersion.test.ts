// webVersion.test.ts — 開いている画面と Web サーバーの版の食い違いで読み込み直す
import { describe, expect, it } from "vitest";
import { createVersionReloader, type ReloadEnvironment } from "../src/domain/webVersion";

function setUp(options: { clientVersion?: string | undefined; clientBuildId?: string | undefined; input?: boolean; hidden?: boolean; stored?: string } = {}) {
  const state = { input: options.input ?? false, hidden: options.hidden ?? false, reloads: 0 };
  const stored = new Map<string, string>(options.stored ? [["tailii.web.reloadedFor", options.stored]] : []);
  const visibility = new Set<() => void>();
  const timers = new Set<() => void>();
  const environment: ReloadEnvironment = {
    clientVersion: "clientVersion" in options ? options.clientVersion : "0.3.0",
    clientBuildId: options.clientBuildId,
    hasUnsavedInput: () => state.input,
    isHidden: () => state.hidden,
    reload: () => { state.reloads += 1; },
    storage: { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => { stored.set(key, value); } },
    onVisibilityChange: (listener) => { visibility.add(listener); return () => visibility.delete(listener); },
    setTimeout: (callback) => { timers.add(callback); return callback; },
    clearTimeout: (handle) => { timers.delete(handle as () => void); },
  };
  return {
    state, stored, reloader: createVersionReloader(environment),
    fireVisibility: () => { for (const listener of [...visibility]) listener(); },
    fireTimers: () => { for (const timer of [...timers]) { timers.delete(timer); timer(); } },
    watching: () => visibility.size + timers.size,
  };
}

describe("版の食い違いでの読み込み直し", () => {
  it("同じ版なら何もしない", () => {
    const h = setUp();
    h.reloader.observe("0.3.0");
    expect(h.state.reloads).toBe(0);
  });

  it("サーバーの版が違えば読み込み直し、どの版へ向けたかを残す", () => {
    const h = setUp();
    h.reloader.observe("0.4.0");
    expect(h.state.reloads).toBe(1);
    expect(h.stored.get("tailii.web.reloadedFor")).toBe("0.4.0");
  });

  it("同じ版へ向けた読み込み直しは繰り返さない（古い画面が配られ続けても回り続けない）", () => {
    const h = setUp({ stored: "0.4.0" });
    h.reloader.observe("0.4.0");
    expect(h.state.reloads).toBe(0);
    // さらに新しい版なら、もう一度読み込み直す。
    h.reloader.observe("0.5.0");
    expect(h.state.reloads).toBe(1);
  });

  it("画面の版が分からない（開発サーバー）ときは見ない", () => {
    const h = setUp({ clientVersion: undefined });
    h.reloader.observe("0.4.0");
    expect(h.state.reloads).toBe(0);
  });

  it("入力の途中の文があって画面が見えている間は待ち、文が無くなったら読み込み直す", () => {
    const h = setUp({ input: true });
    h.reloader.observe("0.4.0");
    expect(h.state.reloads).toBe(0);
    expect(h.reloader.pending()).toBe(true);

    h.fireTimers();
    expect(h.state.reloads).toBe(0);

    h.state.input = false;
    h.fireTimers();
    expect(h.state.reloads).toBe(1);
    expect(h.reloader.pending()).toBe(false);
    expect(h.watching()).toBe(0);
  });

  it("待っている間に画面が隠れたら、文が残っていても読み込み直す", () => {
    const h = setUp({ input: true });
    h.reloader.observe("0.4.0");
    h.state.hidden = true;
    h.fireVisibility();
    expect(h.state.reloads).toBe(1);
  });

  it("待っている間にサーバーが元の版へ戻ったら、やめる", () => {
    const h = setUp({ input: true });
    h.reloader.observe("0.4.0");
    h.reloader.observe("0.3.0");
    h.state.input = false;
    h.fireTimers();
    h.fireVisibility();
    expect(h.state.reloads).toBe(0);
    expect(h.watching()).toBe(0);
  });

  it("同じ version でも buildId が変わっていれば再ビルドとして読み込み直す", () => {
    const h = setUp({ clientVersion: "0.3.0", clientBuildId: "0.3.0-aaa111" });
    h.reloader.observe("0.3.0", "0.3.0-aaa111");
    expect(h.state.reloads).toBe(0);

    h.reloader.observe("0.3.0", "0.3.0-bbb222");
    expect(h.state.reloads).toBe(1);
    expect(h.stored.get("tailii.web.reloadedFor")).toBe("0.3.0-bbb222");

    // 同じ buildId への二重リロードは行わない
    h.reloader.observe("0.3.0", "0.3.0-bbb222");
    expect(h.state.reloads).toBe(1);
  });
});
