import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, opendir, realpath, unlink, type FileHandle } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, extname, join } from "node:path";
import { createSipsFileThumbnailer } from "./imageThumbnailRelay.js";

const uploadDirectory = join(homedir(), ".tailii", "uploads");
const maxBytes = 25_000_000;
const chunkBytes = 256 * 1024;
const idleMs = 60_000;
const partialLifetime = 6 * 60 * 60 * 1000;
export const chatUploadLifetime = 30 * 24 * 60 * 60 * 1000;

interface ChatUpload {
  id: string;
  bytes: number;
  written: number;
  finalName: string;
  path: string;
  file: FileHandle;
}

function record(input: unknown): input is Record<string, unknown> {
  return input !== null && typeof input === "object" && !Array.isArray(input);
}

function base64Chunk(value: unknown): Buffer {
  if (typeof value !== "string" || value.length > Math.ceil(chunkBytes / 3) * 4
    || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new Error();
  const bytes = Buffer.from(value, "base64");
  if (!bytes.length || bytes.length > chunkBytes || bytes.toString("base64") !== value) throw new Error();
  return bytes;
}

export function sanitizeUploadFilename(raw: string, isImage: boolean): string {
  const token = randomBytes(4).toString("hex");
  const base = raw.replace(/^.*[/\\]/, "").replace(/[\u0000-\u001f\u007f]/gu, "").trim();
  if (isImage) {
    const ext = extname(base).toLowerCase().replace(/[^a-z0-9]/g, "");
    const safeExt = ["jpg", "jpeg", "png", "gif", "webp", "heic", "heif", "avif"].includes(ext) ? (ext === "jpeg" ? "jpg" : ext) : "jpg";
    return `img-${token}.${safeExt}`;
  }
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "").slice(0, 72) || "file";
  return `up-${token}-${cleaned}`;
}

async function privateDirectory(path: string): Promise<void> {
  await mkdir(path, { mode: 0o700 }).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  });
  const info = await lstat(path);
  if (!info.isDirectory() || (info.mode & 0o022) || (process.getuid && info.uid !== process.getuid())) throw new Error();
}

export async function pruneChatUploads(directory = uploadDirectory, now = Date.now()): Promise<void> {
  const safeDirectory = async (path: string) => {
    const stat = await lstat(path);
    return stat.isDirectory() && !(stat.mode & 0o022) && (!process.getuid || stat.uid === process.getuid());
  };
  if (!await safeDirectory(dirname(directory)) || !await safeDirectory(directory)) return;
  const entries = await opendir(directory);
  for await (const entry of entries) {
    if (!entry.isFile()) continue;
    const lifetime = /^(?:img-[0-9a-f]{8}\.[a-z0-9]+|up-[0-9a-f]{8}-[A-Za-z0-9._-]+)$/.test(entry.name)
      ? chatUploadLifetime : /^\.web-chat-[0-9a-f]{32}\.partial$/.test(entry.name) ? partialLifetime : undefined;
    if (lifetime === undefined) continue;
    const path = join(directory, entry.name);
    const stat = await lstat(path).catch(() => undefined);
    if (stat?.isFile() && (!process.getuid || stat.uid === process.getuid()) && now - stat.mtimeMs >= lifetime) {
      await unlink(path).catch(() => {});
    }
  }
}

export function createChatUploadRelay(
  { sendLine, signal }: { sendLine: (line: string) => void | Promise<void>; signal: AbortSignal },
  directory = uploadDirectory,
  makeHeicThumbnail: (filePath: string) => Promise<string | undefined> = createSipsFileThumbnailer(),
) {
  let upload: ChatUpload | undefined;
  let busy: Promise<void> | undefined;
  let busyIsCancel = false;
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

  async function perform(request: Record<string, unknown>, uploadId: string): Promise<{ path: string; thumbnail?: string } | undefined> {
    signal.throwIfAborted();
    if (request.action === "cancel") {
      if (upload?.id === uploadId) await discard();
      return;
    }
    if (request.action === "start") {
      if (upload || typeof request.bytes !== "number" || !Number.isSafeInteger(request.bytes)
        || request.bytes < 1 || request.bytes > maxBytes || typeof request.name !== "string") throw new Error();
      await privateDirectory(dirname(directory));
      await privateDirectory(directory);
      const root = await realpath(directory);
      const path = join(root, `.web-chat-${randomBytes(16).toString("hex")}.partial`);
      const file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      const finalName = sanitizeUploadFilename(request.name, request.isImage === true);
      upload = { id: uploadId, bytes: request.bytes, written: 0, finalName, path, file };
      return;
    }
    const current = upload;
    if (!current || current.id !== uploadId) throw new Error();
    if (request.action === "chunk") {
      if (request.offset !== current.written) throw new Error();
      const bytes = base64Chunk(request.data);
      if (current.written + bytes.length > current.bytes) throw new Error();
      await current.file.writeFile(bytes);
      current.written += bytes.length;
      return;
    }
    if (request.action !== "finish" || current.written !== current.bytes) throw new Error();
    await current.file.close();
    signal.throwIfAborted();
    const target = join(dirname(current.path), current.finalName);
    await link(current.path, target);
    await unlink(current.path).catch(() => {});
    upload = undefined;
    let thumbnail: string | undefined;
    if (!signal.aborted && /\.(?:heic|heif)$/i.test(target)) {
      const produced = await makeHeicThumbnail(target).catch(() => undefined);
      if (produced) thumbnail = produced;
    }
    return { path: target, thumbnail };
  }

  async function sendError(v: number, id: string): Promise<void> {
    if (!signal.aborted) await sendLine(JSON.stringify({
      type: "error", v, id, code: "web_chat_upload_failed",
      message: "添付をホストに保存できませんでした。サイズ（上限25MB）と接続を確認してください。",
    }));
  }

  function fromBrowser(line: string): boolean {
    let request: unknown;
    try { request = JSON.parse(line); } catch { return false; }
    if (!record(request) || request.type !== "web_chat_upload_request") return false;
    const { v, id, uploadId } = request;
    if ((v !== 1 && v !== 2) || typeof id !== "string" || !/^web-[0-9]+$/.test(id)
      || typeof uploadId !== "string" || !/^[0-9a-f]{32}$/.test(uploadId) || signal.aborted) return true;
    const isCancel = request.action === "cancel";
    const canQueue = isCancel || (request.action === "start" && busyIsCancel);
    if (busy && !canQueue) {
      void sendError(v, id).catch(() => {});
      return true;
    }
    clearTimeout(timer);
    const prior = busy ?? Promise.resolve();
    busyIsCancel = isCancel;
    const task: Promise<void> = prior.then(() => perform(request, uploadId))
      .then(finish => ({ ok: true as const, path: finish?.path, thumbnail: finish?.thumbnail }), async () => {
        if (!isCancel) await discard();
        return { ok: false as const };
      }).then(result => {
        if (busy === task) {
          busy = undefined;
          busyIsCancel = false;
          if (upload && !signal.aborted) timer = setTimeout(() => { void discard(); }, idleMs);
        }
        if (signal.aborted) return;
        if (result.ok) {
          void Promise.resolve(sendLine(JSON.stringify({
            type: "web_chat_upload_response", v, id, uploadId,
            ...(result.path !== undefined ? { path: result.path } : {}),
            ...(result.thumbnail ? { thumbnail: result.thumbnail } : {}),
          }))).catch(() => {});
        } else {
          void sendError(v, id).catch(() => {});
        }
      });
    busy = task;
    return true;
  }

  return { fromBrowser, async drained() { await busy; await discard(); } };
}
