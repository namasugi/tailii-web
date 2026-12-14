import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { createDirectApiUploadRelay, directApiUploadLifetime, pruneDirectApiUploads } from "../server/directApiUploadRelay";
import { startWebServer } from "../server/wsServer";

const roots: string[] = [];
const uploadId = "a".repeat(32);
async function directory() {
  const root = await mkdtemp(join(tmpdir(), "tailii-web-api-test-"));
  roots.push(root);
  return join(root, ".tailii", "uploads");
}

afterEach(async () => Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))));

function testRelay(destination: string) {
  const controller = new AbortController();
  let received: (line: string) => void;
  const relay = createDirectApiUploadRelay({ signal: controller.signal, sendLine: line => received?.(line) }, destination);
  let next = 0;
  function exchange(fields: object): Promise<Record<string, unknown>> {
    return new Promise(resolve => {
      received = line => resolve(JSON.parse(line));
      expect(relay.fromBrowser(JSON.stringify({ type: "web_api_upload_request", v: 2, id: `web-${++next}`, uploadId, ...fields }))).toBe(true);
    });
  }
  return { exchange, disconnect: async () => { controller.abort(); await relay.drained(); } };
}

describe("直接API添付リレー", () => {
  it("複数チャンクのUTF-8をホスト用に保存し、ブラウザー指定パスは使わない", async () => {
    const destination = await directory();
    const relay = testRelay(destination);
    const content = Buffer.from("模擬の添付資料");
    expect(await relay.exchange({ action: "start", bytes: content.length, kind: "text", path: "/tmp/path.txt" }))
      .toMatchObject({ type: "web_api_upload_response", uploadId });
    const part = content.subarray(0, 2);
    expect(await relay.exchange({ action: "chunk", offset: 0, data: part.toString("base64") })).toMatchObject({ type: "web_api_upload_response" });
    expect(await relay.exchange({ action: "chunk", offset: 2, data: content.subarray(2).toString("base64") }))
      .toMatchObject({ type: "web_api_upload_response" });
    const result = await relay.exchange({ action: "finish" });
    expect(result.path).toMatch(/\/\.tailii\/uploads\/web-api-[0-9a-f]{32}\.txt$/);
    const path = String(result.path);
    expect(await readFile(path)).toEqual(content);
    expect((await lstat(path)).mode & 0o777).toBe(0o600);
    await relay.disconnect();
    expect(await readdir(destination)).toHaveLength(1);
  });

  it("不正形式・途中切断のファイルを残さず、シンボリックリンク先へ書き込まない", async () => {
    const destination = await directory();
    const relay = testRelay(destination);
    await relay.exchange({ action: "start", bytes: 3, kind: "image" });
    expect(await relay.exchange({ action: "chunk", offset: 0, data: Buffer.from("abc").toString("base64") }))
      .toMatchObject({ type: "error", code: "web_api_upload_failed" });
    expect(await readdir(destination)).toEqual([]);
    await relay.exchange({ action: "start", bytes: 3, kind: "text" });
    await relay.disconnect();
    expect(await readdir(destination)).toEqual([]);

    const outside = await directory();
    await mkdir(outside, { recursive: true });
    await rm(destination, { recursive: true });
    await symlink(outside, destination);
    const redirected = testRelay(destination);
    expect(await redirected.exchange({ action: "start", bytes: 3, kind: "text" })).toMatchObject({ type: "error" });
    expect(await readdir(outside)).toEqual([]);
    await redirected.disconnect();
  });

  it("期限切れのWeb転送ファイルだけを掃除する", async () => {
    const destination = await directory();
    await mkdir(destination, { recursive: true, mode: 0o700 });
    const expired = `web-api-${"a".repeat(32)}.txt`;
    const fresh = `web-api-${"b".repeat(32)}.pdf`;
    const legacy = "ios-attachment.pdf";
    const partial = `.web-api-${"c".repeat(32)}.partial`;
    for (const name of [expired, fresh, legacy, partial]) await writeFile(join(destination, name), "mock");
    const now = Date.now();
    const old = new Date(now - directApiUploadLifetime - 5000);
    for (const name of [expired, legacy, partial]) await utimes(join(destination, name), old, old);
    await pruneDirectApiUploads(destination, now);
    expect((await readdir(destination)).sort()).toEqual([legacy, fresh]);
  });

  it("サーバーが添付フレームを受け止め、エンジンには送らない", async () => {
    const destination = await directory();
    const forwarded: string[] = [];
    const web = await startWebServer({ port: 0, allowMissingOrigin: true, apiUploadDirectory: destination, version: "test",
      async createEngine({ input }) {
        for await (const chunk of input) forwarded.push(String(chunk));
      },
    });
    const ws = new WebSocket(`ws://127.0.0.1:${web.port}/ws`);
    try {
      await new Promise<void>((resolve, reject) => {
        ws.once("open", resolve);
        ws.once("error", reject);
      });
      const reply = new Promise<string>((resolve, reject) => {
        ws.once("message", raw => resolve(raw.toString()));
        ws.once("error", reject);
      });
      ws.send(JSON.stringify({ type: "web_api_upload_request", id: "web-1", v: 2, uploadId, action: "start", bytes: 10, kind: "text" }));
      expect(JSON.parse(await reply)).toMatchObject({ type: "web_api_upload_response" });
      expect(forwarded).toEqual([]);
    } finally {
      await web.close();
    }
    expect(await readdir(destination)).toEqual([]);
  });
});
