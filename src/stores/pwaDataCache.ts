import type { ChatRow } from "../domain/chatTimeline";

export const PWA_CACHE_DB_NAME = "tailii-web-cache";
export const PWA_CACHE_SCHEMA_VERSION = 2;
export const PWA_CHAT_LOG_TTL_MS = 3 * 24 * 60 * 60 * 1000;
export const PWA_CHAT_LOG_MAX_ROWS = 300;
export const PWA_CHAT_LOG_MAX_CONVERSATIONS = 50;
export const PWA_FILE_CACHE_TTL_MS = 3 * 24 * 60 * 60 * 1000;
export const PWA_FILE_CACHE_MAX_BYTES = 1_048_576;
export const PWA_FILE_CACHE_MAX_ENTRIES = 60;
const HOT_FILE_CACHE_MAX_ENTRIES = 16;
const HOT_FILE_CACHE_MAX_TOTAL_BYTES = 4 * 1024 * 1024;

export interface CachedChatLog {
  rows: ChatRow[];
  checkpoint?: number;
  hasMoreHost: boolean;
  savedAt: number;
}

export interface CachedFileEntry {
  path: string;
  kind: "text" | "image";
  size: number;
  mtimeMs: number;
  content?: string;
  truncated?: boolean;
  imageBase64?: string;
  imageFormat?: string;
  savedAt: number;
}

export interface PwaDataCache {
  readonly enabled: boolean;
  loadChatLog(endpoint: string, key: string): Promise<CachedChatLog | undefined>;
  saveChatLog(endpoint: string, key: string, record: Omit<CachedChatLog, "savedAt">): Promise<void>;
  deleteChatLog(endpoint: string, key: string): Promise<void>;
  loadFile(endpoint: string, path: string, expectedMtimeMs: number, expectedSize: number): Promise<CachedFileEntry | undefined>;
  saveFile(endpoint: string, record: Omit<CachedFileEntry, "savedAt">): Promise<void>;
  clearEndpoint(endpoint: string): Promise<void>;
}

type StoredChatLogRecord = CachedChatLog & {
  endpoint: string;
  key: string;
  schemaVersion: number;
};

type StoredFileRecord = CachedFileEntry & {
  endpoint: string;
  schemaVersion: number;
};

function validEndpoint(endpoint: string): boolean {
  return Boolean(endpoint && endpoint !== "demo");
}

/** 確定済みの会話行だけを末尾から上限件数まで抽出する（配信中の未確定テキストは保存しない）。 */
export function sanitizeChatRowsForCache(rows: readonly ChatRow[]): ChatRow[] {
  const finalized = rows.filter(row => row.kind !== "text" || (row.eof && row.text.length > 0));
  return finalized.length > PWA_CHAT_LOG_MAX_ROWS
    ? finalized.slice(finalized.length - PWA_CHAT_LOG_MAX_ROWS)
    : finalized.slice();
}

/** 確定済み会話スナップショットの軽量な指紋（未確定テキストの変更や重複保存を避ける）。 */
export function chatLogPersistSignature(
  rows: readonly ChatRow[],
  checkpoint: number | undefined,
  hasMoreHost: boolean,
): string | undefined {
  let finalizedCount = 0;
  let last: ChatRow | undefined;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (row.kind === "text" && (!row.eof || !row.text)) continue;
    finalizedCount += 1;
    last = row;
  }
  if (!last || finalizedCount === 0) return undefined;
  const tailMeta = last.kind === "text"
    ? `${last.id}:${last.text.length}`
    : last.kind === "tool"
      ? `${last.id}:${last.tool.command?.length ?? 0}:${last.tool.diff?.newString?.length ?? 0}:${last.tool.addedLines ?? 0}:${last.tool.removedLines ?? 0}`
      : last.id;
  return `${finalizedCount}|${last.kind}:${tailMeta}|${checkpoint ?? ""}|${hasMoreHost ? 1 : 0}`;
}

export function isCacheableFileRecord(record: Omit<CachedFileEntry, "savedAt">): boolean {
  if (record.size < 0 || record.size > PWA_FILE_CACHE_MAX_BYTES) return false;
  if (!Number.isFinite(record.mtimeMs) || record.mtimeMs <= 0) return false;
  if (record.kind === "text") {
    return typeof record.content === "string" && record.content.length <= PWA_FILE_CACHE_MAX_BYTES;
  }
  return typeof record.imageBase64 === "string"
    && record.imageBase64.length > 0
    && record.imageBase64.length <= Math.ceil(PWA_FILE_CACHE_MAX_BYTES * 1.4);
}

function approxFileBytes(entry: Pick<CachedFileEntry, "content" | "imageBase64" | "size">): number {
  return entry.content?.length ?? entry.imageBase64?.length ?? entry.size;
}

class HotFileLru {
  private readonly items = new Map<string, { endpoint: string; entry: CachedFileEntry; bytes: number }>();
  private totalBytes = 0;

  private keyOf(endpoint: string, path: string): string {
    return `${endpoint}\0${path}`;
  }

  get(endpoint: string, path: string, expectedMtimeMs: number, expectedSize: number, nowMs: number): CachedFileEntry | undefined {
    const key = this.keyOf(endpoint, path);
    const hit = this.items.get(key);
    if (!hit) return undefined;
    if (nowMs - hit.entry.savedAt > PWA_FILE_CACHE_TTL_MS || hit.entry.mtimeMs !== expectedMtimeMs || hit.entry.size !== expectedSize) {
      this.totalBytes -= hit.bytes;
      this.items.delete(key);
      return undefined;
    }
    this.items.delete(key);
    this.items.set(key, hit);
    return hit.entry;
  }

  set(endpoint: string, entry: CachedFileEntry): void {
    const key = this.keyOf(endpoint, entry.path);
    const bytes = approxFileBytes(entry);
    const existing = this.items.get(key);
    if (existing) {
      this.totalBytes -= existing.bytes;
      this.items.delete(key);
    }
    this.items.set(key, { endpoint, entry, bytes });
    this.totalBytes += bytes;
    while (this.items.size > HOT_FILE_CACHE_MAX_ENTRIES || this.totalBytes > HOT_FILE_CACHE_MAX_TOTAL_BYTES) {
      const oldestKey = this.items.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.items.get(oldestKey)!;
      this.totalBytes -= oldest.bytes;
      this.items.delete(oldestKey);
    }
  }

  deleteEndpoint(endpoint: string): void {
    for (const [key, value] of this.items) {
      if (value.endpoint === endpoint) {
        this.totalBytes -= value.bytes;
        this.items.delete(key);
      }
    }
  }
}

const noopPwaDataCache: PwaDataCache = {
  enabled: false,
  async loadChatLog() { return undefined; },
  async saveChatLog() {},
  async deleteChatLog() {},
  async loadFile() { return undefined; },
  async saveFile() {},
  async clearEndpoint() {},
};

/** テスト用のインメモリ実装（IndexedDB 版と同じ TTL・件数上限・mtime/size 照合を行う）。 */
export function createMemoryPwaDataCache(now: () => number = () => Date.now()): PwaDataCache {
  const chats = new Map<string, StoredChatLogRecord>();
  const files = new Map<string, StoredFileRecord>();

  const chatMapKey = (endpoint: string, key: string) => `${endpoint}\0${key}`;
  const fileMapKey = (endpoint: string, path: string) => `${endpoint}\0${path}`;

  function pruneMap<T extends { endpoint: string; savedAt: number }>(
    store: Map<string, T>,
    endpoint: string,
    limit: number,
  ): void {
    const entries: [string, T][] = [];
    for (const pair of store.entries()) {
      if (pair[1].endpoint === endpoint) entries.push(pair);
    }
    if (entries.length <= limit) return;
    entries.sort((a, b) => a[1].savedAt - b[1].savedAt);
    for (const [k] of entries.slice(0, entries.length - limit)) store.delete(k);
  }

  return {
    enabled: true,
    async loadChatLog(endpoint, key) {
      if (!validEndpoint(endpoint) || !key) return undefined;
      const mapKey = chatMapKey(endpoint, key);
      const record = chats.get(mapKey);
      if (!record) return undefined;
      if (record.schemaVersion !== PWA_CACHE_SCHEMA_VERSION || now() - record.savedAt > PWA_CHAT_LOG_TTL_MS) {
        chats.delete(mapKey);
        return undefined;
      }
      return {
        rows: record.rows.slice(),
        checkpoint: record.checkpoint,
        hasMoreHost: record.hasMoreHost,
        savedAt: record.savedAt,
      };
    },
    async saveChatLog(endpoint, key, record) {
      if (!validEndpoint(endpoint) || !key) return;
      const rows = sanitizeChatRowsForCache(record.rows);
      if (rows.length === 0) return;
      chats.set(chatMapKey(endpoint, key), {
        endpoint,
        key,
        schemaVersion: PWA_CACHE_SCHEMA_VERSION,
        rows,
        checkpoint: record.checkpoint,
        hasMoreHost: record.hasMoreHost,
        savedAt: now(),
      });
      pruneMap(chats, endpoint, PWA_CHAT_LOG_MAX_CONVERSATIONS);
    },
    async deleteChatLog(endpoint, key) {
      if (!validEndpoint(endpoint) || !key) return;
      chats.delete(chatMapKey(endpoint, key));
    },
    async loadFile(endpoint, path, expectedMtimeMs, expectedSize) {
      if (!validEndpoint(endpoint) || !path) return undefined;
      const mapKey = fileMapKey(endpoint, path);
      const record = files.get(mapKey);
      if (!record) return undefined;
      if (record.schemaVersion !== PWA_CACHE_SCHEMA_VERSION || now() - record.savedAt > PWA_FILE_CACHE_TTL_MS) {
        files.delete(mapKey);
        return undefined;
      }
      if (record.mtimeMs !== expectedMtimeMs || record.size !== expectedSize) return undefined;
      const { endpoint: _ep, schemaVersion: _v, ...entry } = record;
      return { ...entry };
    },
    async saveFile(endpoint, record) {
      if (!validEndpoint(endpoint) || !record.path || !isCacheableFileRecord(record)) return;
      files.set(fileMapKey(endpoint, record.path), {
        ...record,
        endpoint,
        schemaVersion: PWA_CACHE_SCHEMA_VERSION,
        savedAt: now(),
      });
      pruneMap(files, endpoint, PWA_FILE_CACHE_MAX_ENTRIES);
    },
    async clearEndpoint(endpoint) {
      if (!validEndpoint(endpoint)) return;
      for (const [k, v] of chats) if (v.endpoint === endpoint) chats.delete(k);
      for (const [k, v] of files) if (v.endpoint === endpoint) files.delete(k);
    },
  };
}

let sharedCache: PwaDataCache | undefined;

export function createPwaDataCache(now: () => number = () => Date.now()): PwaDataCache {
  if (typeof indexedDB === "undefined") return noopPwaDataCache;
  let opening: Promise<IDBDatabase> | undefined;
  const hotFiles = new HotFileLru();

  function database(): Promise<IDBDatabase> {
    if (opening) return opening;
    opening = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(PWA_CACHE_DB_NAME, PWA_CACHE_SCHEMA_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        const tx = request.transaction;
        const ensureStore = (name: "chatLogs" | "files", secondKey: "key" | "path") => {
          const store = db.objectStoreNames.contains(name)
            ? tx?.objectStore(name)
            : db.createObjectStore(name, { keyPath: ["endpoint", secondKey] });
          if (!store) return;
          if (!store.indexNames.contains("endpoint")) store.createIndex("endpoint", "endpoint");
          if (!store.indexNames.contains("endpoint_savedAt")) {
            store.createIndex("endpoint_savedAt", ["endpoint", "savedAt"]);
          }
        };
        ensureStore("chatLogs", "key");
        ensureStore("files", "path");
      };
      request.onsuccess = () => {
        request.result.onversionchange = () => {
          request.result.close();
          opening = undefined;
        };
        resolve(request.result);
      };
      request.onerror = () => reject(request.error);
    }).catch(error => {
      opening = undefined;
      throw error;
    });
    return opening;
  }

  /**
   * 値本体を一切読み出さず、件数カウント＋キー専用カーソルで古い順に超過分だけ削除する。
   */
  function pruneStore(store: IDBObjectStore, endpoint: string, limit: number): void {
    const countReq = store.index("endpoint").count(endpoint);
    countReq.onsuccess = () => {
      let excess = (countReq.result ?? 0) - limit;
      if (excess <= 0) return;
      if (store.indexNames.contains("endpoint_savedAt") && typeof IDBKeyRange !== "undefined") {
        const range = IDBKeyRange.bound([endpoint, -Infinity], [endpoint, Infinity]);
        const cursorReq = store.index("endpoint_savedAt").openKeyCursor(range, "next");
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (!cursor || excess <= 0) return;
          store.delete(cursor.primaryKey);
          excess -= 1;
          if (excess > 0) cursor.continue();
        };
        return;
      }
      const fallbackReq = store.index("endpoint").openKeyCursor(endpoint);
      fallbackReq.onsuccess = () => {
        const cursor = fallbackReq.result;
        if (!cursor || excess <= 0) return;
        store.delete(cursor.primaryKey);
        excess -= 1;
        if (excess > 0) cursor.continue();
      };
    };
  }

  return {
    enabled: true,
    async loadChatLog(endpoint, key) {
      if (!validEndpoint(endpoint) || !key) return undefined;
      try {
        const db = await database();
        const record = await new Promise<StoredChatLogRecord | undefined>((resolve, reject) => {
          const req = db.transaction("chatLogs").objectStore("chatLogs").get([endpoint, key]);
          req.onsuccess = () => resolve(req.result as StoredChatLogRecord | undefined);
          req.onerror = () => reject(req.error);
        });
        if (!record) return undefined;
        if (record.schemaVersion !== PWA_CACHE_SCHEMA_VERSION || now() - record.savedAt > PWA_CHAT_LOG_TTL_MS) {
          void this.deleteChatLog(endpoint, key);
          return undefined;
        }
        return {
          rows: Array.isArray(record.rows) ? record.rows : [],
          checkpoint: record.checkpoint,
          hasMoreHost: Boolean(record.hasMoreHost),
          savedAt: record.savedAt,
        };
      } catch {
        return undefined;
      }
    },
    async saveChatLog(endpoint, key, record) {
      if (!validEndpoint(endpoint) || !key) return;
      const rows = sanitizeChatRowsForCache(record.rows);
      if (rows.length === 0) return;
      try {
        const db = await database();
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction("chatLogs", "readwrite");
          const store = tx.objectStore("chatLogs");
          const stored: StoredChatLogRecord = {
            endpoint,
            key,
            schemaVersion: PWA_CACHE_SCHEMA_VERSION,
            rows,
            checkpoint: record.checkpoint,
            hasMoreHost: record.hasMoreHost,
            savedAt: now(),
          };
          store.put(stored);
          pruneStore(store, endpoint, PWA_CHAT_LOG_MAX_CONVERSATIONS);
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error);
          tx.onerror = () => reject(tx.error);
        });
      } catch {
        /* プライベートブラウズや容量上限時はキャッシュ保存を黙って諦める。 */
      }
    },
    async deleteChatLog(endpoint, key) {
      if (!validEndpoint(endpoint) || !key) return;
      try {
        const db = await database();
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction("chatLogs", "readwrite");
          tx.objectStore("chatLogs").delete([endpoint, key]);
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error);
          tx.onerror = () => reject(tx.error);
        });
      } catch { /* ignore */ }
    },
    async loadFile(endpoint, path, expectedMtimeMs, expectedSize) {
      if (!validEndpoint(endpoint) || !path) return undefined;
      const nowMs = now();
      const hot = hotFiles.get(endpoint, path, expectedMtimeMs, expectedSize, nowMs);
      if (hot) return hot;
      try {
        const db = await database();
        const record = await new Promise<StoredFileRecord | undefined>((resolve, reject) => {
          const req = db.transaction("files").objectStore("files").get([endpoint, path]);
          req.onsuccess = () => resolve(req.result as StoredFileRecord | undefined);
          req.onerror = () => reject(req.error);
        });
        if (!record) return undefined;
        if (record.schemaVersion !== PWA_CACHE_SCHEMA_VERSION || nowMs - record.savedAt > PWA_FILE_CACHE_TTL_MS) {
          const delTx = db.transaction("files", "readwrite");
          delTx.objectStore("files").delete([endpoint, path]);
          return undefined;
        }
        if (record.mtimeMs !== expectedMtimeMs || record.size !== expectedSize) return undefined;
        const { endpoint: _ep, schemaVersion: _v, ...entry } = record;
        hotFiles.set(endpoint, entry);
        return entry;
      } catch {
        return undefined;
      }
    },
    async saveFile(endpoint, record) {
      if (!validEndpoint(endpoint) || !record.path || !isCacheableFileRecord(record)) return;
      const savedAt = now();
      hotFiles.set(endpoint, { ...record, savedAt });
      try {
        const db = await database();
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction("files", "readwrite");
          const store = tx.objectStore("files");
          const stored: StoredFileRecord = {
            ...record,
            endpoint,
            schemaVersion: PWA_CACHE_SCHEMA_VERSION,
            savedAt,
          };
          store.put(stored);
          pruneStore(store, endpoint, PWA_FILE_CACHE_MAX_ENTRIES);
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error);
          tx.onerror = () => reject(tx.error);
        });
      } catch {
        /* ignore */
      }
    },
    async clearEndpoint(endpoint) {
      if (!validEndpoint(endpoint)) return;
      hotFiles.deleteEndpoint(endpoint);
      try {
        const db = await database();
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(["chatLogs", "files"], "readwrite");
          for (const storeName of ["chatLogs", "files"] as const) {
            const store = tx.objectStore(storeName);
            const cursorReq = store.index("endpoint").openKeyCursor(endpoint);
            cursorReq.onsuccess = () => {
              const cursor = cursorReq.result;
              if (!cursor) return;
              store.delete(cursor.primaryKey);
              cursor.continue();
            };
          }
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error);
          tx.onerror = () => reject(tx.error);
        });
      } catch { /* ignore */ }
    },
  };
}

export function getSharedPwaDataCache(): PwaDataCache {
  sharedCache ??= createPwaDataCache();
  return sharedCache;
}
