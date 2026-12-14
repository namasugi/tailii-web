import { mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { chatUploadLifetime, createChatUploadRelay, pruneChatUploads, sanitizeUploadFilename } from "../server/chatUploadRelay";

const dirs: string[] = [];

async function makeTempUploadDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "tailii-chat-upload-"));
  dirs.push(root);
  return join(root, "uploads");
}

afterEach(async () => {
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

describe("chatUploadRelay", () => {
  it("画像と任意ファイルをチャンク保存し、ファイル名を安全に保持する", async () => {
    const dir = await makeTempUploadDir();
    const lines: string[] = [];
    let notify: (() => void) | undefined;
    const waitReply = () => new Promise<void>(resolve => { notify = resolve; });
    const controller = new AbortController();
    const relay = createChatUploadRelay({
      sendLine: line => { lines.push(line); notify?.(); notify = undefined; },
      signal: controller.signal,
    }, dir);
    const uploadId = "a".repeat(32);
    const payload = Buffer.from("hello tailii attachment\n", "utf8");

    let next = waitReply();
    expect(relay.fromBrowser(JSON.stringify({
      type: "web_chat_upload_request", v: 2, id: "web-1", uploadId, action: "start",
      bytes: payload.length, name: "../report (final).txt", isImage: false,
    }))).toBe(true);
    await next;

    next = waitReply();
    expect(relay.fromBrowser(JSON.stringify({
      type: "web_chat_upload_request", v: 2, id: "web-2", uploadId, action: "chunk",
      offset: 0, data: payload.toString("base64"),
    }))).toBe(true);
    await next;

    next = waitReply();
    expect(relay.fromBrowser(JSON.stringify({
      type: "web_chat_upload_request", v: 2, id: "web-3", uploadId, action: "finish",
    }))).toBe(true);
    await next;
    await relay.drained();

    const last = JSON.parse(lines.at(-1)!) as { type: string; path?: string };
    expect(last.type).toBe("web_chat_upload_response");
    expect(last.path).toBeTruthy();
    expect(basename(last.path!)).toMatch(/^up-[0-9a-f]{8}-report__final_\.txt$/);
    expect((await readFile(last.path!)).equals(payload)).toBe(true);
  });

  it("画像は img-<hex>.<ext> 形式で保存され、古いファイルは prune で掃除される", async () => {
    expect(sanitizeUploadFilename("photo.jpeg", true)).toMatch(/^img-[0-9a-f]{8}\.jpg$/);
    expect(sanitizeUploadFilename("shot.PNG", true)).toMatch(/^img-[0-9a-f]{8}\.png$/);
    const dir = await makeTempUploadDir();
    const controller = new AbortController();
    const lines: string[] = [];
    let notify: (() => void) | undefined;
    const waitReply = () => new Promise<void>(resolve => { notify = resolve; });
    const relay = createChatUploadRelay({
      sendLine: line => { lines.push(line); notify?.(); notify = undefined; },
      signal: controller.signal,
    }, dir);
    const uploadId = "b".repeat(32);
    const data = Buffer.from([1, 2, 3, 4]);

    let next = waitReply();
    relay.fromBrowser(JSON.stringify({ type: "web_chat_upload_request", v: 2, id: "web-1", uploadId, action: "start", bytes: 4, name: "clip.png", isImage: true }));
    await next;
    next = waitReply();
    relay.fromBrowser(JSON.stringify({ type: "web_chat_upload_request", v: 2, id: "web-2", uploadId, action: "chunk", offset: 0, data: data.toString("base64") }));
    await next;
    next = waitReply();
    relay.fromBrowser(JSON.stringify({ type: "web_chat_upload_request", v: 2, id: "web-3", uploadId, action: "finish" }));
    await next;
    await relay.drained();
    const saved = (JSON.parse(lines.at(-1)!) as { path: string }).path;
    expect(basename(saved)).toMatch(/^img-[0-9a-f]{8}\.png$/);

    const old = new Date(Date.now() - chatUploadLifetime - 10_000);
    await utimes(saved, old, old);
    const keep = join(dir, "keep-other.txt");
    await writeFile(keep, "keep");
    await utimes(keep, old, old);
    await pruneChatUploads(dir);
    await expect(stat(saved)).rejects.toThrow();
    expect((await stat(keep)).isFile()).toBe(true);
  });

  it("cancel の直後に新しい start が続いても失敗せず、別 ID の遅延 cancel が進行中アップロードを消さない", async () => {
    const dir = await makeTempUploadDir();
    const lines: string[] = [];
    const controller = new AbortController();
    const relay = createChatUploadRelay({
      sendLine: line => { lines.push(line); },
      signal: controller.signal,
    }, dir);
    const id1 = "c".repeat(32);
    const id2 = "d".repeat(32);

    // 1件目を開始した直後に同期で cancel と 2件目の start を連投する
    relay.fromBrowser(JSON.stringify({ type: "web_chat_upload_request", v: 2, id: "web-1", uploadId: id1, action: "start", bytes: 4, name: "a.txt" }));
    relay.fromBrowser(JSON.stringify({ type: "web_chat_upload_request", v: 2, id: "web-2", uploadId: id1, action: "cancel" }));
    relay.fromBrowser(JSON.stringify({ type: "web_chat_upload_request", v: 2, id: "web-3", uploadId: id2, action: "start", bytes: 4, name: "b.txt" }));
    await new Promise(r => setTimeout(r, 80));

    // 古い id1 の遅延 cancel が来ても id2 を壊さない
    relay.fromBrowser(JSON.stringify({ type: "web_chat_upload_request", v: 2, id: "web-4", uploadId: id1, action: "cancel" }));
    await new Promise(r => setTimeout(r, 40));

    relay.fromBrowser(JSON.stringify({ type: "web_chat_upload_request", v: 2, id: "web-5", uploadId: id2, action: "chunk", offset: 0, data: Buffer.from("test").toString("base64") }));
    await new Promise(r => setTimeout(r, 40));
    relay.fromBrowser(JSON.stringify({ type: "web_chat_upload_request", v: 2, id: "web-6", uploadId: id2, action: "finish" }));
    await new Promise(r => setTimeout(r, 40));
    await relay.drained();

    const parsed = lines.map(l => JSON.parse(l) as { type: string; id?: string; path?: string });
    const finishRes = parsed.find(m => m.id === "web-6");
    expect(finishRes?.type).toBe("web_chat_upload_response");
    expect(finishRes?.path).toBeTruthy();
  });
});
