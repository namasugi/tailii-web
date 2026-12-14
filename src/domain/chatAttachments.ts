import { t } from "../i18n/locale";
import { directJobId } from "./directApi";
import type { ChatUploadAction } from "../protocol/chatAttachmentWire";
import type { WsClient } from "../protocol/wsClient";

export const MAX_CHAT_ATTACHMENTS = 5;
export const MAX_CHAT_UPLOAD_BYTES = 25_000_000;
export const LARGE_PASTE_BYTES = 8 * 1024;
export const LARGE_PASTE_LINES = 40;
const CHUNK_BYTES = 256 * 1024;
const MAX_IMAGE_DIM = 2048;

export interface ChatInlineImage {
  data: string;
  mimeType: string;
}

export interface ChatUploadResult {
  path: string;
  thumbnail?: string;
}

export interface PendingChatAttachment {
  id: string;
  name: string;
  bytes: number;
  kind: "image" | "file" | "pastedText";
  previewUrl?: string;
  pastedText?: string;
  remotePath?: string;
  inlineImage?: ChatInlineImage;
  status: "uploading" | "ready" | "error";
  progress: number;
  error?: string;
}

export function isLargePastedText(text: string): boolean {
  if (!text) return false;
  if (new TextEncoder().encode(text).length > LARGE_PASTE_BYTES) return true;
  let lines = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10 && ++lines > LARGE_PASTE_LINES) return true;
  }
  return false;
}

export function makePastedTextFile(text: string, now = new Date()): File {
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const name = `pasted-${stamp}.txt`;
  return new File([text], name, { type: "text/plain;charset=utf-8" });
}

export function isImageFile(file: Pick<File, "type" | "name">): boolean {
  if (file.type.startsWith("image/")) return true;
  return /\.(?:png|jpe?g|gif|webp|heic|heif|avif|bmp)$/i.test(file.name);
}

export function formatAttachmentBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function composeAttachmentMessage(paths: readonly string[], text: string): string {
  const cleanPaths = paths.map(p => p.trim()).filter(Boolean);
  const body = text.trim();
  if (!cleanPaths.length) return text;
  return body ? `${cleanPaths.join(" ")} ${body}` : cleanPaths.join(" ");
}

function bytesToBase64(bytes: Uint8Array): string {
  const segments: string[] = [];
  for (let index = 0; index < bytes.length; index += 16_384) {
    segments.push(String.fromCharCode(...bytes.subarray(index, index + 16_384)));
  }
  return btoa(segments.join(""));
}

export function extractClipboardFiles(clipboard: DataTransfer | null | undefined): File[] {
  if (!clipboard) return [];
  const files: File[] = [];
  if (clipboard.items?.length) {
    for (const item of Array.from(clipboard.items)) {
      if (item.kind !== "file") continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  if (!files.length && clipboard.files?.length) {
    files.push(...Array.from(clipboard.files));
  }
  return files;
}

export async function prepareChatImage(file: File): Promise<{ uploadFile: File; inlineImage?: ChatInlineImage }> {
  if (typeof document === "undefined" || typeof createImageBitmap !== "function" || file.type === "image/gif") {
    const raw = new Uint8Array(await file.arrayBuffer());
    const mimeType = file.type.startsWith("image/") ? file.type : "image/jpeg";
    return {
      uploadFile: file,
      inlineImage: raw.length <= 4_000_000 ? { data: bytesToBase64(raw), mimeType } : undefined,
    };
  }
  try {
    const bitmap = await createImageBitmap(file);
    try {
      const longest = Math.max(bitmap.width, bitmap.height);
      const scale = longest > MAX_IMAGE_DIM ? MAX_IMAGE_DIM / longest : 1;
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      if (scale === 1 && (file.type === "image/jpeg" || file.type === "image/png" || file.type === "image/webp")) {
        const raw = new Uint8Array(await file.arrayBuffer());
        return {
          uploadFile: file,
          inlineImage: raw.length <= 4_000_000 ? { data: bytesToBase64(raw), mimeType: file.type } : undefined,
        };
      }
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return { uploadFile: file };
      ctx.drawImage(bitmap, 0, 0, width, height);
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", 0.86));
      if (!blob) return { uploadFile: file };
      const base = (file.name || "image").replace(/\.[^.]+$/, "");
      const uploadFile = new File([blob], `${base}.jpg`, { type: "image/jpeg" });
      const raw = new Uint8Array(await blob.arrayBuffer());
      return {
        uploadFile,
        inlineImage: raw.length <= 4_000_000 ? { data: bytesToBase64(raw), mimeType: "image/jpeg" } : undefined,
      };
    } finally {
      bitmap.close();
    }
  } catch {
    return { uploadFile: file };
  }
}

export async function uploadChatFile(
  client: Pick<WsClient, "request" | "send" | "makeId">,
  v: number,
  file: File,
  isImage: boolean,
  signal: AbortSignal,
  onProgress?: (ratio: number) => void,
): Promise<ChatUploadResult> {
  if (!file.size || file.size > MAX_CHAT_UPLOAD_BYTES) {
    throw new Error(t("添付は1バイト以上25MB以下のファイルを選んでください。", "Choose an attachment between 1 byte and 25 MB."));
  }
  const uploadId = directJobId();
  const bytes = file.size;
  const name = (file.name || (isImage ? "image.jpg" : "file")).replace(/[\u0000-\u001f\u007f]/gu, "").trim() || "file";

  async function exchange(action: ChatUploadAction) {
    signal.throwIfAborted();
    const reply = await client.request(
      { type: "web_chat_upload_request", v, id: client.makeId(), uploadId, ...action },
      20_000,
      { accept: message => message.type === "web_chat_upload_response" && message.uploadId === uploadId },
    );
    if (reply.type === "web_chat_upload_response") return reply;
    throw new Error();
  }

  try {
    await exchange({ action: "start", bytes, name, isImage });
    let offset = 0;
    while (offset < bytes) {
      signal.throwIfAborted();
      const slice = await file.slice(offset, offset + CHUNK_BYTES).arrayBuffer();
      const chunk = new Uint8Array(slice);
      await exchange({ action: "chunk", offset, data: bytesToBase64(chunk) });
      offset += chunk.length;
      onProgress?.(Math.min(1, offset / bytes));
    }
    const done = await exchange({ action: "finish" });
    if (!done.path) throw new Error();
    return done.thumbnail ? { path: done.path, thumbnail: done.thumbnail } : { path: done.path };
  } catch (error) {
    try { client.send({ type: "web_chat_upload_request", v, id: client.makeId(), uploadId, action: "cancel" }); }
    catch { /* 切断時はサーバー側リレーで掃除する。 */ }
    if (signal.aborted) throw new Error(t("添付のアップロードを中止しました。", "Attachment upload cancelled."));
    throw error instanceof Error && error.message
      ? error
      : new Error(t("添付をホストへ転送できませんでした。接続とファイルを確認してください。", "Could not transfer attachment to the host. Check connection and file."));
  }
}
