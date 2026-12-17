import { createSignal } from "solid-js";
import {
  basenameFromPath, classifyFileName, decodeBase64ImageUrl, joinHostPath, normalizeHostPath, parentDirPath, relativeToRoot,
} from "../domain/hostFiles";
import { t } from "../i18n/locale";
import type { FileEntry } from "../protocol/workspaceWire";
import type { WsClient } from "../protocol/wsClient";
import { fetchHostFileBlob } from "./imagePreviewStore";
import { getSharedPwaDataCache, type PwaDataCache } from "./pwaDataCache";

export const MAX_FILE_BROWSER_TABS = 3;

export interface FilePreviewState {
  path: string;
  line?: number;
  kind?: "text" | "image" | "binary" | "tooLarge" | "error";
  size?: number;
  mtimeMs?: number;
  content?: string;
  truncated?: boolean;
  imageUrl?: string;
  error?: string;
  loading: boolean;
  rawMarkdown: boolean;
  wrapLines: boolean;
}

export interface FileBrowserTab {
  id: string;
  rootPath: string;
  currentPath: string;
  entries: FileEntry[];
  truncated: boolean;
  loading: boolean;
  error?: string;
  showHidden: boolean;
  searchQuery: string;
  searchResults?: FileEntry[];
  searching: boolean;
  preview?: FilePreviewState;
}

const DEMO_FILES: Record<string, FileEntry[]> = {
  "/Users/demo/project": [
    { name: "src", kind: "dir", size: 0, mtimeMs: Date.now() },
    { name: "assets", kind: "dir", size: 0, mtimeMs: Date.now() },
    { name: "README.md", kind: "file", size: 1420, mtimeMs: Date.now(), gitStatus: "M" },
    { name: "preview.html", kind: "file", size: 512, mtimeMs: Date.now() },
    { name: "package.json", kind: "file", size: 680, mtimeMs: Date.now() },
  ],
  "/Users/demo/project/src": [
    { name: "index.ts", kind: "file", size: 920, mtimeMs: Date.now(), gitStatus: "M" },
    { name: "app.tsx", kind: "file", size: 2150, mtimeMs: Date.now(), gitStatus: "?" },
  ],
  "/Users/demo/project/assets": [
    { name: "demo.webp", kind: "file", size: 42_000, mtimeMs: Date.now() },
    { name: "sample.mp4", kind: "file", size: 320_000, mtimeMs: Date.now() },
    { name: "voice.mp3", kind: "file", size: 120_000, mtimeMs: Date.now() },
  ],
};

export interface FileBrowserOptions {
  endpoint?: () => string;
  cache?: PwaDataCache;
}

export function createFileBrowserStore(
  socket: () => WsClient | undefined,
  version: () => number,
  isDemo: () => boolean,
  options: FileBrowserOptions = {},
) {
  const cache = options.cache ?? getSharedPwaDataCache();
  const cacheEndpoint = () => options.endpoint?.() ?? "";
  const [tabs, setTabs] = createSignal<FileBrowserTab[]>([]);
  const [activeTabId, setActiveTabId] = createSignal<string>();
  const [presented, setPresented] = createSignal(false);
  let tabSeq = 0;
  const dirSeqs = new Map<string, number>();
  const fileSeqs = new Map<string, number>();
  const searchSeqs = new Map<string, number>();
  const searchTimers = new Map<string, ReturnType<typeof setTimeout>>();

  function activeTab(): FileBrowserTab | undefined {
    const id = activeTabId();
    return tabs().find(tab => tab.id === id) ?? tabs()[0];
  }

  function patchTab(id: string, updater: (tab: FileBrowserTab) => FileBrowserTab): void {
    setTabs(list => list.map(tab => tab.id === id ? updater(tab) : tab));
  }

  function invalidateSearch(tabId: string): number {
    clearTimeout(searchTimers.get(tabId));
    searchTimers.delete(tabId);
    const seq = (searchSeqs.get(tabId) ?? 0) + 1;
    searchSeqs.set(tabId, seq);
    return seq;
  }

  function forgetTab(tabId: string): void {
    invalidateSearch(tabId);
    dirSeqs.delete(tabId);
    fileSeqs.delete(tabId);
    searchSeqs.delete(tabId);
  }

  async function loadDirectory(tabId: string, dirPath: string): Promise<boolean> {
    const path = normalizeHostPath(dirPath);
    const reqSeq = (dirSeqs.get(tabId) ?? 0) + 1;
    dirSeqs.set(tabId, reqSeq);
    invalidateSearch(tabId);
    patchTab(tabId, tab => ({
      ...tab,
      currentPath: path,
      loading: true,
      error: undefined,
      preview: undefined,
      searchQuery: "",
      searchResults: undefined,
      searching: false,
    }));
    if (isDemo()) {
      const entries = DEMO_FILES[path] ?? DEMO_FILES["/Users/demo/project"] ?? [];
      patchTab(tabId, tab => ({ ...tab, entries, truncated: false, loading: false }));
      return dirSeqs.get(tabId) === reqSeq && tabs().some(t => t.id === tabId);
    }
    const client = socket();
    if (!client) {
      patchTab(tabId, tab => ({ ...tab, loading: false, error: t("ホストに接続していません。", "Not connected to host.") }));
      return false;
    }
    try {
      const reply = await client.request(
        { type: "file_list_request", v: version(), id: client.makeId(), path },
        15_000,
        { accept: msg => msg.type === "file_list_response" },
      );
      if (reply.type !== "file_list_response" || dirSeqs.get(tabId) !== reqSeq || !tabs().some(t => t.id === tabId)) return false;
      patchTab(tabId, tab => ({
        ...tab,
        currentPath: normalizeHostPath(reply.path),
        entries: reply.entries,
        truncated: !!reply.truncated,
        loading: false,
      }));
      return true;
    } catch (error) {
      if (dirSeqs.get(tabId) !== reqSeq) return false;
      patchTab(tabId, tab => ({
        ...tab,
        loading: false,
        error: error instanceof Error ? error.message : t("フォルダを読み込めませんでした。", "Could not load folder."),
      }));
      return false;
    }
  }

  function knownEntryMeta(tab: FileBrowserTab | undefined, path: string): { mtimeMs: number; size: number } | undefined {
    if (!tab) return undefined;
    for (const entry of tab.entries) {
      if (entry.kind === "dir") continue;
      if (normalizeHostPath(joinHostPath(tab.currentPath, entry.name)) === path) {
        return { mtimeMs: entry.mtimeMs, size: entry.size };
      }
    }
    if (tab.searchResults) {
      for (const entry of tab.searchResults) {
        if (entry.kind === "dir") continue;
        if (normalizeHostPath(joinHostPath(tab.rootPath, entry.name)) === path) {
          return { mtimeMs: entry.mtimeMs, size: entry.size };
        }
      }
    }
    return undefined;
  }

  async function loadFile(tabId: string, filePath: string, line?: number, isSymlink = false, forceRefresh = false): Promise<void> {
    const path = normalizeHostPath(filePath);
    const reqSeq = (fileSeqs.get(tabId) ?? 0) + 1;
    fileSeqs.set(tabId, reqSeq);
    const currentTab = tabs().find(item => item.id === tabId);
    const meta = !isDemo() && !forceRefresh ? knownEntryMeta(currentTab, path) : undefined;
    patchTab(tabId, tab => ({
      ...tab,
      preview: { path, line, loading: true, rawMarkdown: false, wrapLines: false },
    }));
    if (isDemo()) {
      const cat = classifyFileName(path);
      const preview: FilePreviewState = cat === "image"
        ? { path, line, kind: "image", size: 42_000, imageUrl: "/review-demo/elbow-after.webp", loading: false, rawMarkdown: false, wrapLines: false }
        : cat === "video" || cat === "audio"
          ? { path, line, kind: "binary", size: 320_000, loading: false, rawMarkdown: false, wrapLines: false }
          : {
              path, line, kind: "text", size: 480, loading: false, rawMarkdown: false, wrapLines: false,
              content: cat === "markdown"
                ? t(
                  `# ${basenameFromPath(path)}\n\n- デモ用のファイルプレビューです\n- Markdown 描画と Raw 表示を切り替えられます\n\n\`\`\`ts\nexport const hello = "tailii";\n\`\`\``,
                  `# ${basenameFromPath(path)}\n\n- Demo file preview\n- Switch between rendered Markdown and Raw view\n\n\`\`\`ts\nexport const hello = "tailii";\n\`\`\``,
                )
                : `// ${path}\nexport function greet(name: string) {\n  return \`Hello, \${name}!\`;\n}\n`,
            };
      if (fileSeqs.get(tabId) === reqSeq) patchTab(tabId, tab => ({ ...tab, preview }));
      return;
    }
    const ep = cacheEndpoint();
    if (!forceRefresh && cache.enabled && ep && ep !== "demo" && meta && meta.mtimeMs > 0) {
      const cached = await cache.loadFile(ep, path, meta.mtimeMs, meta.size);
      if (fileSeqs.get(tabId) !== reqSeq) return;
      if (cached) {
        const imageUrl = cached.kind === "image" && cached.imageBase64
          ? decodeBase64ImageUrl(cached.imageBase64, cached.imageFormat ? `image/${cached.imageFormat}` : undefined)
          : undefined;
        patchTab(tabId, tab => tab.preview?.path !== path ? tab : {
          ...tab,
          preview: {
            path,
            line,
            kind: cached.kind,
            size: cached.size,
            mtimeMs: cached.mtimeMs,
            content: cached.content,
            truncated: cached.truncated,
            imageUrl,
            loading: false,
            rawMarkdown: tab.preview.rawMarkdown,
            wrapLines: tab.preview.wrapLines,
          },
        });
        return;
      }
    }
    const client = socket();
    if (!client) {
      patchTab(tabId, tab => ({
        ...tab,
        preview: { path, line, kind: "error", error: t("ホストに接続していません。", "Not connected to host."), loading: false, rawMarkdown: false, wrapLines: false },
      }));
      return;
    }
    try {
      const reply = await client.request(
        { type: "file_read_request", v: version(), id: client.makeId(), path },
        20_000,
        { accept: msg => msg.type === "file_read_response" },
      );
      if (reply.type !== "file_read_response" || fileSeqs.get(tabId) !== reqSeq) return;
      if (isSymlink && reply.kind === "error" && reply.error && /directory|ディレクトリ|ファイルでは/.test(reply.error)) {
        await loadDirectory(tabId, path);
        return;
      }
      if ((reply.kind === "text" || reply.kind === "image")
        && reply.mtimeMs !== undefined && reply.size !== undefined
        && cache.enabled && ep && ep !== "demo") {
        void cache.saveFile(ep, {
          path,
          kind: reply.kind,
          size: reply.size,
          mtimeMs: reply.mtimeMs,
          content: reply.content,
          truncated: reply.truncated,
          imageBase64: reply.imageBase64,
          imageFormat: reply.imageFormat,
        });
      }
      const imageUrl = reply.kind === "image" && reply.imageBase64
        ? decodeBase64ImageUrl(reply.imageBase64, reply.imageFormat ? `image/${reply.imageFormat}` : undefined)
        : undefined;
      patchTab(tabId, tab => tab.preview?.path !== path ? tab : {
        ...tab,
        preview: {
          path,
          line,
          kind: reply.kind,
          size: reply.size,
          mtimeMs: reply.mtimeMs,
          content: reply.content,
          truncated: reply.truncated,
          imageUrl,
          error: reply.error,
          loading: false,
          rawMarkdown: tab.preview.rawMarkdown,
          wrapLines: tab.preview.wrapLines,
        },
      });
    } catch (error) {
      if (fileSeqs.get(tabId) !== reqSeq) return;
      patchTab(tabId, tab => tab.preview?.path !== path ? tab : {
        ...tab,
        preview: {
          path, line, kind: "error",
          error: error instanceof Error ? error.message : t("ファイルを読み込めませんでした。", "Could not load file."),
          loading: false, rawMarkdown: false, wrapLines: false,
        },
      });
    }
  }

  function setSearchQuery(tabId: string, query: string): void {
    const tab = tabs().find(item => item.id === tabId);
    if (!tab) return;
    // 同じイベント内では、直前の入力がタブの読み取りにまだ反映されないことがある。
    const reqSeq = invalidateSearch(tabId);
    const trimmed = query.trim();
    patchTab(tabId, tab => ({
      ...tab,
      searchQuery: query,
      searching: !!trimmed,
      searchResults: undefined,
    }));
    if (!trimmed) return;
    searchTimers.set(tabId, setTimeout(() => {
      if (searchSeqs.get(tabId) !== reqSeq) return;
      searchTimers.delete(tabId);
      void search(tabId, tab.rootPath, trimmed, reqSeq);
    }, 250));
  }

  async function search(tabId: string, rootPath: string, query: string, reqSeq: number): Promise<void> {
    if (isDemo()) {
      const lower = query.toLowerCase();
      const all = Object.entries(DEMO_FILES).flatMap(([dir, list]) =>
        list.map(entry => ({ ...entry, name: relativeToRoot(rootPath, joinHostPath(dir, entry.name)) })),
      ).filter(entry => entry.name.toLowerCase().includes(lower));
      if (searchSeqs.get(tabId) === reqSeq) {
        patchTab(tabId, tab => ({ ...tab, searchResults: all, searching: false }));
      }
      return;
    }
    const client = socket();
    if (!client) {
      patchTab(tabId, tab => ({ ...tab, searching: false }));
      return;
    }
    try {
      const reply = await client.request(
        { type: "file_search_request", v: version(), id: client.makeId(), path: rootPath, query, limit: 200 },
        15_000,
        { accept: msg => msg.type === "file_search_response" },
      );
      if (reply.type !== "file_search_response" || searchSeqs.get(tabId) !== reqSeq) return;
      patchTab(tabId, tab => ({ ...tab, searchResults: reply.entries, searching: false }));
    } catch {
      if (searchSeqs.get(tabId) === reqSeq) patchTab(tabId, tab => ({ ...tab, searching: false }));
    }
  }

  function open(rootPath: string, options?: { path?: string; file?: string; line?: number; newTab?: boolean }): void {
    const normRoot = normalizeHostPath(rootPath || "/");
    const targetDir = options?.file
      ? parentDirPath(options.file)
      : normalizeHostPath(options?.path || normRoot);
    let targetTab = !options?.newTab ? tabs().find(tab => tab.rootPath === normRoot) : undefined;
    if (!targetTab) {
      const id = `fb-${++tabSeq}`;
      targetTab = {
        id,
        rootPath: normRoot,
        currentPath: targetDir,
        entries: [],
        truncated: false,
        loading: true,
        showHidden: false,
        searchQuery: "",
        searching: false,
      };
      const next = [...tabs(), targetTab];
      while (next.length > MAX_FILE_BROWSER_TABS) forgetTab(next.shift()!.id);
      setTabs(next);
    }
    const openedTabId = targetTab.id;
    setActiveTabId(openedTabId);
    setPresented(true);
    void loadDirectory(openedTabId, targetDir).then((stillValid) => {
      if (stillValid && options?.file) void loadFile(openedTabId, options.file, options.line);
    });
  }

  async function downloadFile(path: string): Promise<void> {
    if (isDemo()) return;
    const client = socket();
    if (!client) return;
    const { blob, name } = await fetchHostFileBlob(client, version(), path, undefined, new AbortController().signal);
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name || basenameFromPath(path);
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5_000);
  }

  function selectTab(id: string): void {
    if (tabs().some(tab => tab.id === id)) setActiveTabId(id);
  }

  function closeTab(id: string): void {
    const next = tabs().filter(tab => tab.id !== id);
    forgetTab(id);
    setTabs(next);
    if (!next.length) {
      setPresented(false);
      setActiveTabId(undefined);
    } else if (activeTabId() === id) {
      setActiveTabId(next.at(-1)?.id);
    }
  }

  function closeAll(): void {
    for (const timer of searchTimers.values()) clearTimeout(timer);
    searchTimers.clear();
    dirSeqs.clear();
    fileSeqs.clear();
    searchSeqs.clear();
    setTabs([]);
    setActiveTabId(undefined);
    setPresented(false);
  }

  function minimize(): void {
    setPresented(false);
  }

  function restore(): void {
    if (tabs().length) setPresented(true);
  }

  function visibleEntries(tab: FileBrowserTab): FileEntry[] {
    if (tab.searchQuery.trim() && tab.searchResults) return tab.searchResults;
    return tab.showHidden ? tab.entries : tab.entries.filter(entry => !entry.name.startsWith("."));
  }

  function siblingImages(tab: FileBrowserTab): { path: string; name: string }[] {
    return tab.entries
      .filter(entry => (entry.kind === "file" || entry.kind === "symlink") && classifyFileName(entry.name) === "image")
      .map(entry => ({ path: joinHostPath(tab.currentPath, entry.name), name: entry.name }));
  }

  function siblingMedia(tab: FileBrowserTab): { path: string; name: string; kind: "video" | "audio" }[] {
    return tab.entries
      .filter(entry => entry.kind === "file" || entry.kind === "symlink")
      .flatMap(entry => {
        const cat = classifyFileName(entry.name);
        return cat === "video" || cat === "audio"
          ? [{ path: joinHostPath(tab.currentPath, entry.name), name: entry.name, kind: cat }]
          : [];
      });
  }

  return {
    tabs, activeTabId, activeTab, presented,
    open, loadDirectory, loadFile, setSearchQuery, downloadFile,
    selectTab, closeTab, closeAll, minimize, restore,
    visibleEntries, siblingImages, siblingMedia,
    toggleHidden(id: string) { patchTab(id, tab => ({ ...tab, showHidden: !tab.showHidden })); },
    closePreview(id: string) { patchTab(id, tab => ({ ...tab, preview: undefined })); },
    toggleRawMarkdown(id: string) {
      patchTab(id, tab => tab.preview ? { ...tab, preview: { ...tab.preview, rawMarkdown: !tab.preview.rawMarkdown } } : tab);
    },
    toggleWrapLines(id: string) {
      patchTab(id, tab => tab.preview ? { ...tab, preview: { ...tab.preview, wrapLines: !tab.preview.wrapLines } } : tab);
    },
  };
}

export type FileBrowserStore = ReturnType<typeof createFileBrowserStore>;
