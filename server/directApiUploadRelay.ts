import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, opendir, realpath, unlink, type FileHandle } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const uploadDirectory = join(homedir(), ".tailii", "uploads");
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const jpegSignature = Buffer.from([255, 216, 255]);
const maxBytes = { image: 15_000_000, pdf: 20_000_000, text: 120_000 } as const;
const chunkBytes = 256 * 1024;
const idleMs = 60_000;
const partialLifetime = 6 * 60 * 60 * 1000;
export const directApiUploadLifetime = 30 * 24 * 60 * 60 * 1000;
type FileKind = keyof typeof maxBytes;

interface Upload {
  id: string;
  bytes: number;
  written: number;
  kind: FileKind;
  ext?: string;
  path: string;
  file: FileHandle;
  decoder?: TextDecoder;
  hasText: boolean;
}

function record(input: unknown): input is Record<string, unknown> {
  return input !== null && typeof input === "object" && !Array.isArray(input);
}

function fileKind(value: unknown): value is FileKind {
  return typeof value === "string" && Object.hasOwn(maxBytes, value);
}

function base64Chunk(value: unknown): Buffer {
  if (typeof value !== "string" || value.length > Math.ceil(chunkBytes / 3) * 4
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new Error();
  const bytes = Buffer.from(value, "base64");
  if (!bytes.length || bytes.length > chunkBytes || bytes.toString("base64") !== value) throw new Error();
  return bytes;
}

function extension(kind: FileKind, bytes: Buffer): string {
  if (kind === "text") return "txt";
  if (kind === "pdf" && bytes.subarray(0, 5).toString("ascii") === "%PDF-") return "pdf";
  if (kind === "image") {
    if (bytes.subarray(0, 8).equals(pngSignature)) return "png";
    if (bytes.subarray(0, 3).equals(jpegSignature)) return "jpeg";
    if (["GIF87a", "GIF89a"].includes(bytes.subarray(0, 6).toString("ascii"))) return "gif";
    if (bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") return "webp";
  }
  throw new Error();
}

async function privateDirectory(path: string): Promise<void> {
  await mkdir(path, { mode: 0o700 }).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  });
  const info = await lstat(path);
  if (!info.isDirectory() || (info.mode & 0o022) || (process.getuid && info.uid !== process.getuid())) throw new Error();
}

export async function pruneDirectApiUploads(directory = uploadDirectory, now = Date.now()): Promise<void> {
  const safeDirectory = async (path: string) => {
    const stat = await lstat(path);
    return stat.isDirectory() && !(stat.mode & 0o022) && (!process.getuid || stat.uid === process.getuid());
  };
  if (!await safeDirectory(dirname(directory)) || !await safeDirectory(directory)) return;
  const entries = await opendir(directory);
  for await (const entry of entries) {
    if (!entry.isFile()) continue;
    const lifetime = /^web-api-[0-9a-f]{32}\.(?:png|jpeg|webp|gif|pdf|txt)$/.test(entry.name)
      ? directApiUploadLifetime : /^\.web-api-[0-9a-f]{32}\.partial$/.test(entry.name) ? partialLifetime : undefined;
    if (lifetime === undefined) continue;
    const path = join(directory, entry.name);
    const stat = await lstat(path).catch(() => undefined);
    if (stat?.isFile() && (!process.getuid || stat.uid === process.getuid()) && now - stat.mtimeMs >= lifetime) {
      await unlink(path).catch(() => {});
    }
  }
}

export function createDirectApiUploadRelay(
  { sendLine, signal }: { sendLine: (line: string) => void | Promise<void>; signal: AbortSignal },
  directory = uploadDirectory,
) {
  let upload: Upload | undefined;
  let busy: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cleanup = Promise.resolve();

  function discard(): Promise<void> {
    clearTimeout(timer);
    const current = upload;
    upload = undefined;
    if (current) {
      cleanup = cleanup.then(async () => {
        await current.file.close().catch(() => {});
        await unlink(current.path).catch(() => {});
      });
    }
    return cleanup;
  }

  signal.addEventListener("abort", () => {
    void Promise.resolve(busy).finally(discard);
  }, { once: true });

  function validateText(current: Upload, bytes?: Buffer): void {
    const text = current.decoder?.decode(bytes, { stream: bytes !== undefined });
    if (text === undefined) return;
    if (/[\u0000-\u0008\u000e-\u001f]/u.test(text)) throw new Error();
    current.hasText ||= !!text.trim();
  }

  async function perform(request: Record<string, unknown>, uploadId: string): Promise<string | undefined> {
    signal.throwIfAborted();
    if (request.action === "start") {
      if (upload || !fileKind(request.kind) || typeof request.bytes !== "number" || !Number.isSafeInteger(request.bytes)
        || request.bytes < 1 || request.bytes > maxBytes[request.kind]) throw new Error();
      await privateDirectory(dirname(directory));
      await privateDirectory(directory);
      const root = await realpath(directory);
      const path = join(root, `.web-api-${randomBytes(16).toString("hex")}.partial`);
      const file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      upload = { id: uploadId, kind: request.kind, bytes: request.bytes, written: 0, path, file, hasText: false,
        decoder: request.kind === "text" ? new TextDecoder("utf-8", { fatal: true }) : undefined };
      return;
    }
    const current = upload;
    if (!current || current.id !== uploadId) throw new Error();
    if (request.action === "cancel") {
      await discard();
      return;
    }
    if (request.action === "chunk") {
      if (request.offset !== current.written) throw new Error();
      const bytes = base64Chunk(request.data);
      if (current.written + bytes.length > current.bytes) throw new Error();
      current.ext ??= extension(current.kind, bytes);
      validateText(current, bytes);
      await current.file.writeFile(bytes);
      current.written += bytes.length;
      return;
    }
    if (request.action !== "finish" || !current.ext || current.written !== current.bytes) throw new Error();
    validateText(current);
    if (current.decoder && !current.hasText) throw new Error();
    await current.file.close();
    signal.throwIfAborted();
    const path = current.path.replace(/\/\.web-api-([0-9a-f]{32})\.partial$/, `/web-api-$1.${current.ext}`);
    await link(current.path, path);
    await unlink(current.path).catch(() => {});
    upload = undefined;
    return path;
  }

  async function sendError(v: number, id: string): Promise<void> {
    if (!signal.aborted) await sendLine(JSON.stringify({ type: "error", v, id, code: "web_api_upload_failed",
      message: "添付をホストに保存できませんでした。ファイル形式・サイズと接続を確認してください。" }));
  }

  function fromBrowser(line: string): boolean {
    let request: unknown;
    try { request = JSON.parse(line); } catch { return false; }
    if (!record(request) || request.type !== "web_api_upload_request") return false;
    const { v, id, uploadId } = request;
    if ((v !== 1 && v !== 2) || typeof id !== "string" || !/^web-[0-9]+$/.test(id)
      || typeof uploadId !== "string" || !/^[0-9a-f]{32}$/.test(uploadId) || signal.aborted) return true;
    if (busy) {
      void sendError(v, id).catch(() => {});
      return true;
    }
    clearTimeout(timer);
    busy = perform(request, uploadId).then(path => ({ ok: true as const, path }), async () => {
      await discard();
      return { ok: false as const };
    }).then(result => {
      busy = undefined;
      if (upload && !signal.aborted) timer = setTimeout(() => { void discard(); }, idleMs);
      if (signal.aborted) return;
      if (result.ok) void Promise.resolve(sendLine(JSON.stringify({ type: "web_api_upload_response", v, id, uploadId,
        path: result.path }))).catch(() => {});
      else void sendError(v, id).catch(() => {});
    });
    return true;
  }

  return { fromBrowser, async drained() { await busy; await discard(); } };
}
