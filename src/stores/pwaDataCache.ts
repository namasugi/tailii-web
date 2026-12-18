import type { ChatRow } from "../domain/chatTimeline";

export const PWA_CACHE_DB_NAME = "tailii-web-cache";
/**
 * 3: 記録に概算バイト数を持たせ、合計サイズの上限で追い出す（版 2 以前の記録は移行時に捨てる）。
 * 4: フラット形式の tool_activity（TodoWrite 等）と整形済みピア行を含めて取り直すため、版 3 以前の会話ログキャッシュを破棄する。
 */
export const PWA_CACHE_SCHEMA_VERSION = 4;
export const PWA_CHAT_LOG_TTL_MS = 3 * 24 * 60 * 60 * 1000;
export const PWA_CHAT_LOG_MAX_ROWS = 300;
export const PWA_CHAT_LOG_MAX_CONVERSATIONS = 50;
/** 会話ログの合計サイズの上限（全 endpoint の合計）。ファイルと別枠にし、ファイルを多く見ても会話ログが追い出されないようにする。 */
export const PWA_CHAT_LOG_MAX_TOTAL_BYTES = 50 * 1024 * 1024;
export const PWA_FILE_CACHE_TTL_MS = 3 * 24 * 60 * 60 * 1000;
export const PWA_FILE_CACHE_MAX_BYTES = 1_048_576;
export const PWA_FILE_CACHE_MAX_ENTRIES = 60;
/** ファイルの合計サイズの上限（全 endpoint の合計）。 */
export const PWA_FILE_CACHE_MAX_TOTAL_BYTES = 50 * 1024 * 1024;
const HOT_FILE_CACHE_MAX_ENTRIES = 16;
const HOT_FILE_CACHE_MAX_TOTAL_BYTES = 4 * 1024 * 1024;
/** 期限切れ掃除は最初の読み込みとトランザクションを取り合わないよう、起動から少し置いて走らせる。 */
const EXPIRED_PURGE_DELAY_MS = 3000;
/** DB を開くのを待つ上限。超えたらキャッシュ無しとして進め、会話やファイルの表示を止めない。 */
const DB_OPEN_TIMEOUT_MS = 2000;

/** 合計サイズの上限（テストでは小さな値を注入する）。 */
export interface PwaDataCacheLimits {
  chatLogMaxTotalBytes: number;
  fileMaxTotalBytes: number;
}

function resolveLimits(limits: Partial<PwaDataCacheLimits>): PwaDataCacheLimits {
  return {
    chatLogMaxTotalBytes: limits.chatLogMaxTotalBytes ?? PWA_CHAT_LOG_MAX_TOTAL_BYTES,
    fileMaxTotalBytes: limits.fileMaxTotalBytes ?? PWA_FILE_CACHE_MAX_TOTAL_BYTES,
  };
}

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
  /**
   * 会話を開いたときに、記録の時刻だけを今へ進める（最近使ったものとして期限と追い出しの順を後ろへ回す）。
   * 中身は書き換えない。記録が無い・期限切れなら何もしない。
   */
  touchChatLog(endpoint: string, key: string): Promise<void>;
  loadFile(endpoint: string, path: string, expectedMtimeMs: number, expectedSize: number): Promise<CachedFileEntry | undefined>;
  saveFile(endpoint: string, record: Omit<CachedFileEntry, "savedAt">): Promise<void>;
  clearEndpoint(endpoint: string): Promise<void>;
}

type StoredChatLogRecord = CachedChatLog & {
  endpoint: string;
  key: string;
  schemaVersion: number;
  /** 保存時の概算バイト数（合計サイズの上限判定に使う）。 */
  bytes: number;
};

type StoredFileRecord = CachedFileEntry & {
  endpoint: string;
  schemaVersion: number;
  bytes: number;
};

/** Latin-1 に収まらない文字を 1 つでも含むか（含めば文字列全体が UTF-16 で書かれる）。 */
const NON_LATIN1 = /[^\u0000-\u00ff]/;
/** 1 件ごとの鍵・版・時刻などの固定分の見込み。 */
const RECORD_OVERHEAD_BYTES = 64;

/**
 * 文字列の概算バイト数。IndexedDB の構造化複製は文字列を Latin-1（1 文字 1 バイト）か
 * UTF-16（1 文字 2 バイト）で書くので、日本語を含む文字列は長さの 2 倍で数える。
 */
function approxStringBytes(value: string): number {
  return NON_LATIN1.test(value) ? value.length * 2 : value.length;
}

/** 値を再帰的にたどり、文字列を主に数える軽い概算（JSON 文字列化はしない）。 */
function approxValueBytes(value: unknown, depth = 0): number {
  if (typeof value === "string") return approxStringBytes(value);
  if (typeof value === "number") return 8;
  if (value === null || value === undefined || typeof value === "boolean") return 1;
  if (typeof value !== "object" || depth > 8) return 0;
  let total = 0;
  if (Array.isArray(value)) {
    for (const item of value) total += approxValueBytes(item, depth + 1);
    return total;
  }
  for (const [name, item] of Object.entries(value)) total += name.length + approxValueBytes(item, depth + 1);
  return total;
}

/**
 * 行ごとの概算を覚えておく。ChatTimeline は行を書き換えず差し替えるので、応答中に 500 ms
 * 間隔で保存が走っても、数え直すのは変わった行だけで済む。
 */
const rowBytesMemo = new WeakMap<ChatRow, number>();

function approxChatRowsBytes(rows: readonly ChatRow[]): number {
  let total = 0;
  for (const row of rows) {
    let bytes = rowBytesMemo.get(row);
    if (bytes === undefined) {
      bytes = approxValueBytes(row);
      rowBytesMemo.set(row, bytes);
    }
    total += bytes;
  }
  return total;
}

function approxChatLogRecordBytes(key: string, rows: readonly ChatRow[]): number {
  return RECORD_OVERHEAD_BYTES + approxStringBytes(key) + approxChatRowsBytes(rows);
}

function approxFileRecordBytes(record: Omit<CachedFileEntry, "savedAt">): number {
  return RECORD_OVERHEAD_BYTES
    + approxStringBytes(record.path)
    + (record.content === undefined ? 0 : approxStringBytes(record.content))
    + (record.imageBase64?.length ?? 0);
}

/**
 * 古い順に並べた記録から、合計が上限に収まるまで消すものを選ぶ。`kept`（いま保存した 1 件）は
 * 消さないが合計には数える。IndexedDB 版とインメモリ版で同じ選び方をするため共有する。
 */
function selectOverLimit<K>(
  oldestFirst: readonly { key: K; bytes: number }[],
  limit: number,
  kept: (key: K) => boolean,
): K[] {
  let total = 0;
  for (const entry of oldestFirst) total += entry.bytes;
  const victims: K[] = [];
  for (const entry of oldestFirst) {
    if (total <= limit) break;
    if (kept(entry.key)) continue;
    victims.push(entry.key);
    total -= entry.bytes;
  }
  return victims;
}

function validEndpoint(endpoint: string): boolean {
  return Boolean(endpoint && endpoint !== "demo");
}

/** 確定済みの会話行だけを末尾から上限件数まで抽出する（配信中の未確定テキストは保存しない）。 */
export function sanitizeChatRowsForCache(rows: readonly ChatRow[]): ChatRow[] {
  const finalized = rows.filter(row => row.kind !== "text" || (row.eof && (row.text.length > 0 || row.peer !== undefined)));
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
    if (row.kind === "text" && (!row.eof || (!row.text && !row.peer))) continue;
    finalizedCount += 1;
    last = row;
  }
  if (!last || finalizedCount === 0) return undefined;
  const tailMeta = last.kind === "text"
    ? `${last.id}:${last.text.length}:${last.peer?.kind ?? ""}`
    : last.kind === "tool"
      ? `${last.id}:${last.tool.command?.length ?? 0}:${last.tool.diff?.newString?.length ?? 0}:${last.tool.addedLines ?? 0}:${last.tool.removedLines ?? 0}:${last.tool.todos?.map(todo => todo.status[0] ?? "").join("") ?? ""}:${last.tool.denial ?? ""}`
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
  async touchChatLog() {},
  async loadFile() { return undefined; },
  async saveFile() {},
  async clearEndpoint() {},
};

/** インメモリ版だけが持つ口（IndexedDB 版は作った時点から少し置いて自分で掃除する）。 */
export interface MemoryPwaDataCache extends PwaDataCache {
  /** 期限切れの記録を全 endpoint から消す（IndexedDB 版の起動時の掃除に当たる）。 */
  purgeExpired(): Promise<void>;
}

/** テスト用のインメモリ実装（IndexedDB 版と同じ TTL・件数上限・合計サイズ上限・mtime/size 照合を行う）。 */
export function createMemoryPwaDataCache(
  now: () => number = () => Date.now(),
  limitOverrides: Partial<PwaDataCacheLimits> = {},
): MemoryPwaDataCache {
  const limits = resolveLimits(limitOverrides);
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

  /** 全 endpoint の合計が上限を超えていれば、savedAt の古い順に消す（keptKey は消さない）。 */
  function evictMapOverLimit<T extends { savedAt: number; bytes: number }>(
    store: Map<string, T>,
    limit: number,
    keptKey: string,
  ): void {
    const entries = [...store.entries()]
      .map(([key, record]) => ({ key, bytes: record.bytes, savedAt: record.savedAt }))
      .sort((a, b) => a.savedAt - b.savedAt || a.bytes - b.bytes);
    for (const key of selectOverLimit(entries, limit, key => key === keptKey)) store.delete(key);
  }

  return {
    async purgeExpired() {
      const nowMs = now();
      for (const [k, v] of chats) if (nowMs - v.savedAt > PWA_CHAT_LOG_TTL_MS) chats.delete(k);
      for (const [k, v] of files) if (nowMs - v.savedAt > PWA_FILE_CACHE_TTL_MS) files.delete(k);
    },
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
      const mapKey = chatMapKey(endpoint, key);
      const bytes = approxChatLogRecordBytes(key, rows);
      if (bytes > limits.chatLogMaxTotalBytes) {
        // 1 件で上限を超えるものは置かない。前回の記録も消す（IndexedDB 版の理由を参照）。
        chats.delete(mapKey);
        return;
      }
      chats.set(mapKey, {
        endpoint,
        key,
        schemaVersion: PWA_CACHE_SCHEMA_VERSION,
        rows,
        checkpoint: record.checkpoint,
        hasMoreHost: record.hasMoreHost,
        savedAt: now(),
        bytes,
      });
      pruneMap(chats, endpoint, PWA_CHAT_LOG_MAX_CONVERSATIONS);
      evictMapOverLimit(chats, limits.chatLogMaxTotalBytes, mapKey);
    },
    async deleteChatLog(endpoint, key) {
      if (!validEndpoint(endpoint) || !key) return;
      chats.delete(chatMapKey(endpoint, key));
    },
    async touchChatLog(endpoint, key) {
      if (!validEndpoint(endpoint) || !key) return;
      const record = chats.get(chatMapKey(endpoint, key));
      const nowMs = now();
      if (!record || record.schemaVersion !== PWA_CACHE_SCHEMA_VERSION || nowMs - record.savedAt > PWA_CHAT_LOG_TTL_MS) return;
      record.savedAt = nowMs;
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
      const { endpoint: _ep, schemaVersion: _v, bytes: _b, ...entry } = record;
      return { ...entry };
    },
    async saveFile(endpoint, record) {
      if (!validEndpoint(endpoint) || !record.path || !isCacheableFileRecord(record)) return;
      const mapKey = fileMapKey(endpoint, record.path);
      const bytes = approxFileRecordBytes(record);
      if (bytes > limits.fileMaxTotalBytes) {
        files.delete(mapKey);
        return;
      }
      files.set(mapKey, {
        ...record,
        endpoint,
        schemaVersion: PWA_CACHE_SCHEMA_VERSION,
        savedAt: now(),
        bytes,
      });
      pruneMap(files, endpoint, PWA_FILE_CACHE_MAX_ENTRIES);
      evictMapOverLimit(files, limits.fileMaxTotalBytes, mapKey);
    },
    async clearEndpoint(endpoint) {
      if (!validEndpoint(endpoint)) return;
      for (const [k, v] of chats) if (v.endpoint === endpoint) chats.delete(k);
      for (const [k, v] of files) if (v.endpoint === endpoint) files.delete(k);
    },
  };
}

let sharedCache: PwaDataCache | undefined;

type CacheStoreName = "chatLogs" | "files";

/** savedAt と概算バイト数を並べた索引（全 endpoint 横断。キーだけで合計と古い順が分かる）。 */
const SAVED_AT_BYTES_INDEX = "savedAt_bytes";

export function createPwaDataCache(
  now: () => number = () => Date.now(),
  limitOverrides: Partial<PwaDataCacheLimits> = {},
): PwaDataCache {
  if (typeof indexedDB === "undefined") return noopPwaDataCache;
  const limits = resolveLimits(limitOverrides);
  /** 開けている接続（版の変更を受けて閉じたら外す）。 */
  let connection: IDBDatabase | undefined;
  /** 開いている途中の要求。待ちを諦めた後も残し、遅れて開けたらその接続を使う。 */
  let opening: { done: Promise<IDBDatabase>; gaveUp: Promise<never> } | undefined;
  const hotFiles = new HotFileLru();

  /**
   * DB を開く。別のタブが古い版の接続を閉じずに持ち続けると、版の引き上げがいつまでも終わらない。
   * 会話やファイルの表示がこれを待つので、blocked か一定時間で諦めてキャッシュ無しとして進める。
   * 諦めた後は、同じ要求が開き終わるまで待たずにすぐ断り、開き終わればその接続を使う。
   */
  function database(): Promise<IDBDatabase> {
    if (connection) return Promise.resolve(connection);
    opening ??= openDatabase();
    return Promise.race([opening.done, opening.gaveUp]);
  }

  /**
   * 削除用。読み込みと保存は諦めてよいが、削除は利用者に「消した」と見せているので、諦めた後でも
   * 開けたら必ず実行する。まず database() を待ち、断られたときだけ開き終わりを待つ形にして、
   * ふつうの場合は呼んだ順（保存 → 削除など）にトランザクションが作られるのを保つ。
   */
  async function databaseForDelete(): Promise<IDBDatabase> {
    try {
      return await database();
    } catch (error) {
      const attempt = opening;
      if (!attempt) throw error;
      return attempt.done;
    }
  }

  function openDatabase(): { done: Promise<IDBDatabase>; gaveUp: Promise<never> } {
    let giveUp: (reason: Error) => void = () => {};
    const gaveUp = new Promise<never>((_, reject) => { giveUp = reject; });
    gaveUp.catch(() => {});
    const timer = setTimeout(() => giveUp(new Error("IndexedDB open timed out")), DB_OPEN_TIMEOUT_MS);
    const attempt = { done: undefined as unknown as Promise<IDBDatabase>, gaveUp };
    attempt.done = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(PWA_CACHE_DB_NAME, PWA_CACHE_SCHEMA_VERSION);
      // blocked は、ほかの接続への通知が済むまで来ないことがあるので、時間の上限と両方で諦める。
      request.onblocked = () => giveUp(new Error("IndexedDB open blocked"));
      request.onupgradeneeded = event => {
        const db = request.result;
        const tx = request.transaction;
        const ensureStore = (name: CacheStoreName, secondKey: "key" | "path") => {
          const existed = db.objectStoreNames.contains(name);
          const store = existed
            ? tx?.objectStore(name)
            : db.createObjectStore(name, { keyPath: ["endpoint", secondKey] });
          if (!store) return;
          // 版 3 以前の記録はフラット tool_activity 等が欠落しているため捨てる（ホストから取り直せる）。
          if (existed && event.oldVersion < PWA_CACHE_SCHEMA_VERSION) store.clear();
          if (!store.indexNames.contains("endpoint")) store.createIndex("endpoint", "endpoint");
          if (!store.indexNames.contains("endpoint_savedAt")) {
            store.createIndex("endpoint_savedAt", ["endpoint", "savedAt"]);
          }
          if (!store.indexNames.contains(SAVED_AT_BYTES_INDEX)) {
            store.createIndex(SAVED_AT_BYTES_INDEX, ["savedAt", "bytes"]);
          }
        };
        ensureStore("chatLogs", "key");
        ensureStore("files", "path");
      };
      request.onsuccess = () => {
        clearTimeout(timer);
        const db = request.result;
        const forget = () => {
          if (connection === db) connection = undefined;
          if (opening === attempt) opening = undefined;
        };
        db.onversionchange = () => {
          db.close();
          forget();
        };
        // ブラウザの都合で切られた接続（iOS の Safari で裏に回した後など）は持ち続けず、次の操作で開き直す。
        db.onclose = forget;
        connection = db;
        resolve(db);
      };
      request.onerror = () => {
        clearTimeout(timer);
        if (opening === attempt) opening = undefined;
        reject(request.error);
      };
    });
    attempt.done.catch(() => {});
    return attempt;
  }

  // 起動時（共有のキャッシュを作った時点）から少し置いて 1 度だけ期限切れを掃除する。
  // 一覧だけ見て閉じる使い方でも走るよう、DB がまだ開かれていなければ掃除のために開く。
  setTimeout(() => { void purgeExpired(); }, EXPIRED_PURGE_DELAY_MS);

  /**
   * 期限切れの記録を全 endpoint から消す（二度と開かない会話が残り続けないように）。
   * 値本体は読まない。失敗は黙って諦める。
   */
  async function purgeExpired(): Promise<void> {
    try {
      const db = await database();
      if (typeof IDBKeyRange === "undefined") return;
      const nowMs = now();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(["chatLogs", "files"], "readwrite");
        const targets: [CacheStoreName, number][] = [["chatLogs", PWA_CHAT_LOG_TTL_MS], ["files", PWA_FILE_CACHE_TTL_MS]];
        for (const [storeName, ttl] of targets) {
          const store = tx.objectStore(storeName);
          if (!store.indexNames.contains(SAVED_AT_BYTES_INDEX)) continue;
          // [savedAt, bytes] は配列の比較で [cutoff] より小さい ⇔ savedAt < cutoff ⇔ 期限切れ。
          const range = IDBKeyRange.upperBound([nowMs - ttl]);
          const cursorReq = store.index(SAVED_AT_BYTES_INDEX).openKeyCursor(range);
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
  }

  /**
   * 値本体を一切読み出さず、件数カウント＋キー専用カーソルで古い順に超過分だけ削除する。
   * 削除の要求を出し終えたら `done` を呼ぶ（続く要求は削除の後に処理される）。
   */
  function pruneStore(store: IDBObjectStore, endpoint: string, limit: number, done: () => void): void {
    const countReq = store.index("endpoint").count(endpoint);
    countReq.onsuccess = () => {
      let excess = (countReq.result ?? 0) - limit;
      if (excess <= 0) {
        done();
        return;
      }
      const cursorReq = store.indexNames.contains("endpoint_savedAt") && typeof IDBKeyRange !== "undefined"
        ? store.index("endpoint_savedAt").openKeyCursor(IDBKeyRange.bound([endpoint, -Infinity], [endpoint, Infinity]), "next")
        : store.index("endpoint").openKeyCursor(endpoint);
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (!cursor || excess <= 0) {
          done();
          return;
        }
        store.delete(cursor.primaryKey);
        excess -= 1;
        if (excess > 0) cursor.continue();
        else done();
      };
    };
  }

  /**
   * 全 endpoint の合計が上限を超えていれば、savedAt の古い順に上限へ収まるまで消す。
   * [savedAt, bytes] の索引をキー専用カーソルでたどるので、値本体は読み出さない。
   * いま保存した `keptKey` は消さない。
   */
  function evictStoreOverLimit(store: IDBObjectStore, limit: number, keptKey: [string, string]): void {
    if (!store.indexNames.contains(SAVED_AT_BYTES_INDEX)) return;
    const entries: { key: IDBValidKey; bytes: number }[] = [];
    const cursorReq = store.index(SAVED_AT_BYTES_INDEX).openKeyCursor(null, "next");
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (cursor) {
        const bytes = Array.isArray(cursor.key) ? Number(cursor.key[1]) : 0;
        entries.push({ key: cursor.primaryKey, bytes: Number.isFinite(bytes) ? bytes : 0 });
        cursor.continue();
        return;
      }
      const isKept = (key: IDBValidKey) => Array.isArray(key) && key[0] === keptKey[0] && key[1] === keptKey[1];
      for (const key of selectOverLimit(entries, limit, isKept)) store.delete(key);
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
      const bytes = approxChatLogRecordBytes(key, rows);
      try {
        const db = await database();
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction("chatLogs", "readwrite");
          const store = tx.objectStore("chatLogs");
          if (bytes > limits.chatLogMaxTotalBytes) {
            // 1 件で上限を超えるものは置かない（入れた瞬間にほかを全部追い出すだけになる）。
            // 前回の記録も消す。残すと、次に開いたとき画面で見ていたより古い時点の会話が
            // 一度出てから追いつく形になる。消せばホストから取り直すだけで済む。
            store.delete([endpoint, key]);
          } else {
            const stored: StoredChatLogRecord = {
              endpoint,
              key,
              schemaVersion: PWA_CACHE_SCHEMA_VERSION,
              rows,
              checkpoint: record.checkpoint,
              hasMoreHost: record.hasMoreHost,
              savedAt: now(),
              bytes,
            };
            store.put(stored);
            pruneStore(store, endpoint, PWA_CHAT_LOG_MAX_CONVERSATIONS, () => {
              evictStoreOverLimit(store, limits.chatLogMaxTotalBytes, [endpoint, key]);
            });
          }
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
        const db = await databaseForDelete();
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction("chatLogs", "readwrite");
          tx.objectStore("chatLogs").delete([endpoint, key]);
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error);
          tx.onerror = () => reject(tx.error);
        });
      } catch { /* ignore */ }
    },
    async touchChatLog(endpoint, key) {
      if (!validEndpoint(endpoint) || !key) return;
      try {
        const db = await database();
        await new Promise<void>((resolve, reject) => {
          // 読んでから書くまでを 1 つのトランザクションにし、別のタブが保存した新しい中身を
          // 古い中身で上書きしない。時刻のほかは読んだ記録のまま書き戻す。
          const tx = db.transaction("chatLogs", "readwrite");
          const store = tx.objectStore("chatLogs");
          const req = store.get([endpoint, key]);
          req.onsuccess = () => {
            const record = req.result as StoredChatLogRecord | undefined;
            const nowMs = now();
            if (!record || record.schemaVersion !== PWA_CACHE_SCHEMA_VERSION || nowMs - record.savedAt > PWA_CHAT_LOG_TTL_MS) return;
            store.put({ ...record, savedAt: nowMs });
          };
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
        const { endpoint: _ep, schemaVersion: _v, bytes: _b, ...entry } = record;
        hotFiles.set(endpoint, entry);
        return entry;
      } catch {
        return undefined;
      }
    },
    async saveFile(endpoint, record) {
      if (!validEndpoint(endpoint) || !record.path || !isCacheableFileRecord(record)) return;
      const savedAt = now();
      const bytes = approxFileRecordBytes(record);
      const tooLarge = bytes > limits.fileMaxTotalBytes;
      // 追い出しや期限切れで DB から消えたファイルがメモリ側に残っても、読むときに TTL と
      // mtime/size を照合するので、ホストの今の中身と違うものは返らない（4 MB で頭打ち）。
      if (!tooLarge) hotFiles.set(endpoint, { ...record, savedAt });
      try {
        const db = await database();
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction("files", "readwrite");
          const store = tx.objectStore("files");
          if (tooLarge) {
            // 1 件で上限を超えるものは置かない。前回の記録は mtime/size が合わず使われないので消す。
            store.delete([endpoint, record.path]);
          } else {
            const stored: StoredFileRecord = {
              ...record,
              endpoint,
              schemaVersion: PWA_CACHE_SCHEMA_VERSION,
              savedAt,
              bytes,
            };
            store.put(stored);
            pruneStore(store, endpoint, PWA_FILE_CACHE_MAX_ENTRIES, () => {
              evictStoreOverLimit(store, limits.fileMaxTotalBytes, [endpoint, record.path]);
            });
          }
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
        const db = await databaseForDelete();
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
