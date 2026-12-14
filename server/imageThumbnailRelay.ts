import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DEFAULT_SIPS_PATH = "/usr/bin/sips";
const DEFAULT_SIPS_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_CACHE_ENTRIES = 256;
const DEFAULT_MAX_CONCURRENCY = 4;
const MAX_CACHEABLE_BASE64_LENGTH = 1_000_000;
const SIPS_MAX_BUFFER = 1024 * 1024;
const HEIC_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "mif1", "msf1"]);

export interface ImageThumbnailRelayOptions {
  convertHeicToPng?: (base64: string) => Promise<string | undefined>;
  maxCacheEntries?: number;
  maxConcurrency?: number;
}

export interface ImageThumbnailRelay {
  transformEngineLine: (line: string, signal?: AbortSignal) => Promise<string>;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isHeicBase64(base64: string): boolean {
  if (typeof base64 !== "string" || base64.length < 16) return false;
  const prefix = base64.slice(0, 16);
  if (!/^[A-Za-z0-9+/]{16}$/.test(prefix)) return false;
  const bytes = Buffer.from(prefix, "base64");
  if (bytes.length < 12) return false;
  if (bytes.subarray(4, 8).toString("ascii") !== "ftyp") return false;
  return HEIC_BRANDS.has(bytes.subarray(8, 12).toString("ascii"));
}

export function createSipsHeicConverter(
  sipsPath = DEFAULT_SIPS_PATH,
  timeoutMs = DEFAULT_SIPS_TIMEOUT_MS,
): (input: string | Buffer) => Promise<string | undefined> {
  return async (input: string | Buffer): Promise<string | undefined> => {
    if (sipsPath === DEFAULT_SIPS_PATH && process.platform !== "darwin") return undefined;
    const bytes = typeof input === "string" ? Buffer.from(input, "base64") : input;
    if (!bytes.length) return undefined;
    let dir: string | undefined;
    let inPath: string | undefined;
    let outPath: string | undefined;
    try {
      dir = await mkdtemp(join(tmpdir(), "tailii-heic-"));
      inPath = join(dir, "input.heic");
      outPath = join(dir, "output.png");
      await writeFile(inPath, bytes, { mode: 0o600, flag: "wx" });
      await execFileAsync(sipsPath, ["-s", "format", "png", inPath, "--out", outPath], {
        timeout: timeoutMs,
        maxBuffer: SIPS_MAX_BUFFER,
      });
      const png = await readFile(outPath);
      return png.length ? png.toString("base64") : undefined;
    } catch {
      return undefined;
    } finally {
      if (inPath) await unlink(inPath).catch(() => {});
      if (outPath) await unlink(outPath).catch(() => {});
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  };
}

export function createSipsFileThumbnailer(
  sipsPath = DEFAULT_SIPS_PATH,
  timeoutMs = DEFAULT_SIPS_TIMEOUT_MS,
): (filePath: string) => Promise<string | undefined> {
  return async (filePath: string): Promise<string | undefined> => {
    if (!filePath || (sipsPath === DEFAULT_SIPS_PATH && process.platform !== "darwin")) return undefined;
    let dir: string | undefined;
    let outPath: string | undefined;
    try {
      dir = await mkdtemp(join(tmpdir(), "tailii-thumb-"));
      outPath = join(dir, "thumb.png");
      await execFileAsync(sipsPath, ["-s", "format", "png", "-Z", "256", filePath, "--out", outPath], {
        timeout: timeoutMs,
        maxBuffer: SIPS_MAX_BUFFER,
      });
      const png = await readFile(outPath);
      return png.length ? png.toString("base64") : undefined;
    } catch {
      return undefined;
    } finally {
      if (outPath) await unlink(outPath).catch(() => {});
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  };
}

function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.resolve(undefined);
  return new Promise<T | undefined>((resolve) => {
    const onAbort = () => resolve(undefined);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      () => {
        signal.removeEventListener("abort", onAbort);
        resolve(undefined);
      },
    );
  });
}

export function createImageThumbnailRelay(options: ImageThumbnailRelayOptions = {}): ImageThumbnailRelay {
  const convertHeicToPng = options.convertHeicToPng ?? createSipsHeicConverter();
  const maxCacheEntries = Math.max(0, Math.floor(options.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES));
  const maxConcurrency = Math.max(1, Math.floor(options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY));
  const cache = new Map<string, string>();
  const inFlight = new Map<string, Promise<string | undefined>>();
  let activeConversions = 0;
  const waitQueue: Array<() => void> = [];

  async function withSlot<T>(task: () => Promise<T>): Promise<T> {
    if (activeConversions >= maxConcurrency) {
      await new Promise<void>((resolve) => waitQueue.push(resolve));
    }
    activeConversions++;
    try {
      return await task();
    } finally {
      activeConversions--;
      waitQueue.shift()?.();
    }
  }

  function cacheGet(key: string): string | undefined {
    const hit = cache.get(key);
    if (hit === undefined) return undefined;
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }

  function cacheSet(key: string, value: string): void {
    if (maxCacheEntries <= 0 || value.length > MAX_CACHEABLE_BASE64_LENGTH) return;
    cache.delete(key);
    cache.set(key, value);
    while (cache.size > maxCacheEntries) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }

  function convertBase64(base64: string, signal?: AbortSignal): Promise<string | undefined> {
    if (signal?.aborted) return Promise.resolve(undefined);
    const key = createHash("sha256").update(base64).digest("hex");
    const cached = cacheGet(key);
    if (cached !== undefined) return Promise.resolve(cached);

    let pending = inFlight.get(key);
    if (!pending) {
      pending = withSlot(async () => {
        try {
          const converted = await convertHeicToPng(base64);
          if (typeof converted === "string" && converted.length > 0) {
            cacheSet(key, converted);
            return converted;
          }
          return undefined;
        } catch {
          return undefined;
        }
      }).finally(() => {
        if (inFlight.get(key) === pending) inFlight.delete(key);
      });
      inFlight.set(key, pending);
    }
    return raceAbort(pending, signal);
  }

  async function transformImagesArray(
    images: unknown[],
    signal?: AbortSignal,
  ): Promise<{ changed: boolean; images: unknown[] }> {
    let changed = false;
    const next = images.slice();
    const indices: number[] = [];
    for (let i = 0; i < images.length; i++) {
      const entry = images[i];
      if (record(entry) && typeof entry.thumbnail === "string" && isHeicBase64(entry.thumbnail)) {
        indices.push(i);
      }
    }
    if (!indices.length) return { changed: false, images };

    let cursor = 0;
    const workerCount = Math.min(maxConcurrency, indices.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
      while (cursor < indices.length && !signal?.aborted) {
        const idx = indices[cursor++]!;
        const entry = images[idx] as Record<string, unknown>;
        const png = await convertBase64(entry.thumbnail as string, signal);
        if (signal?.aborted) return;
        if (png) {
          next[idx] = { ...entry, thumbnail: png };
          changed = true;
        }
      }
    }));
    return { changed, images: next };
  }

  async function transformHistoryLines(
    lines: unknown[],
    signal?: AbortSignal,
  ): Promise<{ changed: boolean; lines: unknown[] }> {
    const candidates: number[] = [];
    for (let i = 0; i < lines.length; i++) {
      const entry = lines[i];
      if (typeof entry === "string" && entry.includes('"image_available"')) {
        candidates.push(i);
      }
    }
    if (!candidates.length) return { changed: false, lines };

    let changed = false;
    const next = lines.slice();
    let cursor = 0;
    const workerCount = Math.min(maxConcurrency, candidates.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
      while (cursor < candidates.length && !signal?.aborted) {
        const idx = candidates[cursor++]!;
        const raw = lines[idx] as string;
        let parsed: unknown;
        try {
          parsed = JSON.parse(raw);
        } catch {
          continue;
        }
        if (
          !record(parsed)
          || parsed.type !== "image_available"
          || typeof parsed.thumbnail !== "string"
          || !isHeicBase64(parsed.thumbnail)
        ) {
          continue;
        }
        const png = await convertBase64(parsed.thumbnail, signal);
        if (signal?.aborted) return;
        if (png) {
          next[idx] = JSON.stringify({ ...parsed, thumbnail: png });
          changed = true;
        }
      }
    }));
    return { changed, lines: next };
  }

  async function transformEngineLine(line: string, signal?: AbortSignal): Promise<string> {
    if (
      !line
      || signal?.aborted
      || (
        !line.includes('"image_available"')
        && !line.includes('"file_read_response"')
        && !line.includes('"history_page_response"')
        && !line.includes('"api_delegate_result"')
        && !line.includes('"api_delegate_job_status"')
        && !line.includes('"api_delegate_job_response"')
      )
    ) {
      return line;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return line;
    }
    if (!record(parsed) || typeof parsed.type !== "string") return line;

    try {
      switch (parsed.type) {
        case "image_available": {
          if (typeof parsed.thumbnail !== "string" || !isHeicBase64(parsed.thumbnail)) return line;
          const png = await convertBase64(parsed.thumbnail, signal);
          if (signal?.aborted || !png) return line;
          return JSON.stringify({ ...parsed, thumbnail: png });
        }
        case "history_page_response": {
          if (!Array.isArray(parsed.lines)) return line;
          const result = await transformHistoryLines(parsed.lines, signal);
          if (signal?.aborted || !result.changed) return line;
          return JSON.stringify({ ...parsed, lines: result.lines });
        }
        case "file_read_response": {
          if (parsed.kind !== "image" || typeof parsed.imageBase64 !== "string" || !isHeicBase64(parsed.imageBase64)) {
            return line;
          }
          const png = await convertBase64(parsed.imageBase64, signal);
          if (signal?.aborted || !png) return line;
          return JSON.stringify({ ...parsed, imageBase64: png, imageFormat: "png" });
        }
        case "api_delegate_result":
        case "api_delegate_job_status":
        case "api_delegate_job_response": {
          let changed = false;
          const next: Record<string, unknown> = { ...parsed };
          if (Array.isArray(parsed.images)) {
            const top = await transformImagesArray(parsed.images, signal);
            if (signal?.aborted) return line;
            if (top.changed) {
              next.images = top.images;
              changed = true;
            }
          }
          if (record(parsed.result) && Array.isArray(parsed.result.images)) {
            const nested = await transformImagesArray(parsed.result.images, signal);
            if (signal?.aborted) return line;
            if (nested.changed) {
              next.result = { ...parsed.result, images: nested.images };
              changed = true;
            }
          }
          return changed ? JSON.stringify(next) : line;
        }
        default:
          return line;
      }
    } catch {
      return line;
    }
  }

  return { transformEngineLine };
}
