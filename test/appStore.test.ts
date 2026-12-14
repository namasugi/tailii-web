import { afterEach, describe, expect, it, vi } from "vitest";
import { filterTabStorageKey } from "../src/domain/filterTabs";
import { defaultSessionFilters } from "../src/domain/sessionFilters";
import type { ClaudeSessionInfo, ControlMessage, MessageOf } from "../src/protocol/messages";
import type { SocketLike } from "../src/protocol/wsClient";
import { createAppStore } from "../src/stores/appStore";

const demoKey = "tailii.web.demo.v1";

describe("デモモードの初期値", () => {
  it.each([
    { saved: undefined, enabled: false },
    { saved: "false", enabled: false },
    { saved: "true", enabled: true },
    { saved: '"true"', enabled: false },
    { saved: "null", enabled: false },
    { saved: "{", enabled: false },
  ])("保存値 $saved の初期状態は $enabled", ({ saved, enabled }) => {
    const store = createAppStore({
      storage: {
        getItem: (key) => key === demoKey ? saved ?? null : null,
        setItem: () => {},
      },
    });
    try {
      expect(store.demo()).toBe(enabled);
    } finally {
      store.dispose();
    }
  });
});

describe("絞り込み札の選択と編集", () => {
  it("条件を保存し、すべてを経由して再適用・上書き・削除する", () => {
    const values = new Map<string, string>();
    const store = createAppStore({ storage: {
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => { values.set(key, value); },
    } });
    try {
      expect(store.activeFilterTabId()).toBeUndefined();
      expect(store.saveFilterTab()).toBeUndefined();
      store.setFilters({ ...store.filters(), cwdScope: "/作業/地図", codex: "exclude", query: " 地図 " });
      const tab = store.saveFilterTab("地図");
      expect(tab).toBeDefined();
      const id = tab!.id;
      expect(store.activeFilterTabId()).toBe(id);
      expect(store.filters().query).toBe("地図");
      const count = store.filterTabs().length;
      expect(store.saveFilterTab()?.id).toBe(id);
      expect(store.filterTabs()).toHaveLength(count);
      expect(store.modifiedFilterTabId()).toBeUndefined();
      store.applyFilterTab(null);
      expect(store.activeFilterTabId()).toBeUndefined();
      expect(store.filters()).toMatchObject({ cwdScope: null, codex: "off", query: "" });
      store.applyFilterTab(id);
      expect(store.filters()).toMatchObject({ cwdScope: "/作業/地図", codex: "exclude", query: "地図" });
      store.setQuery("道案内");
      expect(store.activeFilterTabId()).toBeUndefined();
      expect(store.modifiedFilterTabId()).toBe(id);
      expect(store.renameFilterTab(id, "地図の確認")).toBe(true);
      expect(store.filterTabs().find(tab => tab.id === id)?.filters.query).toBe("地図");
      expect(store.filters().query).toBe("道案内");
      expect(store.updateFilterTab(id)?.label).toBe("地図の確認");
      expect(store.activeFilterTabId()).toBe(id);
      expect(store.modifiedFilterTabId()).toBeUndefined();
      expect(store.removeFilterTab(id)).toBe(true);
      expect(store.filterTabs().some(tab => tab.id === id)).toBe(false);
      expect(store.activeFilterTabId()).toBeUndefined();
      expect(store.filters().query).toBe("道案内");
    } finally {
      store.dispose();
    }
  });

  it("同じ条件の札が複数あるとき、明示的に選んだ札を選択状態にする", () => {
    const filters = { ...defaultSessionFilters, live: "only" };
    const storage = JSON.stringify({ initialized: true, tabs: [
      { id: "preset-live", label: "稼働", filters },
      { id: "other-live", label: "別の稼働", filters },
    ] });
    const store = createAppStore({ storage: {
      getItem: key => key === filterTabStorageKey ? storage : null, setItem: () => {},
    } });
    try {
      store.applyFilterTab("other-live");
      expect(store.saveFilterTab()?.id).toBe("other-live");
      expect(store.activeFilterTabId()).toBe("other-live");
      store.applyFilterTab("preset-live");
      expect(store.activeFilterTabId()).toBe("preset-live");
      store.setQuery(" 地図 ");
      expect(store.modifiedFilterTabId()).toBe("preset-live");
      store.setQuery(" ");
      expect(store.activeFilterTabId()).toBe("preset-live");
    } finally {
      store.dispose();
    }
  });
});

class RecoverySocket implements SocketLike {
  readyState = 0;
  onopen: SocketLike["onopen"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  onmessage: SocketLike["onmessage"] = null;
  sent: ControlMessage[] = [];

  open(): void {
    this.readyState = 1;
    this.onopen?.(new Event("open"));
  }

  fail(): void { this.onclose?.({} as CloseEvent); }
  close(): void { this.readyState = 3; }
  send(data: string): void { this.sent.push(JSON.parse(data) as ControlMessage); }
  deliver(message: ControlMessage): void {
    this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(message) }));
  }

  last<T extends ControlMessage["type"]>(type: T): MessageOf<T> {
    const request = [...this.sent].reverse().find(event => event.type === type);
    expect(request, type).toBeDefined();
    return request as MessageOf<T>;
  }
}

const hello = { type: "channel_hello", v: 2, maxVersion: 2 } as const;
const conversation: ClaudeSessionInfo = { sessionId: "id", cwd: "/work", title: "会話", liveSessionName: "pane" };
const announceSnapshot = { type: "session_agent_counts", v: 2, items: [], replace: true } as const;

function setupRecovery() {
  vi.useFakeTimers();
  const sockets: RecoverySocket[] = [];
  const store = createAppStore({ storage: { getItem: () => null, setItem: () => {} }, createSocket: () => {
    const socket = new RecoverySocket();
    sockets.push(socket);
    return socket;
  } });
  store.start();
  const first = sockets[0]!;
  first.open();
  first.deliver(hello);
  return { store, sockets, first };
}

function replyToList(socket: RecoverySocket, rows: ClaudeSessionInfo[] = [conversation], resolved = true): void {
  const request = socket.last("claude_session_list_request");
  socket.deliver({ type: "claude_session_list_response", v: 2, id: request.id,
    claudeSessions: rows, liveSessionsResolved: resolved });
}

describe("再接続中の作業状態", () => {
  afterEach(() => vi.useRealTimers());

  it("一覧・詳細・本文検索・九尾で作業中を保ち、再接続後は小さい seq の最新表示を受け入れる", async () => {
    const { store, sockets, first } = setupRecovery();
    try {
      replyToList(first);
      await vi.advanceTimersByTimeAsync(0);
      first.deliver({ ...announceSnapshot, items: [{ session: "pane", running: 2 }] });
      first.deliver({ type: "pane_preview", v: 2, session: "pane", seq: 120, active: true, text: "前の状態" });
      store.openDetail(store.items()[0]!);
      store.setQuery("発言");
      store.searchBody();
      const search = first.last("session_search_request");
      first.deliver({ type: "session_search_response", v: 2, id: search.id, results: [{ ...conversation, snippet: "発言" }] });
      const expectWorking = (recovery?: "reconnecting" | "stale" | "syncing") => {
        for (const row of [store.items()[0], store.detail(), store.bodySearch().items[0], store.tailSlots()[0]?.item]) {
          expect(row?.busy).toBe(true);
          expect(row?.recovery).toBe(recovery);
        }
        expect(store.tailSlots()[0]?.state).toBe("run");
      };
      expectWorking();
      first.fail();
      expectWorking("reconnecting");
      expect(store.items()[0]).toMatchObject({ running: 2, snippet: "前の状態" });
      await vi.advanceTimersByTimeAsync(10_000);
      expectWorking("stale");
      const second = sockets[1]!;
      second.open();
      second.deliver(hello);
      expectWorking("syncing");
      replyToList(second);
      await vi.advanceTimersByTimeAsync(0);
      expectWorking("syncing");

      second.deliver({ type: "pane_preview", v: 2, session: "pane", seq: 1, active: true, text: "今の状態" });
      expectWorking();
      expect(store.items()[0]?.snippet).toBe("今の状態");
      second.deliver({ ...announceSnapshot, items: [] });
      expect(store.recovery()).toBeUndefined();
      second.deliver({ type: "session_processing_state", v: 2, session: "pane", active: false });
      expect(store.items()[0]?.busy).toBe(false);
      expect(store.detail()?.busy).toBe(false);
      expect(store.bodySearch().items[0]?.busy).toBe(false);
      expect(store.tailSlots()[0]?.state).toBe("idle");
    } finally { store.dispose(); }
  });

  it("未完の一覧は自動再取得し、再接続中に終わった作業と過去の承認を消す", async () => {
    const { store, sockets, first } = setupRecovery();
    try {
      const approvalRow = { ...conversation, sessionId: "approval-id", liveSessionName: "approval-pane" };
      const rows = [{ ...conversation, updatedAt: 10_000 }, approvalRow];
      const processing = { type: "session_processing_state", v: 2, session: "pane", active: true } as const;
      const approval = { type: "remote_pending", v: 2, id: "old", kind: "approval", session: "approval-pane", summary: "旧承認" } as const;
      const row = (id = conversation.sessionId) => store.items().find(item => item.sessionId === id);
      replyToList(first, rows);
      await vi.advanceTimersByTimeAsync(0);
      first.deliver(processing);
      first.deliver({ ...processing, session: approval.session });
      first.deliver(approval);
      await vi.advanceTimersByTimeAsync(500);
      rows[0] = { ...conversation, updatedAt: 11_000 };
      replyToList(first, rows);
      await vi.advanceTimersByTimeAsync(0);
      expect(row(approvalRow.sessionId)).toMatchObject({ busy: true, turn: true });
      first.fail();
      expect(store.pending()).toEqual([]);
      expect(row()).toMatchObject({ busy: true, unread: false });
      expect(row(approvalRow.sessionId)).toMatchObject({ busy: false, turn: false });

      await vi.advanceTimersByTimeAsync(1_000);
      const second = sockets[1]!;
      second.open();
      second.deliver({ ...processing, active: false });
      expect(row()).toMatchObject({ busy: true, recovery: "reconnecting" });
      second.fail();
      await vi.advanceTimersByTimeAsync(2_000);
      const third = sockets[2]!;
      third.open();
      third.deliver({ ...approval, id: "current", summary: "今の承認" });
      expect(store.pending()).toEqual([]);
      third.deliver(hello);
      expect(store.pending()[0]?.id).toBe("current");
      expect(row(approvalRow.sessionId)).toMatchObject({ turn: true, pendingKind: "approval" });
      expect(row()).toMatchObject({ busy: true, recovery: "syncing" });

      replyToList(third, rows, false);
      await vi.advanceTimersByTimeAsync(0);
      const list = third.last("session_list_request");
      third.deliver({ type: "session_list_response", v: 2, id: list.id, sessions: [], nextCursor: "rest" });
      await vi.advanceTimersByTimeAsync(0);
      const page = third.last("session_list_request");
      expect(page.cursor).toBe("rest");
      third.deliver({ type: "error", v: 2, id: page.id, code: "list_failed", message: "未取得" });
      await vi.advanceTimersByTimeAsync(0);
      expect(row()).toMatchObject({ busy: true, recovery: "syncing" });
      expect(store.operationError()).toBeUndefined();
      await vi.advanceTimersByTimeAsync(3_000);
      replyToList(third, rows);
      await vi.advanceTimersByTimeAsync(0);
      expect(row()).toMatchObject({ busy: false, live: true, unread: true });
      expect(row()?.recovery).toBeUndefined();
      expect(store.recovery()).toBeUndefined();
      expect(row(approvalRow.sessionId)?.turn).toBe(true);
    } finally { store.dispose(); }
  });

  it("古い一覧の応答とスナップショットが届かない場合の猶予を処理する", async () => {
    const { store, sockets, first } = setupRecovery();
    try {
      replyToList(first);
      await vi.advanceTimersByTimeAsync(0);
      first.deliver({ ...announceSnapshot, items: [] });
      const processing = { type: "session_processing_state", v: 2, session: "pane", active: true } as const;
      first.deliver(processing);
      store.openDetail(store.items()[0]!);
      first.fail();

      await vi.advanceTimersByTimeAsync(1_000);
      const second = sockets[1]!;
      second.open();
      second.deliver(hello);
      const outdated = second.last("claude_session_list_request");
      store.closeDetail();
      replyToList(second, [{ ...conversation, title: "新しい会話名" }]);
      await vi.advanceTimersByTimeAsync(0);
      expect(store.items()[0]).toMatchObject({ busy: true, title: "新しい会話名", recovery: "syncing" });
      second.deliver({ type: "claude_session_list_response", v: 2, id: outdated.id,
        claudeSessions: [{ ...conversation, title: "古い会話名" }], liveSessionsResolved: true });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(store.items()[0]).toMatchObject({ busy: false, title: "新しい会話名" });
      expect(store.items()[0]?.recovery).toBeUndefined();
      second.deliver(processing);
      expect(store.items()[0]?.busy).toBe(true);
    } finally { store.dispose(); }
  });

  it.each(["disconnect", "demo", "endpoint"] as const)("復旧表示を %s へ持ち越さない", async (action) => {
    const { store, first } = setupRecovery();
    try {
      replyToList(first);
      await vi.advanceTimersByTimeAsync(0);
      first.deliver({ type: "session_processing_state", v: 2, session: "pane", active: true });
      first.fail();
      expect(store.recovery()).toBe("reconnecting");
      if (action === "disconnect") store.disconnect();
      else if (action === "demo") store.setDemo(true);
      else store.connect("ws://other.example/ws");
      await vi.advanceTimersByTimeAsync(10_000);
      expect(store.recovery()).toBeUndefined();
      expect(store.items().every(item => item.recovery === undefined && item.key !== "claude:id")).toBe(true);
    } finally { store.dispose(); }
  });
});
