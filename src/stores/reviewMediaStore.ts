import type { ReviewCardShow } from "../domain/reviewCards";
import { t } from "../i18n/locale";
import type { WsClient } from "../protocol/wsClient";

export type ReviewFile = Extract<ReviewCardShow, { path: string }>;

const maxima: Record<ReviewFile["type"], number> = {
  html: 5 * 1024 * 1024,
  image: 20 * 1024 * 1024,
  video: 100 * 1024 * 1024,
};
const fileExtensions = {
  html: { ".html": "text/html" },
  image: { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".gif": "image/gif", ".webp": "image/webp", ".bmp": "image/bmp" },
  video: { ".mp4": "video/mp4", ".mov": "video/quicktime" },
} satisfies Record<ReviewFile["type"], Record<string, string>>;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const chunkLimit = Math.ceil(64 * 1024 / 3) * 4;
const idleTimeout = 15_000;

function mediaSettings(deckId: string, asset: ReviewFile): string | undefined {
  if (!asset.path.startsWith("/") || !deckId.startsWith("rc-") || !uuid.test(deckId.slice(3))
      || !Number.isSafeInteger(asset.bytes) || asset.bytes < 1 || asset.bytes > maxima[asset.type]) return;
  const segments = asset.path.slice(1).split("/");
  if (segments.length < 5 || segments.some(part => !part || part === "." || part === ".." || /[\u0000-\u001f\u007f\\]/u.test(part))) return;
  const [savedDeck, assets, assetId, filename] = segments.slice(-4);
  if (savedDeck !== deckId || assets !== "assets" || !uuid.test(assetId!) || !filename?.startsWith("asset.")) return;
  return (fileExtensions[asset.type] as Record<string, string>)[filename.slice(5)];
}

export async function fetchReviewAsset(client: WsClient, v: number, deckId: string, asset: ReviewFile,
  signal: AbortSignal): Promise<Blob> {
  const mime = mediaSettings(deckId, asset);
  if (!mime) throw new Error(t("この確認カードのファイルを読み込めません。", "Cannot load this review card file."));
  signal.throwIfAborted();

  const id = client.makeId();
  return new Promise((resolve, reject) => {
    const pieces: Uint8Array<ArrayBuffer>[] = [];
    let bytes = 0;
    let sequence = 0;
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function cleanup() {
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      signal.removeEventListener("abort", onAbort);
    }
    function abort(cause = signal.reason) {
      if (settled) return;
      cleanup();
      try { client.send({ type: "file_fetch_cancel", v, id }); }
      catch { /* ホストが切断済みなら、ストリームも閉じられる。 */ }
      reject(cause);
    }
    function onAbort() { abort(); }
    function resetTimer() {
      clearTimeout(timer);
      timer = setTimeout(() => abort(new Error(t("ファイルの受信が途切れました。", "File download timed out."))), idleTimeout);
    }
    const unsubscribe = client.subscribeResponse(id, message => {
      if (settled || (message.type !== "file_fetch_response" && message.type !== "error")) return;
      if (message.type === "error" || message.error) {
        cleanup();
        reject(new Error(t("ホストで確認カードのファイルを読み込めませんでした。", "Could not read the review card file on the host.")));
        return;
      }
      try {
        if (message.seq !== sequence || message.size !== asset.bytes || message.offset !== undefined
            || !message.data || message.data.length > chunkLimit) throw new Error();
        const raw = atob(message.data);
        if (!raw.length || raw.length > 64 * 1024 || bytes + raw.length > asset.bytes
            || message.eof !== (bytes + raw.length === asset.bytes)) throw new Error();
        const chunk = new Uint8Array(raw.length);
        for (let index = 0; index < raw.length; index++) chunk[index] = raw.charCodeAt(index);
        pieces.push(chunk);
        bytes += chunk.length;
        sequence++;
        if (message.eof) {
          cleanup();
          resolve(new Blob(pieces, { type: mime }));
        } else resetTimer();
      } catch {
        abort(new Error(t("確認カードのファイルを正しく受信できませんでした。", "Failed to receive the review card file properly.")));
      }
    });
    signal.addEventListener("abort", onAbort, { once: true });
    resetTimer();
    try { client.send({ type: "file_fetch_request", v, id, path: asset.path }); }
    catch (error) { abort(error); }
  });
}
