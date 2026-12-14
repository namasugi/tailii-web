import { directApiLimits, directJobId, type StoredApiAttachment } from "../domain/directApi";
import { t } from "../i18n/locale";
import { isDirectApiImage, type DirectApiFileKind, type DirectApiImage, type DirectApiUploadAction } from "../protocol/directApiWire";
import type { WsClient } from "../protocol/wsClient";

export interface DirectApiLocalFile {
  file: File;
  kind: DirectApiFileKind;
  bytes: number;
  name: string;
}

const chunkSize = 256 * 1024;
const rawChunkSize = 64 * 1024;
const maxOriginal = 21_000_000;
const png = [137, 80, 78, 71, 13, 10, 26, 10];

export function directApiThumbnail(image: DirectApiImage): string | undefined {
  if (!image.thumbnail) return;
  try {
    const header = atob(image.thumbnail.slice(0, 24));
    const mime = header.startsWith(String.fromCharCode(...png)) ? "image/png"
      : header.startsWith("\xff\xd8\xff") ? "image/jpeg"
        : header.startsWith("RIFF") && header.slice(8, 12) === "WEBP" ? "image/webp"
          : header.slice(4, 8) === "ftyp" && /^(heic|heix|mif1)$/.test(header.slice(8, 12)) ? "image/heic" : undefined;
    return mime ? `data:${mime};base64,${image.thumbnail}` : undefined;
  } catch { /* 表示できるサムネイルがなくても原本は取得できる。 */ }
}

function base64(bytes: Uint8Array): string {
  const segments: string[] = [];
  for (let index = 0; index < bytes.length; index += 16_384) {
    segments.push(String.fromCharCode(...bytes.subarray(index, index + 16_384)));
  }
  return btoa(segments.join(""));
}

export async function identifyDirectApiFile(file: File): Promise<DirectApiLocalFile> {
  if (!file.size || file.size > directApiLimits.bytes) {
    throw new Error(t("添付は1バイト以上20MB以下のファイルを選んでください。", "Choose an attachment between 1 byte and 20 MB."));
  }
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const prefix = (first: number, last: number) => String.fromCharCode(...head.subarray(first, last));
  let kind: DirectApiFileKind;
  if ((head.length >= png.length && png.every((byte, index) => byte === head[index]))
    || (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff)
    || ["GIF87a", "GIF89a"].includes(prefix(0, 6))
    || (prefix(0, 4) === "RIFF" && prefix(8, 12) === "WEBP")) kind = "image";
  else if (prefix(0, 5) === "%PDF-") kind = "pdf";
  else {
    if (/^(image|video|audio)\//.test(file.type) || file.size > directApiLimits.text) {
      throw new Error(t("画像（PNG・JPEG・GIF・WebP）、PDF、UTF-8テキストを選んでください。", "Choose an image (PNG, JPEG, GIF, WebP), PDF, or UTF-8 text file."));
    }
    try {
      const value = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      if (!value.trim() || /[\u0000-\u0008\u000e-\u001f]/u.test(value)) throw new Error();
    } catch {
      throw new Error(t("この添付をUTF-8テキストとして読み込めません。", "Could not read this attachment as UTF-8 text."));
    }
    kind = "text";
  }
  if (kind === "image" && file.size > directApiLimits.referenceImage) {
    throw new Error(t("画像1枚の上限は15MBです。", "Each image can be up to 15 MB."));
  }
  const name = Array.from(file.name.replace(/[\u0000-\u001f\u007f]/gu, " ").trim()).slice(0, 120).join("") || t("添付", "Attachment");
  return { file, kind, bytes: file.size, name };
}

export type DirectApiUpload = (file: DirectApiLocalFile, signal: AbortSignal) => Promise<StoredApiAttachment>;

export function directApiUpload(client: WsClient, v: number): DirectApiUpload {
  return async (selected, signal) => {
    const uploadId = directJobId();
    const { file, bytes, kind, name } = selected;
    async function exchange(action: DirectApiUploadAction) {
      signal.throwIfAborted();
      const reply = await client.request({ type: "web_api_upload_request", v, id: client.makeId(), uploadId, ...action },
        15_000, { accept: message => message.type === "web_api_upload_response" && message.uploadId === uploadId });
      if (reply.type === "web_api_upload_response") return reply;
      throw new Error();
    }
    try {
      await exchange({ action: "start", bytes, kind });
      for (let offset = 0; offset < bytes; offset += chunkSize) {
        signal.throwIfAborted();
        const content = await file.slice(offset, offset + chunkSize).arrayBuffer();
        await exchange({ action: "chunk", offset, data: base64(new Uint8Array(content)) });
      }
      const path = (await exchange({ action: "finish" })).path;
      if (!path) throw new Error();
      return { path, name, kind, bytes };
    } catch {
      try { client.send({ type: "web_api_upload_request", v, id: client.makeId(), uploadId, action: "cancel" }); }
      catch { /* 切断時はリレーで掃除する。 */ }
      throw new Error(t("添付をホストへ転送できませんでした。接続とファイルを確認してください。", "Could not transfer attachment to the host. Check connection and file."));
    }
  };
}

export function fetchDirectApiImage(client: WsClient, v: number, image: DirectApiImage, signal: AbortSignal): Promise<Blob> {
  if (!isDirectApiImage(image)) return Promise.reject(new Error(t("原本の場所を確認できません。", "Could not verify the original image location.")));
  signal.throwIfAborted();
  const id = client.makeId();
  return new Promise((resolve, reject) => {
    let sequence = 0;
    let received = 0;
    let size: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const pieces: Uint8Array<ArrayBuffer>[] = [];

    function cleanup() {
      clearTimeout(timer);
      unsubscribe();
      signal.removeEventListener("abort", cancel);
    }
    function fail(message: string) {
      cleanup();
      try { client.send({ type: "file_fetch_cancel", v, id }); }
      catch { /* 切断済みならストリームも閉じられる。 */ }
      reject(new Error(message));
    }
    function cancel() { fail(t("原本の受信を中止しました。", "Original image download cancelled.")); }
    function resetTimer() {
      clearTimeout(timer);
      timer = setTimeout(() => fail(t("原本の受信が途切れました。", "Original image download timed out.")), 15_000);
    }
    const unsubscribe = client.subscribeResponse(id, message => {
      if (message.type === "error" || (message.type === "file_fetch_response" && message.error)) {
        fail(t("ホストで原本を読み込めませんでした。", "Could not read original image on the host."));
        return;
      }
      if (message.type !== "file_fetch_response") return;
      try {
        if (message.seq !== sequence++ || message.offset !== undefined || !message.size || message.size > maxOriginal
          || (size !== undefined && size !== message.size) || !message.data || message.data.length > Math.ceil(rawChunkSize / 3) * 4) throw new Error();
        size = message.size;
        const raw = atob(message.data);
        received += raw.length;
        if (!raw.length || raw.length > rawChunkSize || received > size || message.eof !== (received === size)) throw new Error();
        pieces.push(Uint8Array.from(raw, character => character.charCodeAt(0)));
        if (message.eof) {
          cleanup();
          resolve(new Blob(pieces, { type: image.mime }));
        } else resetTimer();
      } catch {
        fail(t("原本を正しく受信できませんでした。", "Failed to receive the original image properly."));
      }
    });
    signal.addEventListener("abort", cancel, { once: true });
    resetTimer();
    try { client.send({ type: "file_fetch_request", v, id, path: image.path }); }
    catch { fail(t("ホストに接続していません。", "Not connected to host.")); }
  });
}
