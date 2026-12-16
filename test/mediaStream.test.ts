import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createMediaStreamRegistry, mediaMimeForPath, parseByteRange } from "../server/mediaStreamRelay";
import type { MessageOf } from "../src/protocol/messages";
import type { WsClient } from "../src/protocol/wsClient";
import { createMediaPlayerStore, formatMediaTime } from "../src/stores/mediaPlayerStore";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length) await rm(tempDirs.pop()!, { recursive: true, force: true });
});

describe("mediaStreamRelay & mediaPlayerStore", () => {
  it("Byte Range ヘッダを正しく解釈し、0バイトや非メディア拡張子を拒否する", () => {
    expect(parseByteRange("bytes=0-9", 100)).toEqual({ start: 0, end: 9 });
    expect(parseByteRange("bytes=90-", 100)).toEqual({ start: 90, end: 99 });
    expect(parseByteRange("bytes=-10", 100)).toEqual({ start: 90, end: 99 });
    expect(parseByteRange("bytes=-10", 0)).toBe("invalid");
    expect(parseByteRange("bytes=200-300", 100)).toBe("invalid");
    expect(parseByteRange("items=0-1", 100)).toBe("invalid");
    expect(mediaMimeForPath("/tmp/movie.mp4")).toBe("video/mp4");
    expect(mediaMimeForPath("/tmp/song.m4a")).toBe("audio/mp4");
    expect(mediaMimeForPath("/tmp/track.opus")).toBe("audio/opus");
    expect(mediaMimeForPath("/tmp/.env")).toBeUndefined();
    expect(mediaMimeForPath("/tmp/id_ed25519")).toBeUndefined();
  });

  it("非メディアファイルの mint を拒否し、WS 切断時に発行済みトークンを失効させる", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tailii-media-sec-"));
    tempDirs.push(dir);
    const secretFile = join(dir, ".env");
    const audioFile = join(dir, "clip.mp3");
    await writeFile(secretFile, "SECRET=1");
    await writeFile(audioFile, "ID3");

    const registry = createMediaStreamRegistry();
    await expect(registry.mint(secretFile)).rejects.toThrow();

    const ac = new AbortController();
    let replyLine: string | undefined;
    const done = new Promise<void>(resolve => {
      const relay = registry.createConnectionRelay({
        sendLine: line => { replyLine = line; resolve(); },
        signal: ac.signal,
      });
      relay.fromBrowser(JSON.stringify({ type: "web_media_token_request", v: 2, id: "web-1", path: audioFile }));
    });
    await done;
    expect(JSON.parse(replyLine!).type).toBe("web_media_token_response");
    expect(registry.size()).toBe(1);
    ac.abort();
    expect(registry.size()).toBe(0);
  });

  it("HTTP Range 206 部分配信と 416 エラーを正しく返す", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tailii-media-"));
    tempDirs.push(dir);
    const filePath = join(dir, "clip.mp4");
    await writeFile(filePath, "0123456789abcdefghij");

    const registry = createMediaStreamRegistry();
    const { token } = await registry.mint(filePath);
    const server = createServer((req, res) => {
      void registry.handleHttpRequest(req, res, (req.url ?? "").split("?", 1)[0] ?? "");
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    try {
      const partial = await fetch(`http://127.0.0.1:${port}/media/${token}`, { headers: { Range: "bytes=5-9" } });
      expect(partial.status).toBe(206);
      expect(partial.headers.get("content-range")).toBe("bytes 5-9/20");
      expect(partial.headers.get("accept-ranges")).toBe("bytes");
      expect(await partial.text()).toBe("56789");

      const full = await fetch(`http://127.0.0.1:${port}/media/${token}`);
      expect(full.status).toBe(200);
      expect(await full.text()).toBe("0123456789abcdefghij");

      const bad = await fetch(`http://127.0.0.1:${port}/media/${token}`, { headers: { Range: "bytes=99-120" } });
      expect(bad.status).toBe(416);

      // mint 直後にファイルが削除されても古いキャッシュで 200 を返さず 404 を返すこと
      await rm(filePath, { force: true });
      const missingHead = await fetch(`http://127.0.0.1:${port}/media/${token}`, { method: "HEAD" });
      expect(missingHead.status).toBe(404);
      const missingGet = await fetch(`http://127.0.0.1:${port}/media/${token}`);
      expect(missingGet.status).toBe(404);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it("mediaPlayerStore がプレイリスト遷移・リピート・PiP/ミニ/格納モードを管理する", () => {
    expect(formatMediaTime(65)).toBe("1:05");
    expect(formatMediaTime(3661)).toBe("1:01:01");

    const store = createMediaPlayerStore(() => undefined, () => 2, () => true, () => "");
    store.open("/tmp/a.mp4", [
      { path: "/tmp/a.mp4", name: "a.mp4", kind: "video" },
      { path: "/tmp/b.mp3", name: "b.mp3", kind: "audio" },
    ]);
    expect(store.mode()).toBe("expanded");
    store.minimizeToMini();
    expect(store.mode()).toBe("pip");
    expect(store.stepTrack(1)).toBe(true);
    expect(store.currentTrack()?.name).toBe("b.mp3");
    // PiP 中に音声トラックへ切り替えたら自動的に mini バーへ移行する
    expect(store.mode()).toBe("mini");
    store.tuck();
    expect(store.mode()).toBe("tucked");
    store.expand();
    expect(store.mode()).toBe("expanded");
    store.close();
    expect(store.mode()).toBe("closed");
  });

  it("メディアを同じファイルから開き直しても前の一覧応答は採用しない", async () => {
    let resolveDirectory!: (reply: MessageOf<"file_list_response">) => void;
    const directory = new Promise<MessageOf<"file_list_response">>(resolve => {
      resolveDirectory = resolve;
    });
    const client = {
      makeId: () => "request",
      request: (message: { type: string }) => message.type === "file_list_request"
        ? directory
        : Promise.resolve({ type: "web_media_token_response", url: "/media/example" }),
    } as unknown as WsClient;
    const store = createMediaPlayerStore(() => client, () => 2, () => false, () => "");
    const path = "/media/current.mp4";
    store.open(path);
    store.close();

    const playlist = [
      { path, name: "current.mp4", kind: "video" as const },
      { path: "/media/selected.mp3", name: "selected.mp3", kind: "audio" as const },
    ];
    store.open(path, playlist);
    resolveDirectory({
      type: "file_list_response", v: 2, id: "request", path: "/media",
      entries: [
        { name: "current.mp4", kind: "file", size: 0, mtimeMs: 0 },
        { name: "from-old-request.mp3", kind: "file", size: 0, mtimeMs: 0 },
      ],
    });
    await directory;
    expect(store.playlist()).toEqual(playlist);
    store.close();
  });
});
