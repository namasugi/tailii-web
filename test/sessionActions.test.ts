import { describe, expect, it } from "vitest";
import type { ControlMessage } from "../src/protocol/messages";
import type { SocketLike } from "../src/protocol/wsClient";
import { createAppStore } from "../src/stores/appStore";
import { createMinimizeStore } from "../src/stores/minimizeStore";

class FakeSocket implements SocketLike {
  readyState = 1;
  onopen: SocketLike["onopen"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  onmessage: SocketLike["onmessage"] = null;
  sent: ControlMessage[] = [];

  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  close(): void {
    this.readyState = 3;
  }
  reply(message: unknown): void {
    this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(message) }));
  }
}

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
  };
}

describe("session list actions and initial message queue", () => {
  it("supports kill, cache clear, rename, and delete in demo mode", async () => {
    const store = createAppStore({ storage: memoryStorage() });
    store.setDemo(true);
    const live = store.items().find(item => item.live && item.sessionName)!;
    expect(live).toBeDefined();

    // Rename
    await expect(store.renameSession(live, "新しい名前")).resolves.toBe(true);
    expect(store.items().find(item => item.key === live.key)?.title).toBe("新しい名前");

    // Kill live session
    await expect(store.killSession(live)).resolves.toBe(true);
    expect(store.items().find(item => item.key === live.key)?.live).toBe(false);

    // Clear cache
    store.openDetail(store.items().find(item => item.key === live.key)!);
    expect(store.chat.rows().length).toBeGreaterThan(0);
    store.clearSessionCache(live);
    expect(store.detail()?.key).toBe(live.key);
    expect(store.chat.rows().length).toBeGreaterThan(0);

    // Delete conversation
    const countBefore = store.items().length;
    await expect(store.deleteConversation(live)).resolves.toEqual({ ok: true });
    expect(store.items().length).toBe(countBefore - 1);
    expect(store.detail()).toBeUndefined();

    store.dispose();
  });

  it("sends session_kill, conversation_delete, and codex_thread_title_set over wire", async () => {
    const sockets: FakeSocket[] = [];
    const store = createAppStore({
      storage: memoryStorage(),
      createSocket: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
    });
    store.connect("ws://127.0.0.1:47832/ws");
    const wire = sockets[0]!;
    wire.onopen?.(new Event("open"));
    wire.reply({ type: "channel_hello", v: 2, maxVersion: 2 });

    const listReq = wire.sent.find(m => m.type === "claude_session_list_request") as { id: string };
    wire.reply({
      type: "claude_session_list_response",
      v: 2,
      id: listReq.id,
      liveSessionsResolved: true,
      claudeSessions: [
        { sessionId: "c1", cwd: "/work/a", title: "Claude Chat", agent: "claude", liveSessionName: "s-c1" },
        { sessionId: "x1", cwd: "/work/b", title: "Codex Chat", agent: "codex" },
      ],
    });
    await Promise.resolve();

    const claudeItem = store.items().find(i => i.sessionId === "c1")!;
    const codexItem = store.items().find(i => i.sessionId === "x1")!;
    expect(claudeItem.live).toBe(true);

    // Kill session
    const killPromise = store.killSession(claudeItem);
    const killReq = wire.sent.find(m => m.type === "session_kill") as { id: string; name: string };
    expect(killReq.name).toBe("s-c1");
    wire.reply({ type: "session_list_response", v: 2, id: killReq.id, sessions: [] });
    await expect(killPromise).resolves.toBe(true);

    // Rename codex thread
    const renamePromise = store.renameSession(codexItem, "Renamed Codex");
    const renameReq = wire.sent.find(m => m.type === "codex_thread_title_set") as { id: string; threadId: string; title: string };
    expect(renameReq).toMatchObject({ threadId: "x1", title: "Renamed Codex" });
    wire.reply({ type: "codex_thread_title_set_result", v: 2, id: renameReq.id, ok: true, error: null });
    await expect(renamePromise).resolves.toBe(true);
    expect(store.items().find(i => i.sessionId === "x1")?.title).toBe("Renamed Codex");

    // Delete claude conversation
    const deletePromise = store.deleteConversation(claudeItem);
    const delReq = wire.sent.find(m => m.type === "conversation_delete") as { id: string; sessionId: string; agent: string };
    expect(delReq).toMatchObject({ sessionId: "c1", agent: "claude" });
    wire.reply({ type: "conversation_delete_result", v: 2, id: delReq.id, ok: true, error: null });
    await expect(deletePromise).resolves.toEqual({ ok: true });
    expect(store.items().some(i => i.sessionId === "c1")).toBe(false);

    store.dispose();
  });

  it("flushes queued initial message automatically when a newly created demo session opens", async () => {
    const store = createAppStore({ storage: memoryStorage() });
    store.setDemo(true);
    const created = {
      key: "claude:new-1",
      sessionId: "new-1",
      sessionName: "demo-new-1",
      agent: "claude" as const,
      cwd: "/demo",
      title: "新しい会話",
      live: true,
      busy: false,
      running: 0,
      turn: false,
      unread: false,
      pinned: false,
      worktree: false,
      api: false,
      peerLive: false,
      peerBridged: false,
    };
    store.registerNewSession(created);
    store.chat.queueInitialMessage(created.key, "最初のプロンプト");
    store.openDetail(created);

    expect(store.chat.rows().some(r => r.kind === "text" && r.role === "user" && r.text === "最初のプロンプト")).toBe(true);
    store.dispose();
  });

  it("handles offline kill without mutating pending state and surfaces delete/rename errors", async () => {
    const sockets: FakeSocket[] = [];
    const store = createAppStore({
      storage: memoryStorage(),
      createSocket: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
    });
    store.connect("ws://127.0.0.1:47832/ws");
    const wire = sockets[0]!;
    wire.onopen?.(new Event("open"));
    wire.reply({ type: "channel_hello", v: 2, maxVersion: 2 });
    const listReq = wire.sent.find(m => m.type === "claude_session_list_request") as { id: string };
    wire.reply({
      type: "claude_session_list_response",
      v: 2,
      id: listReq.id,
      liveSessionsResolved: true,
      claudeSessions: [
        { sessionId: "c1", cwd: "/work/a", title: "Claude Live", agent: "claude", liveSessionName: "s-c1" },
      ],
    });
    await Promise.resolve();

    // Error response on delete (error omitted / string)
    const item = store.items().find(i => i.sessionId === "c1")!;
    const delPromise = store.deleteConversation(item);
    const delReq = wire.sent.find(m => m.type === "conversation_delete") as { id: string };
    wire.reply({ type: "conversation_delete_result", v: 2, id: delReq.id, ok: false, error: "削除権限がありません" });
    await expect(delPromise).resolves.toEqual({ ok: false, error: "削除権限がありません" });

    // Rename live claude session (error omitted on ok: true)
    const renPromise = store.renameSession(item, "Renamed Live");
    const renReq = wire.sent.find(m => m.type === "session_title_set") as { id: string; session: string; title: string };
    expect(renReq).toMatchObject({ session: "s-c1", title: "Renamed Live" });
    wire.reply({ type: "session_title_set_result", v: 2, id: renReq.id, ok: true });
    await expect(renPromise).resolves.toBe(true);

    // Offline kill must return false without mutating local list
    wire.onclose?.(new CloseEvent("close"));
    await expect(store.killSession(item)).resolves.toBe(false);
    expect(store.items().find(i => i.sessionId === "c1")?.live).toBe(true);

    store.dispose();
  });

  it("keeps minimizeStore tuck/untuck/emerge states consistent without tucking open groups", () => {
    const min = createMinimizeStore();
    min.addKind("web");
    expect(min.groups()).toHaveLength(1);
    expect(min.groups()[0]?.tucked).toBeUndefined();

    // Adding a tucked kind does not unexpectedly tuck an existing floating group
    min.addKind("media", "right");
    expect(min.groups()).toHaveLength(2);
    expect(min.groups()[0]?.tucked).toBeUndefined();
    expect(min.groups()[1]?.tucked).toBe("right");

    const mediaGroupId = min.groups()[1]!.id;
    min.untuckGroup(mediaGroupId);
    expect(min.groups().find(g => g.id === mediaGroupId)?.emergeFrom).toBe("right");
    min.clearEmerge(mediaGroupId);
    expect(min.groups().find(g => g.id === mediaGroupId)?.emergeFrom).toBeUndefined();
  });
});
