// updateBridge.test.ts — 自動更新の状態を、見張り役のファイルと画面の間でつなぐ部品
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createUpdateBridge, type UpdateBridge } from "../server/updateBridge.js";

function setUp(options: { supervised?: boolean; clients?: number } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "tailii-update-bridge-"));
  const statusPath = join(dir, "web-update.json");
  const settingsPath = join(dir, "web-settings.json");
  let clock = 0;
  let clients = options.clients ?? 1;
  let restarts = 0;
  const bridge = createUpdateBridge({
    version: "0.3.0",
    ...(options.supervised === false ? {} : { statusPath, settingsPath }),
    clientCount: () => clients,
    requestRestart: () => { restarts += 1; },
    pollMs: 60 * 60 * 1000,
    idleMs: 60_000,
    now: () => clock,
  });
  bridges.push(bridge);
  function connect() {
    const lines: string[] = [];
    const controller = new AbortController();
    const relay = bridge.createConnectionRelay({ sendLine: (line) => { lines.push(line); }, signal: controller.signal });
    return { relay, controller, messages: () => lines.map((line) => JSON.parse(line) as Record<string, unknown>) };
  }
  return {
    bridge, connect, settingsPath,
    writeStatus: (status: Record<string, unknown>) => writeFileSync(statusPath, JSON.stringify({ v: 1, ...status })),
    setClients: (count: number) => { clients = count; },
    advance: (ms: number) => { clock += ms; bridge.refresh(); },
    restarts: () => restarts,
  };
}

const bridges: UpdateBridge[] = [];
afterEach(() => { for (const bridge of bridges.splice(0)) bridge.close(); });

describe("自動更新の中継", () => {
  it("つないだ画面へ、いまの版と状態をすぐ知らせる", () => {
    const h = setUp();
    h.writeStatus({ state: "available", latestVersion: "0.4.0", hostVersion: "0.28.0" });
    const browser = h.connect();
    browser.relay.hello();
    expect(browser.messages()).toEqual([{
      type: "web_update_status", v: 1, version: "0.3.0", supervised: true, autoUpdate: true,
      state: "available", latestVersion: "0.4.0", hostVersion: "0.28.0",
    }]);
  });

  it("見張り役がいない起動では、いまの版だけを知らせ、依頼には応じない", () => {
    const h = setUp({ supervised: false });
    const browser = h.connect();
    browser.relay.hello();
    expect(browser.messages()).toEqual([{
      type: "web_update_status", v: 1, version: "0.3.0", supervised: false, autoUpdate: false, state: "current",
    }]);
    expect(browser.relay.fromBrowser(JSON.stringify({ type: "web_update_request", v: 1, action: "apply" }))).toBe(true);
    expect(h.restarts()).toBe(0);
  });

  it("状態のファイルが無い・壊れているときは current として扱う", () => {
    const h = setUp();
    const browser = h.connect();
    browser.relay.hello();
    expect(browser.messages()[0]).toMatchObject({ state: "current", supervised: true, autoUpdate: true });
    h.writeStatus({ state: "なにか" });
    h.bridge.refresh();
    expect(browser.messages().at(-1)).toMatchObject({ state: "current" });
  });

  it("状態が変わったときだけ、つないでいる画面すべてへ知らせる。切れた画面へは送らない", () => {
    const h = setUp();
    const first = h.connect();
    const second = h.connect();
    h.bridge.refresh();
    h.bridge.refresh();
    expect(first.messages()).toHaveLength(1);

    second.controller.abort();
    h.writeStatus({ state: "ready", latestVersion: "0.4.0" });
    h.bridge.refresh();
    expect(first.messages().at(-1)).toMatchObject({ state: "ready", latestVersion: "0.4.0" });
    expect(second.messages()).toHaveLength(1);
  });

  it("ほかの種類の行はエンジンへ流す（受け取らない）", () => {
    const h = setUp();
    const browser = h.connect();
    expect(browser.relay.fromBrowser(JSON.stringify({ type: "session_list_request", v: 2, id: "1" }))).toBe(false);
    // 本文に同じ文字列を含むだけの行も受け取らない。
    expect(browser.relay.fromBrowser(JSON.stringify({ type: "chat_send", v: 2, text: '"web_update_request"' }))).toBe(false);
    expect(browser.relay.fromBrowser('{"type":"web_update_request"')).toBe(false);
  });

  it("画面から「更新」を頼まれたら、更新中と知らせてから入れ替えを頼む（1 回だけ）", () => {
    const h = setUp();
    h.writeStatus({ state: "available", latestVersion: "0.4.0" });
    const browser = h.connect();
    const other = h.connect();
    const request = JSON.stringify({ type: "web_update_request", v: 1, action: "apply" });

    expect(browser.relay.fromBrowser(request)).toBe(true);
    expect(h.restarts()).toBe(1);
    expect(browser.messages().at(-1)).toMatchObject({ state: "updating" });
    expect(other.messages().at(-1)).toMatchObject({ state: "updating" });

    expect(browser.relay.fromBrowser(request)).toBe(true);
    expect(h.restarts()).toBe(1);
  });

  it.each(["current", "needsHost", "updating"])("%s のときは、頼まれても入れ替えない", (state) => {
    const h = setUp();
    h.writeStatus({ state, latestVersion: "0.4.0" });
    const browser = h.connect();
    expect(browser.relay.fromBrowser(JSON.stringify({ type: "web_update_request", v: 1, action: "apply" }))).toBe(true);
    expect(h.restarts()).toBe(0);
  });

  it("失敗の後の「再試行」も入れ替えを頼む", () => {
    const h = setUp();
    h.writeStatus({ state: "failed", latestVersion: "0.4.0", error: "時間切れ" });
    const browser = h.connect();
    browser.relay.fromBrowser(JSON.stringify({ type: "web_update_request", v: 1, action: "apply" }));
    expect(h.restarts()).toBe(1);
  });

  it("自動更新の切り替えは設定のファイルに書き、すべての画面へ知らせる", () => {
    const h = setUp();
    const browser = h.connect();
    const other = h.connect();
    expect(browser.relay.fromBrowser(JSON.stringify({ type: "web_update_request", v: 1, action: "set_auto", autoUpdate: false }))).toBe(true);
    expect(JSON.parse(readFileSync(h.settingsPath, "utf8"))).toEqual({ v: 1, autoUpdate: false });
    expect(browser.messages().at(-1)).toMatchObject({ autoUpdate: false });
    expect(other.messages().at(-1)).toMatchObject({ autoUpdate: false });
  });

  it("自動更新をオフにすると、取得済みの知らせをすぐ「あります」に変える", () => {
    const h = setUp();
    h.writeStatus({ state: "ready", latestVersion: "0.4.0" });
    const browser = h.connect();
    browser.relay.hello();
    expect(browser.messages().at(-1)).toMatchObject({ state: "ready", autoUpdate: true });

    browser.relay.fromBrowser(JSON.stringify({ type: "web_update_request", v: 1, action: "set_auto", autoUpdate: false }));
    expect(browser.messages().at(-1)).toMatchObject({ state: "available", autoUpdate: false, latestVersion: "0.4.0" });

    browser.relay.fromBrowser(JSON.stringify({ type: "web_update_request", v: 1, action: "set_auto", autoUpdate: true }));
    expect(browser.messages().at(-1)).toMatchObject({ state: "ready", autoUpdate: true });
  });

  it("取得済みの版へは、誰もつないでいない状態が続いたときだけ入れ替える", () => {
    const h = setUp({ clients: 1 });
    h.writeStatus({ state: "ready", latestVersion: "0.4.0" });
    h.advance(120_000);
    expect(h.restarts()).toBe(0);

    h.setClients(0);
    h.advance(0);
    h.advance(59_000);
    expect(h.restarts()).toBe(0);

    // 途中で誰かがつなぐと、数え直す。
    h.setClients(1);
    h.advance(10_000);
    h.setClients(0);
    h.advance(0);
    h.advance(59_000);
    expect(h.restarts()).toBe(0);
    h.advance(1_000);
    expect(h.restarts()).toBe(1);
  });

  it("自動更新がオフ、または取得済みでないときは、誰もいなくても入れ替えない", () => {
    const off = setUp({ clients: 0 });
    off.writeStatus({ state: "ready", latestVersion: "0.4.0" });
    writeFileSync(off.settingsPath, JSON.stringify({ v: 1, autoUpdate: false }));
    off.advance(0);
    off.advance(600_000);
    expect(off.restarts()).toBe(0);

    const available = setUp({ clients: 0 });
    available.writeStatus({ state: "available", latestVersion: "0.4.0" });
    available.advance(0);
    available.advance(600_000);
    expect(available.restarts()).toBe(0);
  });
});
