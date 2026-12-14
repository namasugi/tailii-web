import { createSignal } from "solid-js";
import { t } from "../i18n/locale";
import type { WsClient } from "../protocol/wsClient";

export const MAX_IMAGE_PREVIEW_TABS = 10;
const MAX_IMAGE_FETCH_BYTES = 50_000_000;
const pngHeader = [137, 80, 78, 71, 13, 10, 26, 10];

export interface ImageGalleryItem {
  id: string;
  title: string;
  imageId?: string;
  path?: string;
  mime?: string;
  thumbnailUrl?: string;
  directUrl?: string;
}

export interface ImagePreviewTab {
  id: string;
  title: string;
  items: ImageGalleryItem[];
  index: number;
}

export interface LoadedImageState {
  url?: string;
  mime?: string;
  loading: boolean;
  error?: string;
}

export function decodeBase64ImageUrl(base64: string, fallbackMime?: string): string | undefined {
  if (!base64) return undefined;
  try {
    const head = atob(base64.slice(0, 24));
    const mime = head.startsWith(String.fromCharCode(...pngHeader)) ? "image/png"
      : head.startsWith("\xff\xd8\xff") ? "image/jpeg"
        : (head.startsWith("GIF87a") || head.startsWith("GIF89a")) ? "image/gif"
          : head.startsWith("RIFF") && head.slice(8, 12) === "WEBP" ? "image/webp"
            : head.slice(4, 8) === "ftyp" && /^(heic|heix|mif1|msf1|avif)$/.test(head.slice(8, 12))
              ? (head.slice(8, 12) === "avif" ? "image/avif" : "image/heic")
              : fallbackMime;
    return mime ? `data:${mime};base64,${base64}` : undefined;
  } catch {
    return undefined;
  }
}

export function basenameFromPath(path?: string): string {
  if (!path) return t("画像", "Image");
  const parts = path.split(/[/\\]/).filter(Boolean);
  return parts.at(-1) || t("画像", "Image");
}

function decodeBase64Bytes(data: string): Uint8Array<ArrayBuffer> {
  const fromBase64 = (Uint8Array as unknown as { fromBase64?: (input: string) => Uint8Array<ArrayBuffer> }).fromBase64;
  if (typeof fromBase64 === "function") return fromBase64.call(Uint8Array, data);
  const raw = atob(data);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export function fetchHostImageById(
  client: Pick<WsClient, "send" | "subscribeResponse">,
  v: number,
  imageId: string,
  signal: AbortSignal,
): Promise<Blob> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    let seq = 0;
    let total = 0;
    let mime = "application/octet-stream";
    let timer: ReturnType<typeof setTimeout> | undefined;
    const parts: Uint8Array<ArrayBuffer>[] = [];

    const cleanup = () => {
      clearTimeout(timer);
      unsub();
      signal.removeEventListener("abort", onAbort);
    };
    const fail = (message: string) => {
      cleanup();
      reject(new Error(message));
    };
    const onAbort = () => fail(t("画像の読み込みを中止しました。", "Image loading cancelled."));
    const touch = () => {
      clearTimeout(timer);
      timer = setTimeout(() => fail(t("画像の読み込みがタイムアウトしました。", "Image loading timed out.")), 20_000);
    };
    const unsub = client.subscribeResponse(imageId, message => {
      if (message.type === "error") {
        fail(message.message || t("画像を読み込めませんでした。", "Could not load image."));
        return;
      }
      if (message.type !== "image_fetch_response") return;
      if (message.error) {
        fail(message.error);
        return;
      }
      if (message.seq !== seq++) {
        fail(t("画像データの順序が一致しませんでした。", "Image data arrived out of order."));
        return;
      }
      if (message.mime) mime = message.mime;
      try {
        if (message.data) {
          const bytes = decodeBase64Bytes(message.data);
          total += bytes.length;
          if (total > MAX_IMAGE_FETCH_BYTES) throw new Error(t("画像が大きすぎます。", "Image is too large."));
          parts.push(bytes);
        }
        if (message.eof) {
          cleanup();
          resolve(new Blob(parts, { type: mime }));
        } else {
          touch();
        }
      } catch (error) {
        fail(error instanceof Error ? error.message : t("画像をデコードできませんでした。", "Could not decode image."));
      }
    });
    signal.addEventListener("abort", onAbort, { once: true });
    touch();
    try {
      // maxPixelSize を省略して原本形式（PNG/JPEG/WebP/GIF 等）を取得し、非 Safari 環境での HEIC 変換を避ける。
      client.send({ type: "image_fetch_request", v, id: imageId });
    } catch {
      fail(t("ホストに接続していません。", "Not connected to host."));
    }
  });
}

export function fetchHostFileBlob(
  client: Pick<WsClient, "send" | "makeId" | "subscribeResponse">,
  v: number,
  path: string,
  fallbackMime: string | undefined,
  signal: AbortSignal,
): Promise<{ blob: Blob; name: string; mime: string }> {
  signal.throwIfAborted();
  const id = client.makeId();
  return new Promise((resolve, reject) => {
    let seq = 0;
    let total = 0;
    let mime = fallbackMime || "application/octet-stream";
    let name = basenameFromPath(path);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const parts: Uint8Array<ArrayBuffer>[] = [];

    const cleanup = () => {
      clearTimeout(timer);
      unsub();
      signal.removeEventListener("abort", onAbort);
    };
    const fail = (message: string) => {
      cleanup();
      try { client.send({ type: "file_fetch_cancel", v, id }); } catch {}
      reject(new Error(message));
    };
    const onAbort = () => fail(t("ファイルの読み込みを中止しました。", "File loading cancelled."));
    const touch = () => {
      clearTimeout(timer);
      timer = setTimeout(() => fail(t("ファイルの読み込みがタイムアウトしました。", "File loading timed out.")), 20_000);
    };
    const unsub = client.subscribeResponse(id, message => {
      if (message.type === "error") {
        fail(message.message || t("ファイルを読み込めませんでした。", "Could not load file."));
        return;
      }
      if (message.type !== "file_fetch_response") return;
      if (message.error) {
        fail(message.error);
        return;
      }
      if (message.seq !== seq++) {
        fail(t("ファイルデータの順序が一致しませんでした。", "File data arrived out of order."));
        return;
      }
      if (message.mime) mime = message.mime;
      if (message.name) name = message.name;
      try {
        if (message.data) {
          const bytes = decodeBase64Bytes(message.data);
          total += bytes.length;
          if (total > MAX_IMAGE_FETCH_BYTES) throw new Error(t("ファイルが大きすぎます。", "File is too large."));
          parts.push(bytes);
        }
        if (message.eof) {
          cleanup();
          resolve({ blob: new Blob(parts, { type: mime }), name, mime });
        } else {
          touch();
        }
      } catch (error) {
        fail(error instanceof Error ? error.message : t("ファイルをデコードできませんでした。", "Could not decode file."));
      }
    });
    signal.addEventListener("abort", onAbort, { once: true });
    touch();
    try {
      client.send({ type: "file_fetch_request", v, id, path });
    } catch {
      fail(t("ホストに接続していません。", "Not connected to host."));
    }
  });
}

export function createImagePreviewStore(
  socket: () => WsClient | undefined,
  version: () => number,
  isDemo: () => boolean,
) {
  const [tabs, setTabs] = createSignal<ImagePreviewTab[]>([]);
  const [activeTabId, setActiveTabId] = createSignal<string>();
  const [presented, setPresented] = createSignal(false);
  const [loaded, setLoaded] = createSignal<Record<string, LoadedImageState>>({});
  const controllers = new Map<string, AbortController>();
  const inFlight = new Map<string, Promise<void>>();
  const objectUrls = new Map<string, string>();

  function activeTab(): ImagePreviewTab | undefined {
    const id = activeTabId();
    return tabs().find(tab => tab.id === id) ?? tabs()[0];
  }

  function activeItem(): ImageGalleryItem | undefined {
    const tab = activeTab();
    return tab ? tab.items[tab.index] : undefined;
  }

  function itemKey(item: ImageGalleryItem): string {
    return item.imageId ? `img:${item.imageId}` : item.path ? `path:${item.path}` : `id:${item.id}`;
  }

  function pruneUnusedCache(activeTabs: readonly ImagePreviewTab[]): void {
    const referenced = new Set<string>();
    for (const tab of activeTabs) {
      for (const item of tab.items) referenced.add(itemKey(item));
    }
    for (const [key, controller] of controllers) {
      if (!referenced.has(key)) {
        controller.abort();
        controllers.delete(key);
        inFlight.delete(key);
      }
    }
    for (const [key, url] of objectUrls) {
      if (!referenced.has(key)) {
        URL.revokeObjectURL(url);
        objectUrls.delete(key);
      }
    }
    setLoaded(map => {
      let changed = false;
      const next: Record<string, LoadedImageState> = {};
      for (const [key, value] of Object.entries(map)) {
        if (referenced.has(key)) next[key] = value;
        else changed = true;
      }
      return changed ? next : map;
    });
  }

  function ensureLoaded(item: ImageGalleryItem, force = false): Promise<void> {
    const key = itemKey(item);
    if (item.directUrl) {
      setLoaded(map => map[key]?.url === item.directUrl ? map : {
        ...map, [key]: { url: item.directUrl, mime: item.mime, loading: false },
      });
      return Promise.resolve();
    }
    const existing = loaded()[key];
    if (!force) {
      if (existing?.url) return Promise.resolve();
      const pending = inFlight.get(key);
      if (pending) return pending;
      if (existing?.loading) return Promise.resolve();
    }
    if (isDemo()) {
      const url = item.thumbnailUrl ?? "/review-demo/elbow-after.webp";
      setLoaded(map => ({ ...map, [key]: { url, mime: item.mime ?? "image/webp", loading: false } }));
      return Promise.resolve();
    }
    const client = socket();
    if (!client) {
      setLoaded(map => ({ ...map, [key]: { loading: false, error: t("ホストに接続していません。", "Not connected to host.") } }));
      return Promise.resolve();
    }
    controllers.get(key)?.abort();
    const controller = new AbortController();
    controllers.set(key, controller);
    setLoaded(map => ({ ...map, [key]: { loading: true } }));

    const run = async () => {
      try {
        let blob: Blob;
        if (item.path) {
          // ランダムな新規 id で file_fetch_request するため、再試行や中断後の再要求でストリーム衝突しない。
          blob = (await fetchHostFileBlob(client, version(), item.path, item.mime, controller.signal)).blob;
        } else if (item.imageId) {
          blob = await fetchHostImageById(client, version(), item.imageId, controller.signal);
        } else {
          throw new Error(t("画像の参照先が見つかりません。", "Image source not found."));
        }
        if (controller.signal.aborted) return;
        const url = URL.createObjectURL(blob);
        const old = objectUrls.get(key);
        if (old) URL.revokeObjectURL(old);
        objectUrls.set(key, url);
        setLoaded(map => ({ ...map, [key]: { url, mime: blob.type || item.mime, loading: false } }));
      } catch (error) {
        if (controller.signal.aborted) return;
        setLoaded(map => ({
          ...map,
          [key]: { loading: false, error: error instanceof Error ? error.message : t("画像を読み込めませんでした。", "Could not load image.") },
        }));
      } finally {
        if (controllers.get(key) === controller) {
          controllers.delete(key);
          inFlight.delete(key);
        }
      }
    };
    const promise = run();
    if (controllers.get(key) === controller) inFlight.set(key, promise);
    return promise;
  }

  function prefetchAround(tab: ImagePreviewTab): void {
    const cur = tab.items[tab.index];
    const tabId = tab.id;
    const tabIndex = tab.index;
    const loadNeighbors = () => {
      if (!presented() || activeTabId() !== tabId) return;
      const latest = tabs().find(t => t.id === tabId);
      if (!latest || latest.index !== tabIndex) return;
      const next = latest.items[tabIndex + 1];
      const prev = latest.items[tabIndex - 1];
      if (next) void ensureLoaded(next);
      if (prev) void ensureLoaded(prev);
    };
    if (cur) {
      void ensureLoaded(cur).then(loadNeighbors);
    } else {
      loadNeighbors();
    }
  }

  function openGallery(items: ImageGalleryItem[], startIndex = 0, tabId?: string): void {
    if (!items.length) return;
    const index = Math.max(0, Math.min(items.length - 1, startIndex));
    const current = items[index]!;
    const id = tabId ?? itemKey(current);
    const list = tabs();
    const nextTab: ImagePreviewTab = { id, title: current.title, items, index };
    const next = list.some(tab => tab.id === id)
      ? list.map(tab => tab.id === id ? nextTab : tab)
      : [...list, nextTab];
    while (next.length > MAX_IMAGE_PREVIEW_TABS) next.shift();
    setTabs(next);
    pruneUnusedCache(next);
    setActiveTabId(id);
    setPresented(true);
    prefetchAround(nextTab);
  }

  function retryActive(): void {
    const item = activeItem();
    if (item) ensureLoaded(item, true);
  }

  function selectTab(id: string): void {
    const tab = tabs().find(t => t.id === id);
    if (!tab) return;
    setActiveTabId(id);
    prefetchAround(tab);
  }

  function stepGallery(delta: number): boolean {
    const tab = activeTab();
    if (!tab) return false;
    if (tab.items.length > 1) {
      const nextIndex = tab.index + delta;
      if (nextIndex < 0 || nextIndex >= tab.items.length) return false;
      const nextItem = tab.items[nextIndex]!;
      setTabs(list => list.map(t => t.id === tab.id ? { ...t, index: nextIndex, title: nextItem.title } : t));
      const updated = tabs().find(t => t.id === tab.id);
      if (updated) prefetchAround(updated);
      return true;
    }
    const list = tabs();
    if (list.length <= 1) return false;
    const idx = list.findIndex(t => t.id === tab.id);
    const next = list[idx + delta];
    if (!next) return false;
    selectTab(next.id);
    return true;
  }

  function minimize(): void {
    setPresented(false);
  }

  function restore(): void {
    if (!tabs().length) return;
    setPresented(true);
    const tab = activeTab();
    if (tab) prefetchAround(tab);
  }

  function closeTab(id: string): void {
    const remaining = tabs().filter(t => t.id !== id);
    setTabs(remaining);
    pruneUnusedCache(remaining);
    if (!remaining.length) {
      setPresented(false);
      setActiveTabId(undefined);
    } else if (activeTabId() === id) {
      const next = remaining.at(-1);
      setActiveTabId(next?.id);
      if (next && presented()) prefetchAround(next);
    }
  }

  function closeAll(): void {
    for (const controller of controllers.values()) controller.abort();
    controllers.clear();
    inFlight.clear();
    for (const url of objectUrls.values()) URL.revokeObjectURL(url);
    objectUrls.clear();
    setLoaded({});
    setTabs([]);
    setActiveTabId(undefined);
    setPresented(false);
  }

  function stateFor(item: ImageGalleryItem | undefined): LoadedImageState {
    if (!item) return { loading: false };
    return loaded()[itemKey(item)] ?? { loading: false };
  }

  return {
    tabs, activeTabId, activeTab, activeItem, presented, stateFor,
    openGallery, selectTab, stepGallery, retryActive, minimize, restore, closeTab, closeAll, ensureLoaded,
  };
}

export type ImagePreviewStore = ReturnType<typeof createImagePreviewStore>;
