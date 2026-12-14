import { randomBytes } from "node:crypto";
import { open, realpath, stat, type FileHandle } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, extname, isAbsolute } from "node:path";
import { pipeline } from "node:stream/promises";

const MAX_MEDIA_BYTES = 512 * 1024 * 1024;
const TOKEN_TTL_MS = 4 * 60 * 60 * 1000;
const MAX_TOKENS = 256;
const STREAM_HIGH_WATER_MARK = 256 * 1024;

const MEDIA_MIME: Readonly<Record<string, string>> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".ogv": "video/ogg",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/opus",
  ".flac": "audio/flac",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".heic": "image/heic",
};

interface MediaTokenEntry {
  path: string;
  mime: string;
  size: number;
  name: string;
  createdAt: number;
}

export function mediaMimeForPath(path: string): string | undefined {
  const ext = extname(path).toLowerCase();
  return Object.hasOwn(MEDIA_MIME, ext) ? MEDIA_MIME[ext] : undefined;
}

export function parseByteRange(header: string | undefined, size: number): { start: number; end: number } | "invalid" | undefined {
  if (!header) return undefined;
  if (!Number.isSafeInteger(size) || size <= 0) return "invalid";
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return "invalid";
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return "invalid";
  if (!rawStart) {
    const suffix = Number.parseInt(rawEnd!, 10);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return "invalid";
    const start = Math.max(0, size - suffix);
    return { start, end: size - 1 };
  }
  const start = Number.parseInt(rawStart, 10);
  const end = rawEnd ? Math.min(size - 1, Number.parseInt(rawEnd, 10)) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= size || end < start) {
    return "invalid";
  }
  return { start, end };
}

function record(input: unknown): input is Record<string, unknown> {
  return input !== null && typeof input === "object" && !Array.isArray(input);
}

export function createMediaStreamRegistry() {
  const tokens = new Map<string, MediaTokenEntry>();

  function prune(now = Date.now()): void {
    for (const [token, entry] of tokens) {
      if (now - entry.createdAt >= TOKEN_TTL_MS) tokens.delete(token);
    }
    while (tokens.size > MAX_TOKENS) {
      const oldest = tokens.keys().next().value;
      if (oldest) tokens.delete(oldest);
      else break;
    }
  }

  async function mint(rawPath: string): Promise<{ token: string; entry: MediaTokenEntry }> {
    if (!rawPath || rawPath.includes("\0") || !isAbsolute(rawPath)) {
      throw new Error("絶対パスを指定してください。");
    }
    const resolved = await realpath(rawPath);
    const mime = mediaMimeForPath(resolved);
    if (!mime) {
      throw new Error("メディアまたは画像形式のファイルのみ配信できます。");
    }
    const info = await stat(resolved);
    if (!info.isFile()) throw new Error("ファイルではありません。");
    if (info.size > MAX_MEDIA_BYTES) throw new Error("ファイルサイズが上限（512MB）を超えています。");
    prune();
    const token = randomBytes(16).toString("hex");
    const entry: MediaTokenEntry = {
      path: resolved,
      mime,
      size: info.size,
      name: basename(resolved),
      createdAt: Date.now(),
    };
    tokens.set(token, entry);
    return { token, entry };
  }

  function createConnectionRelay({ sendLine, signal }: { sendLine: (line: string) => void | Promise<void>; signal: AbortSignal }) {
    const ownedTokens = new Set<string>();
    signal.addEventListener("abort", () => {
      for (const token of ownedTokens) tokens.delete(token);
      ownedTokens.clear();
    }, { once: true });

    function fromBrowser(line: string): boolean {
      let request: unknown;
      try { request = JSON.parse(line); } catch { return false; }
      if (!record(request) || request.type !== "web_media_token_request") return false;
      const { v, id, path } = request;
      if ((v !== 1 && v !== 2) || typeof id !== "string" || typeof path !== "string" || signal.aborted) return true;
      void mint(path).then(({ token, entry }) => {
        if (signal.aborted) {
          tokens.delete(token);
          return;
        }
        ownedTokens.add(token);
        return sendLine(JSON.stringify({
          type: "web_media_token_response",
          v, id, token,
          url: `/media/${token}`,
          mime: entry.mime,
          size: entry.size,
          name: entry.name,
        }));
      }, (error: unknown) => {
        if (signal.aborted) return;
        return sendLine(JSON.stringify({
          type: "error", v, id, code: "web_media_unavailable",
          message: error instanceof Error ? error.message : "メディアを準備できませんでした。",
        }));
      }).catch(() => {});
      return true;
    }
    return { fromBrowser };
  }

  async function handleHttpRequest(request: IncomingMessage, response: ServerResponse, pathname: string): Promise<boolean> {
    const match = /^\/media\/([0-9a-f]{32})$/.exec(pathname);
    if (!match) return false;
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { Allow: "GET, HEAD" }).end();
      return true;
    }
    const now = Date.now();
    const entry = tokens.get(match[1]!);
    if (!entry || now - entry.createdAt >= TOKEN_TTL_MS) {
      if (entry) tokens.delete(match[1]!);
      response.writeHead(404).end();
      return true;
    }
    let handle: FileHandle | undefined;
    let streamOwned = false;
    try {
      let size: number;
      try {
        handle = await open(entry.path, "r");
        const info = await handle.stat();
        if (!info.isFile()) {
          response.writeHead(404).end();
          return true;
        }
        if (info.size > MAX_MEDIA_BYTES) {
          response.writeHead(413).end();
          return true;
        }
        size = info.size;
        entry.size = size;
      } catch {
        if (!response.headersSent && !response.destroyed) response.writeHead(404).end();
        return true;
      }

      const range = parseByteRange(request.headers.range, size);
      if (range === "invalid") {
        response.writeHead(416, { "Content-Range": `bytes */${size}` }).end();
        return true;
      }
      const headers: Record<string, string | number> = {
        "Content-Type": entry.mime,
        "Accept-Ranges": "bytes",
        "Cache-Control": "private, no-store",
      };
      if (range) {
        headers["Content-Range"] = `bytes ${range.start}-${range.end}/${size}`;
        headers["Content-Length"] = range.end - range.start + 1;
        response.writeHead(206, headers);
        if (request.method === "HEAD") {
          response.end();
          return true;
        }
        const stream = handle.createReadStream({ start: range.start, end: range.end, highWaterMark: STREAM_HIGH_WATER_MARK });
        streamOwned = true;
        await pipeline(stream, response).catch(() => {});
        return true;
      }
      headers["Content-Length"] = size;
      response.writeHead(200, headers);
      if (request.method === "HEAD") {
        response.end();
        return true;
      }
      const stream = handle.createReadStream({ highWaterMark: STREAM_HIGH_WATER_MARK });
      streamOwned = true;
      await pipeline(stream, response).catch(() => {});
      return true;
    } finally {
      if (handle && !streamOwned) await handle.close().catch(() => {});
    }
  }

  return { createConnectionRelay, handleHttpRequest, mint, size: () => tokens.size };
}
