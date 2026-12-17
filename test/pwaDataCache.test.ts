import { describe, expect, it, vi } from "vitest";
import type { ChatRow } from "../src/domain/chatTimeline";
import type { SessionListItem } from "../src/domain/sessionFilters";
import type { ControlMessage, MessageOf } from "../src/protocol/messages";
import type { WsClient } from "../src/protocol/wsClient";
import { createChatStore } from "../src/stores/chatStore";
import { createFileBrowserStore } from "../src/stores/fileBrowserStore";
import {
  chatLogPersistSignature,
  createMemoryPwaDataCache,
  PWA_CHAT_LOG_MAX_CONVERSATIONS,
  PWA_CHAT_LOG_MAX_ROWS,
  PWA_CHAT_LOG_TTL_MS,
  PWA_FILE_CACHE_MAX_BYTES,
  PWA_FILE_CACHE_MAX_ENTRIES,
  PWA_FILE_CACHE_TTL_MS,
  sanitizeChatRowsForCache,
} from "../src/stores/pwaDataCache";

function makeTextRow(id: string, text: string, eof = true, role: "user" | "assistant" = "assistant"): ChatRow {
  return { kind: "text", id, role, text, eof };
}

function makeLiveItem(overrides: Partial<SessionListItem> = {}): SessionListItem {
  return {
    key: "claude:sess-1",
    agent: "claude",
    sessionId: "sess-1",
    sessionName: "live-1",
    title: "Test Session",
    cwd: "/project",
    live: true,
    peerLive: false,
    peerBridged: false,
    busy: false,
    turn: false,
    worktree: false,
    api: false,
    unread: false,
    pinned: false,
    running: 0,
    updatedAt: 10_000,
    ...overrides,
  };
}

/** 稼働中の会話 live-1 を返すホストの代わり（履歴 2 行・再接続は成功）。 */
function makeMockSocket(): { client: WsClient; sent: ControlMessage[] } {
  const sent: ControlMessage[] = [];
  let seq = 0;
  const client = {
    makeId: () => `req-${++seq}`,
    send: vi.fn((msg: ControlMessage) => { sent.push(msg); }),
    request: vi.fn(async (msg: ControlMessage) => {
      sent.push(msg);
      if (msg.type === "session_alive_query") {
        return { type: "session_alive_query_result", v: 2, id: msg.id, name: msg.name, alive: true } satisfies MessageOf<"session_alive_query_result">;
      }
      if (msg.type === "history_page_request") {
        return {
          type: "history_page_response",
          v: 2,
          id: msg.id,
          lines: [
            JSON.stringify({ type: "chat_output", v: 2, streamId: "s-1", role: "user", text: "最初の質問", eof: true }),
            JSON.stringify({ type: "chat_output", v: 2, streamId: "s-2", role: "assistant", text: "最初の回答", eof: true }),
          ],
          hasMore: true,
          hostNowMs: 20_000,
        } satisfies MessageOf<"history_page_response">;
      }
      if (msg.type === "session_reattach") {
        return {
          type: "session_list_response",
          v: 2,
          id: msg.id,
          sessions: [{
            name: "live-1",
            cwd: "/project",
            alive: true,
            agent: "claude",
            providerSessionId: "sess-1",
          }],
        } satisfies MessageOf<"session_list_response">;
      }
      throw new Error(`unexpected ${msg.type}`);
    }),
  } as unknown as WsClient;
  return { client, sent };
}

describe("pwaDataCache", () => {
  it("確定済みの行だけを末尾から上限件数まで抽出する", () => {
    const rows: ChatRow[] = [
      makeTextRow("partial", "streaming...", false),
      makeTextRow("empty", "", true),
      ...Array.from({ length: PWA_CHAT_LOG_MAX_ROWS + 25 }, (_, i) => makeTextRow(`m-${i}`, `msg ${i}`)),
    ];
    const sanitized = sanitizeChatRowsForCache(rows);
    expect(sanitized).toHaveLength(PWA_CHAT_LOG_MAX_ROWS);
    expect(sanitized[0]?.id).toBe("m-25");
    expect(sanitized.at(-1)?.id).toBe(`m-${PWA_CHAT_LOG_MAX_ROWS + 24}`);

    // 未確定テキストの追記だけでは保存用指紋は変わらない
    const base = [makeTextRow("a", "確定済み", true)];
    const sig1 = chatLogPersistSignature(base, 1000, false);
    const sig2 = chatLogPersistSignature([...base, makeTextRow("b", "入力中...", false)], 1000, false);
    const sig3 = chatLogPersistSignature([...base, makeTextRow("b", "確定", true)], 1000, false);
    expect(sig2).toBe(sig1);
    expect(sig3).not.toBe(sig1);
  });

  it("会話ログの保存・復元・TTL期限切れ・上限退避・endpoint分離を扱う", async () => {
    let now = 1_000_000;
    const cache = createMemoryPwaDataCache(() => now);
    const epA = "wss://host-a.example/ws";
    const epB = "wss://host-b.example/ws";

    await cache.saveChatLog(epA, "claude:s1", {
      rows: [makeTextRow("u1", "hi", true, "user"), makeTextRow("a1", "hello")],
      checkpoint: 50_000,
      hasMoreHost: true,
    });
    expect(await cache.loadChatLog(epB, "claude:s1")).toBeUndefined();
    const loaded = await cache.loadChatLog(epA, "claude:s1");
    expect(loaded).toMatchObject({ checkpoint: 50_000, hasMoreHost: true });
    expect(loaded?.rows).toHaveLength(2);

    // TTL 超過で自動的に無効化
    now += PWA_CHAT_LOG_TTL_MS + 1;
    expect(await cache.loadChatLog(epA, "claude:s1")).toBeUndefined();

    // 上限件数を超えると古い保存分から退避
    for (let i = 0; i < PWA_CHAT_LOG_MAX_CONVERSATIONS + 5; i++) {
      now += 10;
      await cache.saveChatLog(epA, `claude:k-${i}`, {
        rows: [makeTextRow(`r-${i}`, `body-${i}`)],
        checkpoint: i,
        hasMoreHost: false,
      });
    }
    expect(await cache.loadChatLog(epA, "claude:k-0")).toBeUndefined();
    expect(await cache.loadChatLog(epA, `claude:k-${PWA_CHAT_LOG_MAX_CONVERSATIONS + 4}`)).toBeDefined();
  });

  it("ファイルキャッシュは mtimeMs と size の一致時のみヒットし、上限超過サイズを保存しない", async () => {
    let now = 1_000_000;
    const cache = createMemoryPwaDataCache(() => now);
    const ep = "wss://host-a.example/ws";

    await cache.saveFile(ep, {
      path: "/project/README.md",
      kind: "text",
      size: 120,
      mtimeMs: 5000,
      content: "# Hello",
    });
    expect(await cache.loadFile(ep, "/project/README.md", 5000, 120)).toMatchObject({ content: "# Hello" });
    expect(await cache.loadFile(ep, "/project/README.md", 5001, 120)).toBeUndefined();
    expect(await cache.loadFile(ep, "/project/README.md", 5000, 121)).toBeUndefined();

    // 1MB 超は保存しない
    await cache.saveFile(ep, {
      path: "/project/huge.txt",
      kind: "text",
      size: PWA_FILE_CACHE_MAX_BYTES + 1,
      mtimeMs: 5000,
      content: "x",
    });
    expect(await cache.loadFile(ep, "/project/huge.txt", 5000, PWA_FILE_CACHE_MAX_BYTES + 1)).toBeUndefined();

    // TTL 超過
    now += PWA_FILE_CACHE_TTL_MS + 1;
    expect(await cache.loadFile(ep, "/project/README.md", 5000, 120)).toBeUndefined();

    // 最大件数を超えると古いエントリから退避
    for (let i = 0; i < PWA_FILE_CACHE_MAX_ENTRIES + 3; i++) {
      now += 10;
      await cache.saveFile(ep, {
        path: `/project/f-${i}.ts`,
        kind: "text",
        size: 10,
        mtimeMs: 1000,
        content: `const x = ${i};`,
      });
    }
    expect(await cache.loadFile(ep, "/project/f-0.ts", 1000, 10)).toBeUndefined();
    expect(await cache.loadFile(ep, `/project/f-${PWA_FILE_CACHE_MAX_ENTRIES + 2}.ts`, 1000, 10)).toBeDefined();
  });

  it("会話ログの合計が上限を超えると、endpoint をまたいで savedAt の古い順に消す", async () => {
    let now = 1_000_000;
    // 1 件はおよそ 1,100 バイト。3 件で上限を超える。
    const cache = createMemoryPwaDataCache(() => now, { chatLogMaxTotalBytes: 3_000 });
    const epA = "wss://host-a.example/ws";
    const epB = "wss://host-b.example/ws";
    const save = (ep: string, key: string) => cache.saveChatLog(ep, key, {
      rows: [makeTextRow(`r-${key}`, "x".repeat(1_000))],
      hasMoreHost: false,
    });

    await save(epA, "claude:a1");
    now += 10;
    await save(epB, "claude:b1");
    expect(await cache.loadChatLog(epA, "claude:a1")).toBeDefined();
    now += 10;
    await save(epB, "claude:b2");
    // endpoint ごとには 1〜2 件でも、合計で上限を超えるので一番古い epA の 1 件が消える
    expect(await cache.loadChatLog(epA, "claude:a1")).toBeUndefined();
    expect(await cache.loadChatLog(epB, "claude:b1")).toBeDefined();
    expect(await cache.loadChatLog(epB, "claude:b2")).toBeDefined();

    // 古い記録を上書き保存すると新しい扱いになり、次に追い出されるのはもう一方
    now += 10;
    await save(epB, "claude:b1");
    now += 10;
    await save(epA, "claude:a2");
    expect(await cache.loadChatLog(epB, "claude:b2")).toBeUndefined();
    expect(await cache.loadChatLog(epB, "claude:b1")).toBeDefined();
    expect(await cache.loadChatLog(epA, "claude:a2")).toBeDefined();
  });

  it("いま保存した 1 件は時刻が古くても残し、1 件で上限を超えるものは保存しない", async () => {
    let now = 1_000_000;
    const cache = createMemoryPwaDataCache(() => now, { chatLogMaxTotalBytes: 3_000 });
    const ep = "wss://host-a.example/ws";
    const save = (key: string, length: number) => cache.saveChatLog(ep, key, {
      rows: [makeTextRow(`r-${key}`, "x".repeat(length))],
      hasMoreHost: false,
    });

    await save("claude:k1", 1_000);
    now += 10;
    await save("claude:k2", 1_000);
    // 時計が戻って、いま保存した 1 件が一番古い時刻になっても、それは消さずにほかを消す
    now -= 1_000;
    await save("claude:k3", 1_000);
    expect(await cache.loadChatLog(ep, "claude:k3")).toBeDefined();
    expect(await cache.loadChatLog(ep, "claude:k1")).toBeUndefined();
    expect(await cache.loadChatLog(ep, "claude:k2")).toBeDefined();

    // 1 件で上限を超える保存は捨て、ほかを追い出さない。同じキーの前回の記録も消す
    now += 2_000;
    await save("claude:k2", 5_000);
    expect(await cache.loadChatLog(ep, "claude:k2")).toBeUndefined();
    expect(await cache.loadChatLog(ep, "claude:k3")).toBeDefined();
  });

  it("日本語の本文は 1 文字 1 バイトより大きく数える", async () => {
    let now = 1_000_000;
    const cache = createMemoryPwaDataCache(() => now, { chatLogMaxTotalBytes: 3_000 });
    const ep = "wss://host-a.example/ws";
    // 1,000 文字の日本語 2 件。1 文字 1 バイトなら 2 件とも収まるが、2 バイトで数えると収まらない
    await cache.saveChatLog(ep, "claude:j1", { rows: [makeTextRow("j1", "あ".repeat(1_000))], hasMoreHost: false });
    now += 10;
    await cache.saveChatLog(ep, "claude:j2", { rows: [makeTextRow("j2", "い".repeat(1_000))], hasMoreHost: false });
    expect(await cache.loadChatLog(ep, "claude:j1")).toBeUndefined();
    expect(await cache.loadChatLog(ep, "claude:j2")).toBeDefined();
  });

  it("会話ログとファイルの上限は独立していて、ファイルを多く保存しても会話ログは追い出されない", async () => {
    let now = 1_000_000;
    const cache = createMemoryPwaDataCache(() => now, { chatLogMaxTotalBytes: 3_000, fileMaxTotalBytes: 3_000 });
    const ep = "wss://host-a.example/ws";
    await cache.saveChatLog(ep, "claude:s1", { rows: [makeTextRow("r1", "x".repeat(1_000))], hasMoreHost: false });
    for (let i = 0; i < 5; i++) {
      now += 10;
      await cache.saveFile(ep, { path: `/project/f-${i}.txt`, kind: "text", size: 1_000, mtimeMs: 1000, content: "y".repeat(1_000) });
    }
    expect(await cache.loadChatLog(ep, "claude:s1")).toBeDefined();
    // ファイルは自分の上限の中で古い順に消える
    expect(await cache.loadFile(ep, "/project/f-0.txt", 1000, 1_000)).toBeUndefined();
    expect(await cache.loadFile(ep, "/project/f-2.txt", 1000, 1_000)).toBeUndefined();
    expect(await cache.loadFile(ep, "/project/f-3.txt", 1000, 1_000)).toBeDefined();
    expect(await cache.loadFile(ep, "/project/f-4.txt", 1000, 1_000)).toBeDefined();

    // 1 件でファイルの上限を超えるものは保存しない（ほかのファイルも残る）
    now += 10;
    await cache.saveFile(ep, { path: "/project/big.txt", kind: "text", size: 4_000, mtimeMs: 1000, content: "z".repeat(4_000) });
    expect(await cache.loadFile(ep, "/project/big.txt", 1000, 4_000)).toBeUndefined();
    expect(await cache.loadFile(ep, "/project/f-4.txt", 1000, 1_000)).toBeDefined();
  });

  it("touchChatLog は時刻だけ進めて追い出しと期限の順を後ろへ回し、記録が無ければ何も作らない", async () => {
    let now = 1_000_000;
    const cache = createMemoryPwaDataCache(() => now, { chatLogMaxTotalBytes: 3_000 });
    const ep = "wss://host-a.example/ws";
    const save = (key: string) => cache.saveChatLog(ep, key, {
      rows: [makeTextRow(`r-${key}`, "x".repeat(1_000))],
      hasMoreHost: false,
    });
    await save("claude:k1");
    now += 10;
    await save("claude:k2");
    // 一番古い k1 を開いた扱いにすると、次に追い出されるのは k2
    now += 10;
    await cache.touchChatLog(ep, "claude:k1");
    now += 10;
    await save("claude:k3");
    expect(await cache.loadChatLog(ep, "claude:k2")).toBeUndefined();
    const k1 = await cache.loadChatLog(ep, "claude:k1");
    expect(k1?.rows[0]?.id).toBe("r-claude:k1");
    expect(k1?.savedAt).toBe(1_000_020);

    // 期限は最後に開いてから数える
    now = 1_000_020 + PWA_CHAT_LOG_TTL_MS - 1;
    await cache.touchChatLog(ep, "claude:k1");
    now += PWA_CHAT_LOG_TTL_MS - 1;
    expect(await cache.loadChatLog(ep, "claude:k1")).toBeDefined();

    // 記録が無い・消した後は何も作らない
    await cache.touchChatLog(ep, "claude:none");
    expect(await cache.loadChatLog(ep, "claude:none")).toBeUndefined();
    await cache.deleteChatLog(ep, "claude:k1");
    await cache.touchChatLog(ep, "claude:k1");
    expect(await cache.loadChatLog(ep, "claude:k1")).toBeUndefined();
  });

  it("期限切れの掃除は、読まれていない記録も全 endpoint から消す", async () => {
    let now = 1_000_000;
    const cache = createMemoryPwaDataCache(() => now);
    const epA = "wss://host-a.example/ws";
    const epB = "wss://host-b.example/ws";
    await cache.saveChatLog(epA, "claude:old", { rows: [makeTextRow("o", "old")], hasMoreHost: false });
    await cache.saveFile(epB, { path: "/project/old.txt", kind: "text", size: 3, mtimeMs: 1000, content: "old" });
    const start = now;
    now += PWA_CHAT_LOG_TTL_MS - 1_000;
    await cache.saveChatLog(epB, "claude:new", { rows: [makeTextRow("n", "new")], hasMoreHost: false });

    now = start + PWA_CHAT_LOG_TTL_MS + 1;
    await cache.purgeExpired();
    // 時計を戻して読む（読むときの期限判定ではなく、掃除で消えたかを確かめる）
    now = start;
    expect(await cache.loadChatLog(epA, "claude:old")).toBeUndefined();
    expect(await cache.loadFile(epB, "/project/old.txt", 1000, 3)).toBeUndefined();
    expect(await cache.loadChatLog(epB, "claude:new")).toBeDefined();
  });

  it("chatStore は永続キャッシュから即時復元し、再起動後は history_page_request を省略して差分 reattach する", async () => {
    const dataCache = createMemoryPwaDataCache();
    const endpoint = "wss://host-a.example/ws";
    const item = makeLiveItem();

    // 1回目: キャッシュが空なので history_page_request を取り、leave 時に永続保存する
    const firstSocket = makeMockSocket();
    const store1 = createChatStore(() => firstSocket.client, () => 2, () => false, () => {}, () => {}, {
      endpoint: () => endpoint,
      dataCache,
    });
    store1.open(item);
    await vi.waitFor(() => expect(store1.link()).toBe("ready"));
    expect(store1.rows()).toHaveLength(2);
    expect(firstSocket.sent.some(m => m.type === "history_page_request")).toBe(true);
    store1.leave();

    // 2回目: 新しい chatStore インスタンス（PWA 再起動相当）で同じ会話を開く
    const secondSocket = makeMockSocket();
    const store2 = createChatStore(() => secondSocket.client, () => 2, () => false, () => {}, () => {}, {
      endpoint: () => endpoint,
      dataCache,
    });
    store2.open(item);
    await vi.waitFor(() => expect(store2.link()).toBe("ready"));
    expect(store2.rows().map(r => r.kind === "text" ? r.text : "")).toEqual(["最初の質問", "最初の回答"]);
    expect(store2.hasMore()).toBe(true);
    expect(secondSocket.sent.some(m => m.type === "history_page_request")).toBe(false);
    const reattach = secondSocket.sent.find(m => m.type === "session_reattach");
    expect(reattach?.type === "session_reattach" ? reattach.newerThanMs : undefined).toBe(15_000);

    // clearCache で永続キャッシュも消える
    store2.clearCache(item.key);
    expect(await dataCache.loadChatLog(endpoint, item.key)).toBeUndefined();
  });

  it("chatStore.open は永続キャッシュから復元したときもメモリから戻したときも記録の時刻を進める", async () => {
    const dataCache = createMemoryPwaDataCache();
    const endpoint = "wss://host-a.example/ws";
    const item = makeLiveItem();
    const other = makeLiveItem({ key: "claude:sess-2", sessionId: "sess-2", sessionName: "live-2", title: "Other" });

    const first = makeMockSocket();
    const store1 = createChatStore(() => first.client, () => 2, () => false, () => {}, () => {}, { endpoint: () => endpoint, dataCache });
    store1.open(item);
    await vi.waitFor(() => expect(store1.link()).toBe("ready"));
    store1.leave();
    expect(await dataCache.loadChatLog(endpoint, item.key)).toBeDefined();

    // 永続キャッシュからの復元: 読めた後に touch する
    const touch = vi.spyOn(dataCache, "touchChatLog");
    const second = makeMockSocket();
    const store2 = createChatStore(() => second.client, () => 2, () => false, () => {}, () => {}, { endpoint: () => endpoint, dataCache });
    store2.open(item);
    await vi.waitFor(() => expect(touch).toHaveBeenCalledWith(endpoint, item.key));
    await vi.waitFor(() => expect(store2.link()).toBe("ready"));

    // メモリ（cachedConversations）から戻したとき
    touch.mockClear();
    store2.open(other);
    store2.open(item);
    expect(touch).toHaveBeenCalledWith(endpoint, item.key);

    // 記録の無い会話を開いても touch しない（復元できなかったため）
    touch.mockClear();
    const third = makeMockSocket();
    const store3 = createChatStore(() => third.client, () => 2, () => false, () => {}, () => {}, { endpoint: () => endpoint, dataCache });
    store3.open(other);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(touch).not.toHaveBeenCalled();

    // デモでは何もしない
    const demo = createChatStore(() => undefined, () => 2, () => true, () => {}, () => {}, { endpoint: () => endpoint, dataCache });
    demo.open(item);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(touch).not.toHaveBeenCalled();
  });

  it("fileBrowserStore は mtimeMs と size が変わらなければ file_read_request を送らずキャッシュ表示する", async () => {
    const cache = createMemoryPwaDataCache();
    const endpoint = "wss://host-a.example/ws";
    let fileMtime = 10_000;
    let fileBody = "v1 content";
    let readCount = 0;

    const client = {
      makeId: () => `id-${Math.random()}`,
      request: vi.fn(async (msg: ControlMessage) => {
        if (msg.type === "file_list_request") {
          return {
            type: "file_list_response",
            v: 2,
            id: msg.id,
            path: "/project",
            entries: [{ name: "note.md", kind: "file", size: fileBody.length, mtimeMs: fileMtime }],
          } satisfies MessageOf<"file_list_response">;
        }
        if (msg.type === "file_read_request") {
          readCount += 1;
          return {
            type: "file_read_response",
            v: 2,
            id: msg.id,
            path: msg.path,
            kind: "text",
            size: fileBody.length,
            mtimeMs: fileMtime,
            content: fileBody,
          } satisfies MessageOf<"file_read_response">;
        }
        throw new Error(`unexpected ${msg.type}`);
      }),
    } as unknown as WsClient;

    const store = createFileBrowserStore(() => client, () => 2, () => false, {
      endpoint: () => endpoint,
      cache,
    });
    store.open("/project");
    await vi.waitFor(() => expect(store.activeTab()?.loading).toBe(false));
    const tabId = store.activeTab()!.id;

    // 1回目: キャッシュミス -> サーバーから取得して保存
    await store.loadFile(tabId, "/project/note.md");
    expect(readCount).toBe(1);
    expect(store.activeTab()?.preview?.content).toBe("v1 content");

    // 2回目: 同じ mtimeMs/size -> キャッシュヒットで file_read_request は増えない
    store.closePreview(tabId);
    await store.loadFile(tabId, "/project/note.md");
    expect(readCount).toBe(1);
    expect(store.activeTab()?.preview?.content).toBe("v1 content");

    // ファイル更新後にフォルダ再読み込み -> mtimeMs が変わったので再取得する
    fileMtime = 20_000;
    fileBody = "v2 updated content";
    await store.loadDirectory(tabId, "/project");
    await store.loadFile(tabId, "/project/note.md");
    expect(readCount).toBe(2);
    expect(store.activeTab()?.preview?.content).toBe("v2 updated content");
  });
});
