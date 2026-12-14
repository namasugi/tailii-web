import { createHash } from "node:crypto";
import { lstat, mkdir, open, unlink } from "node:fs/promises";
import { constants } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";

const drawingRoot = `/tmp/tailii-review-drawings-${process.getuid?.() ?? "local"}`;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const pixelLimit = 4_194_304;

type Relay = {
  sendLine: (line: string) => void | Promise<void>;
  forward: (line: string) => void;
  signal: AbortSignal;
};

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function invalidDrawing(): never {
  throw new Error("手描き画像を読み込めませんでした。編集してから送信してください。");
}

function dimension(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value < 100_000;
}

function decodePng(value: unknown): Buffer {
  if (typeof value !== "string" || value.length > 699_074 || !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(value)) invalidDrawing();
  const bytes = Buffer.from(value.slice(22), "base64");
  if (bytes.length <= 45 || bytes.length > 512 * 1024 || !bytes.subarray(0, 8).equals(pngSignature)
    || bytes.readUInt32BE(8) !== 13 || bytes.toString("ascii", 12, 16) !== "IHDR") invalidDrawing();
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const channels = new Map([[0, 1], [2, 3], [3, 1], [4, 2], [6, 4]]).get(bytes[25]!);
  if (!width || !height || width > 2048 || height > 2048 || width * height > pixelLimit
    || !channels || bytes[24] !== 8 || bytes[26] || bytes[27] || bytes[28]) invalidDrawing();
  const data: Buffer[] = [];
  let offset = 33;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const code = bytes.toString("ascii", offset + 4, offset + 8);
    const next = offset + 12 + length;
    if (next > bytes.length) break;
    if (code === "IDAT") data.push(bytes.subarray(offset + 8, next - 4));
    if (code === "IEND") {
      if (length !== 0 || next !== bytes.length || !data.length) break;
      const stride = width * channels + 1;
      const limit = height * stride;
      let raw: Buffer;
      try { raw = inflateSync(Buffer.concat(data), { maxOutputLength: limit }); }
      catch { invalidDrawing(); }
      if (raw.length !== limit) break;
      for (let y = 0; y < height; y++) if (raw[y * stride]! > 4) invalidDrawing();
      return bytes;
    }
    offset = next;
  }
  return invalidDrawing();
}

function validateDrawing(value: unknown): { asset: string; bytes: Buffer; ext: string } {
  if (!record(value)) invalidDrawing();
  const { asset, width, height, strokes, png } = value;
  if (typeof asset !== "string" || !/^(before|show-[0-3])$/.test(asset) || !dimension(width) || !dimension(height)
    || !Array.isArray(strokes) || !strokes.length || strokes.length > 32) invalidDrawing();
  let coordinates = 0;
  for (const stroke of strokes as unknown[]) {
    if (!Array.isArray(stroke) || stroke.length < 2 || stroke.length % 2) invalidDrawing();
    coordinates += stroke.length;
    if (coordinates > 16_000 || stroke.some(point => typeof point !== "number" || !Number.isFinite(point) || point < 0 || point > 1)) invalidDrawing();
  }
  if (png !== undefined) return { asset, bytes: decodePng(png), ext: "png" };
  const bytes = Buffer.from(JSON.stringify({
    asset, width, height, strokes, coordinates: "各線は左上を原点とした0-1の座標 [x1,y1,x2,y2,…]",
  }));
  return { asset, bytes, ext: "json" };
}

async function saveDrawing(path: string, bytes: Buffer): Promise<void> {
  try {
    const file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
      try { await file.writeFile(bytes); } finally { await file.close(); }
    } catch (error) {
      await unlink(path).catch(() => {});
      throw error;
    }
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stats = await file.stat();
      if (!stats.isFile() || stats.size !== bytes.length || !(await file.readFile()).equals(bytes)) invalidDrawing();
    } finally { await file.close(); }
  }
}

const activeWrites = new Map<string, Promise<void>>();

async function saveOnce(path: string, bytes: Buffer): Promise<void> {
  const previous = activeWrites.get(path);
  if (previous) {
    await previous;
    return;
  }
  const writing = saveDrawing(path, bytes);
  activeWrites.set(path, writing);
  try { await writing; } finally { activeWrites.delete(path); }
}

async function withDrawingNotes(request: Record<string, unknown>, requestId: string, directory: string): Promise<string> {
  if (typeof request.deckId !== "string" || !/^rc-[a-z0-9-]{1,90}$/.test(request.deckId)
    || !Array.isArray(request.answers) || request.answers.length > 24) invalidDrawing();
  const files: { path: string; bytes: Buffer }[] = [];
  let totalBytes = 0;
  const answers = request.answers.map((answer: unknown) => {
    if (!record(answer)) invalidDrawing();
    const { drawing, ...ordinary } = answer;
    if (drawing === undefined || ordinary.verdict !== "fix") return ordinary;
    if (typeof ordinary.cardId !== "string" || !/^[a-zA-Z0-9-]{1,40}$/.test(ordinary.cardId)
      || (ordinary.note !== undefined && typeof ordinary.note !== "string")) invalidDrawing();
    const { asset, bytes, ext } = validateDrawing(drawing);
    totalBytes += bytes.length;
    if (totalBytes > 8 * 1024 * 1024) invalidDrawing();
    const name = createHash("sha256").update(JSON.stringify([request.deckId, requestId, ordinary.cardId])).update(bytes).digest("hex").slice(0, 32);
    const path = join(directory, `${name}.${ext}`);
    const label = asset === "before" ? "変更前" : `今回の資料 ${Number(asset.slice(5)) + 1}`;
    const line = `手描き${ext === "png" ? "画像" : "座標"}（${label}） ${path}`;
    const note = [ordinary.note, line].filter(Boolean).join("\n");
    if (note.length > 300) invalidDrawing();
    files.push({ path, bytes });
    return { ...ordinary, note };
  });
  if (files.length) {
    await mkdir(directory, { mode: 0o700, recursive: true });
    const root = await lstat(directory);
    if (!root.isDirectory() || root.mode & 0o077 || (process.getuid && root.uid !== process.getuid())) invalidDrawing();
    for (const file of files) await saveOnce(file.path, file.bytes);
  }
  return JSON.stringify({ ...request, answers });
}

// 手描き付きの既存回答だけを受け取り、ホストに渡せる通常の回答に変換する。
export function relayReviewDrawing(line: string, relay: Relay, directory = drawingRoot): boolean {
  let request: unknown;
  try { request = JSON.parse(line); } catch { return false; }
  if (!record(request) || request.type !== "review_cards_answer" || !Array.isArray(request.answers)
    || !request.answers.some((answer: unknown) => record(answer) && answer.drawing !== undefined)) return false;
  const { requestId, v } = request;
  if (typeof requestId !== "string" || !/^web-[0-9a-f]{24}$/.test(requestId) || (v !== 1 && v !== 2)) return true;
  void withDrawingNotes(request, requestId, directory).then(output => {
    if (!relay.signal.aborted) relay.forward(output);
  }).catch(cause => {
    if (relay.signal.aborted) return;
    const message = cause instanceof Error && cause.message.startsWith("手描き画像") ? cause.message
      : "手描き画像をホストに保存できませんでした。";
    void Promise.resolve(relay.sendLine(JSON.stringify({ type: "error", v, id: requestId, code: "review_drawing_failed", message }))).catch(() => {});
  });
  return true;
}
