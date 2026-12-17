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

  it("chatStore は永続キャッシュから即時復元し、再起動後は history_page_request を省略して差分 reattach する", async () => {
    const dataCache = createMemoryPwaDataCache();
    const endpoint = "wss://host-a.example/ws";
    const item = makeLiveItem();

    const makeMockSocket = () => {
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
    };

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
