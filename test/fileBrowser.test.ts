import { afterEach, describe, expect, it, vi } from "vitest";
import { classifyFileName, joinHostPath, parentDirPath, relativeToRoot } from "../src/domain/hostFiles";
import type { ControlMessage, MessageOf } from "../src/protocol/messages";
import type { WsClient } from "../src/protocol/wsClient";
import { createFileBrowserStore, MAX_FILE_BROWSER_TABS } from "../src/stores/fileBrowserStore";

afterEach(() => vi.useRealTimers());

describe("fileBrowserStore", () => {
  it("パス操作とファイル種別分類を正しく行う", () => {
    expect(parentDirPath("/a/b/c")).toBe("/a/b");
    expect(parentDirPath("/a")).toBe("/");
    expect(parentDirPath("/")).toBe("/");
    expect(joinHostPath("/a/b/", "c.ts")).toBe("/a/b/c.ts");
    expect(relativeToRoot("/a/b", "/a/b/src/index.ts")).toBe("src/index.ts");
    expect(classifyFileName("shot.png")).toBe("image");
    expect(classifyFileName("clip.mp4")).toBe("video");
    expect(classifyFileName("voice.m4a")).toBe("audio");
    expect(classifyFileName("index.html")).toBe("html");
    expect(classifyFileName("README.md")).toBe("markdown");
    expect(classifyFileName("main.ts")).toBe("other");
  });

  it("デモモードで最大3タブ管理・ディレクトリ一覧・検索・ファイルプレビュー・最小化ができる", async () => {
    vi.useFakeTimers();
    const store = createFileBrowserStore(() => undefined, () => 2, () => true);
    store.open("/Users/demo/project");
    await Promise.resolve();
    expect(store.presented()).toBe(true);
    expect(store.tabs()).toHaveLength(1);
    const tab = store.activeTab()!;
    expect(store.visibleEntries(tab).some(entry => entry.name === "README.md")).toBe(true);

    store.setSearchQuery(tab.id, "index");
    await vi.advanceTimersByTimeAsync(250);
    expect(store.activeTab()?.searchResults?.some(entry => entry.name.includes("index.ts"))).toBe(true);

    await store.loadFile(tab.id, "/Users/demo/project/README.md", 2);
    expect(store.activeTab()?.preview?.kind).toBe("text");
    expect(store.activeTab()?.preview?.line).toBe(2);

    store.minimize();
    expect(store.presented()).toBe(false);
    store.restore();
    expect(store.presented()).toBe(true);

    for (let i = 0; i < MAX_FILE_BROWSER_TABS + 2; i++) {
      store.open(`/Users/demo/p${i}`, { newTab: true });
    }
    expect(store.tabs()).toHaveLength(MAX_FILE_BROWSER_TABS);
    store.closeAll();
    expect(store.tabs()).toHaveLength(0);
  });

  it("フォルダ移動と再読み込みでは送信前の検索を破棄する", async () => {
    vi.useFakeTimers();
    const store = createFileBrowserStore(() => undefined, () => 2, () => true);
    store.open("/Users/demo/project");
    const tabId = store.activeTab()!.id;

    for (const path of ["/Users/demo/project/src", "/Users/demo/project/src"]) {
      store.setSearchQuery(tabId, "index");
      expect(store.activeTab()?.searching).toBe(true);
      await store.loadDirectory(tabId, path);
      await vi.advanceTimersByTimeAsync(250);
      expect(store.activeTab()).toMatchObject({ currentPath: path, searchQuery: "", searching: false });
      expect(store.activeTab()?.searchResults).toBeUndefined();
    }
  });

  it("検索はタブ切替と最小化のあとも元のタブで完了する", async () => {
    vi.useFakeTimers();
    const store = createFileBrowserStore(() => undefined, () => 2, () => true);
    store.open("/Users/demo/project");
    const firstTab = store.activeTab()!.id;
    store.open("/Users/demo/another", { newTab: true });
    const secondTab = store.activeTab()!.id;
    store.selectTab(firstTab);

    store.setSearchQuery(firstTab, "index");
    store.selectTab(secondTab);
    await vi.advanceTimersByTimeAsync(250);
    expect(store.activeTab()?.searchResults).toBeUndefined();
    store.selectTab(firstTab);
    expect(store.activeTab()).toMatchObject({ searching: false, searchResults: [expect.objectContaining({ name: "src/index.ts" })] });

    store.setSearchQuery(firstTab, "README");
    store.minimize();
    await vi.advanceTimersByTimeAsync(250);
    store.restore();
    expect(store.activeTab()).toMatchObject({ searching: false, searchResults: [expect.objectContaining({ name: "README.md" })] });
  });

  it("同じイベント内で検索欄を空にしたときは直前の検索を実行しない", async () => {
    vi.useFakeTimers();
    const store = createFileBrowserStore(() => undefined, () => 2, () => true);
    store.open("/Users/demo/project");
    const tabId = store.activeTab()!.id;
    store.setSearchQuery(tabId, "demo.webp");
    store.setSearchQuery(tabId, "");
    await vi.advanceTimersByTimeAsync(500);

    expect(store.activeTab()).toMatchObject({ searchQuery: "", searching: false });
    expect(store.activeTab()?.searchResults).toBeUndefined();
  });

  it("入力を書き換えた時点で前の検索応答を無効にする", async () => {
    vi.useFakeTimers();
    type SearchReply = MessageOf<"file_search_response">;
    let resolveOldSearch!: (reply: SearchReply) => void;
    const oldSearch = new Promise<SearchReply>(resolve => { resolveOldSearch = resolve; });
    const searchReply = (query: string): SearchReply => ({
      type: "file_search_response", v: 2, id: "search", path: "/project", query,
      entries: [{ name: `${query}.txt`, kind: "file", size: 0, mtimeMs: 0 }],
    });
    const request = vi.fn((message: ControlMessage) => {
      if (message.type === "file_search_request") {
        return message.query === "old" ? oldSearch : Promise.resolve(searchReply(message.query));
      }
      return Promise.resolve({ type: "file_list_response", path: "/project", entries: [] });
    });
    const client = { makeId: () => "request", request } as unknown as WsClient;
    const store = createFileBrowserStore(() => client, () => 2, () => false);
    store.open("/project");
    const tabId = store.activeTab()!.id;

    store.setSearchQuery(tabId, "old");
    await vi.advanceTimersByTimeAsync(250);
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ type: "file_search_request", query: "old" }),
      expect.any(Number), expect.any(Object));
    store.setSearchQuery(tabId, "new");
    resolveOldSearch(searchReply("old"));
    await oldSearch;
    expect(store.activeTab()).toMatchObject({ searchQuery: "new", searching: true });
    expect(store.activeTab()?.searchResults).toBeUndefined();

    await vi.advanceTimersByTimeAsync(250);
    expect(store.activeTab()).toMatchObject({ searching: false, searchResults: [expect.objectContaining({ name: "new.txt" })] });
  });
});
