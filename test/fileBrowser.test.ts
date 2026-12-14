import { describe, expect, it } from "vitest";
import {
  classifyFileName, createFileBrowserStore, joinHostPath, MAX_FILE_BROWSER_TABS,
  parentDirPath, relativeToRoot,
} from "../src/stores/fileBrowserStore";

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
    const store = createFileBrowserStore(() => undefined, () => 2, () => true);
    store.open("/Users/demo/project");
    await Promise.resolve();
    expect(store.presented()).toBe(true);
    expect(store.tabs()).toHaveLength(1);
    const tab = store.activeTab()!;
    expect(store.visibleEntries(tab).some(entry => entry.name === "README.md")).toBe(true);

    await store.search(tab.id, "index");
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
});
