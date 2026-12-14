import { chmod, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createImageThumbnailRelay,
  createSipsFileThumbnailer,
  createSipsHeicConverter,
  isHeicBase64,
} from "../server/imageThumbnailRelay.js";

function makeFtypBase64(brand: string, extra = "0123456789"): string {
  const header = Buffer.alloc(12 + extra.length);
  header.writeUInt32BE(24, 0);
  header.write("ftyp", 4, "ascii");
  header.write(brand.slice(0, 4).padEnd(4, " "), 8, "ascii");
  header.write(extra, 12, "utf8");
  return header.toString("base64");
}

const PNG_BASE64 = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]).toString("base64");
const JPEG_BASE64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]).toString("base64");
const WEBP_BASE64 = Buffer.from("RIFF\x24\x00\x00\x00WEBPVP8 ", "latin1").toString("base64");

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("imageThumbnailRelay", () => {
  describe("isHeicBase64", () => {
    it.each(["heic", "heix", "hevc", "hevx", "mif1", "msf1"])("HEIC/HEIF ブランド %s を検出する", (brand) => {
      expect(isHeicBase64(makeFtypBase64(brand))).toBe(true);
    });

    it("PNG / JPEG / WebP / AVIF / MP4 / 不正文字列は false を返す", () => {
      expect(isHeicBase64(PNG_BASE64)).toBe(false);
      expect(isHeicBase64(JPEG_BASE64)).toBe(false);
      expect(isHeicBase64(WEBP_BASE64)).toBe(false);
      expect(isHeicBase64(makeFtypBase64("avif"))).toBe(false);
      expect(isHeicBase64(makeFtypBase64("avis"))).toBe(false);
      expect(isHeicBase64(makeFtypBase64("isom"))).toBe(false);
      expect(isHeicBase64("")).toBe(false);
      expect(isHeicBase64("AAAA")).toBe(false);
      expect(isHeicBase64("!!!!not-base64!!!!ftypheic")).toBe(false);
    });
  });

  it("image_available の HEIC サムネイルを PNG に変換し、非 HEIC はそのまま通す", async () => {
    const heic = makeFtypBase64("heic", "payload-1");
    const convert = vi.fn(async () => PNG_BASE64);
    const relay = createImageThumbnailRelay({ convertHeicToPng: convert });

    const heicLine = JSON.stringify({
      type: "image_available", v: 2, id: "att-1-0", path: "/tmp/photo.heic", mime: "image/heic", thumbnail: heic, width: 800, height: 600,
    });
    const out = await relay.transformEngineLine(heicLine);
    expect(JSON.parse(out)).toEqual({
      type: "image_available", v: 2, id: "att-1-0", path: "/tmp/photo.heic", mime: "image/heic", thumbnail: PNG_BASE64, width: 800, height: 600,
    });
    expect(convert).toHaveBeenCalledTimes(1);

    const pngLine = JSON.stringify({
      type: "image_available", v: 2, id: "att-2-0", path: "/tmp/a.png", mime: "image/png", thumbnail: PNG_BASE64,
    });
    expect(await relay.transformEngineLine(pngLine)).toBe(pngLine);
    expect(convert).toHaveBeenCalledTimes(1);
  });

  it("history_page_response 内に埋め込まれた image_available を並列数制限付きで変換する", async () => {
    let active = 0;
    let peak = 0;
    const convert = vi.fn(async (input: string) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, 15));
      active--;
      return `${PNG_BASE64}:${input.slice(-4)}`;
    });
    const relay = createImageThumbnailRelay({ convertHeicToPng: convert, maxConcurrency: 2 });

    const embedded = [
      JSON.stringify({ type: "chat_output", v: 2, streamId: "s1", role: "user", text: "hi", eof: true }),
      ...Array.from({ length: 5 }, (_, i) => JSON.stringify({
        type: "image_available", v: 2, id: `att-${i}`, path: `/tmp/${i}.heic`, mime: "image/heic",
        thumbnail: makeFtypBase64("heic", `img-data-${i}`),
      })),
      JSON.stringify({ type: "image_available", v: 2, id: "att-png", path: "/tmp/ok.png", mime: "image/png", thumbnail: PNG_BASE64 }),
    ];
    const line = JSON.stringify({
      type: "history_page_response", v: 2, id: "web-1", lines: embedded, hasMore: false, hostNowMs: 1234,
    });

    const out = await relay.transformEngineLine(line);
    const parsed = JSON.parse(out) as { lines: string[] };
    expect(peak).toBeLessThanOrEqual(2);
    expect(convert).toHaveBeenCalledTimes(5);
    expect(parsed.lines[0]).toBe(embedded[0]);
    for (let i = 1; i <= 5; i++) {
      const item = JSON.parse(parsed.lines[i]!) as { thumbnail: string };
      expect(item.thumbnail.startsWith(`${PNG_BASE64}:`)).toBe(true);
    }
    expect(parsed.lines[6]).toBe(embedded[6]);

    // HEIC が含まれない history_page_response は元の文字列をそのまま返す
    const unchangedLine = JSON.stringify({
      type: "history_page_response", v: 2, id: "web-2", lines: [embedded[0], embedded[6]], hasMore: false, hostNowMs: 1235,
    });
    expect(await relay.transformEngineLine(unchangedLine)).toBe(unchangedLine);
  });

  it("file_read_response の HEIC imageBase64 を変換して imageFormat を png に更新する", async () => {
    const heic = makeFtypBase64("mif1", "file-read");
    const convert = vi.fn(async () => PNG_BASE64);
    const relay = createImageThumbnailRelay({ convertHeicToPng: convert });

    const line = JSON.stringify({
      type: "file_read_response", v: 2, id: "web-9", path: "/tmp/pic.heic", kind: "image", imageBase64: heic, imageFormat: "heic",
    });
    const out = await relay.transformEngineLine(line);
    expect(JSON.parse(out)).toEqual({
      type: "file_read_response", v: 2, id: "web-9", path: "/tmp/pic.heic", kind: "image", imageBase64: PNG_BASE64, imageFormat: "png",
    });

    const textLine = JSON.stringify({
      type: "file_read_response", v: 2, id: "web-10", path: "/tmp/readme.md", kind: "text", content: "hello",
    });
    expect(await relay.transformEngineLine(textLine)).toBe(textLine);
    expect(convert).toHaveBeenCalledTimes(1);
  });

  it("api_delegate_result / api_delegate_job_status / api_delegate_job_response の画像サムネイルを変換する", async () => {
    const heic1 = makeFtypBase64("heic", "delegate-1");
    const heic2 = makeFtypBase64("heix", "delegate-2");
    const convert = vi.fn(async () => PNG_BASE64);
    const relay = createImageThumbnailRelay({ convertHeicToPng: convert });

    const directResult = JSON.stringify({
      type: "api_delegate_result", v: 2, id: "web-1",
      images: [{ id: "img-1", thumbnail: heic1 }],
    });
    expect(JSON.parse(await relay.transformEngineLine(directResult))).toEqual({
      type: "api_delegate_result", v: 2, id: "web-1",
      images: [{ id: "img-1", thumbnail: PNG_BASE64 }],
    });

    const jobStatus = JSON.stringify({
      type: "api_delegate_job_status", v: 2, id: "web-2",
      result: { text: "done", images: [{ id: "img-2", thumbnail: heic2 }] },
    });
    expect(JSON.parse(await relay.transformEngineLine(jobStatus))).toEqual({
      type: "api_delegate_job_status", v: 2, id: "web-2",
      result: { text: "done", images: [{ id: "img-2", thumbnail: PNG_BASE64 }] },
    });

    const jobResponse = JSON.stringify({
      type: "api_delegate_job_response", v: 2, id: "web-3", jobId: "a".repeat(32), state: "succeeded",
      result: { text: "ok", images: [{ id: "img-3", thumbnail: heic1 }] },
    });
    expect(JSON.parse(await relay.transformEngineLine(jobResponse))).toEqual({
      type: "api_delegate_job_response", v: 2, id: "web-3", jobId: "a".repeat(32), state: "succeeded",
      result: { text: "ok", images: [{ id: "img-3", thumbnail: PNG_BASE64 }] },
    });
    // heic1 はキャッシュ済みなので計 2 回のみ変換される
    expect(convert).toHaveBeenCalledTimes(2);
  });

  it("LRU キャッシュと同時リクエストの重複排除が機能する", async () => {
    const heicA = makeFtypBase64("heic", "cache-A");
    const heicB = makeFtypBase64("heic", "cache-B");
    const heicC = makeFtypBase64("heic", "cache-C");
    const convert = vi.fn(async (input: string) => {
      await new Promise(resolve => setTimeout(resolve, 10));
      return `${PNG_BASE64}-${input.slice(-2)}`;
    });
    const relay = createImageThumbnailRelay({ convertHeicToPng: convert, maxCacheEntries: 2 });

    const lineA = JSON.stringify({ type: "image_available", v: 2, id: "a", path: "/a", mime: "image/heic", thumbnail: heicA });
    const lineB = JSON.stringify({ type: "image_available", v: 2, id: "b", path: "/b", mime: "image/heic", thumbnail: heicB });
    const lineC = JSON.stringify({ type: "image_available", v: 2, id: "c", path: "/c", mime: "image/heic", thumbnail: heicC });

    // 同一サムネイルの同時変換は 1 回に重複排除される
    const [r1, r2] = await Promise.all([relay.transformEngineLine(lineA), relay.transformEngineLine(lineA)]);
    expect(r1).toBe(r2);
    expect(convert).toHaveBeenCalledTimes(1);

    // B を追加し、A を再参照して LRU 順位を上げる
    await relay.transformEngineLine(lineB);
    await relay.transformEngineLine(lineA);
    expect(convert).toHaveBeenCalledTimes(2);

    // C を追加すると最も古い B が追い出され、A はキャッシュに残る
    await relay.transformEngineLine(lineC);
    expect(convert).toHaveBeenCalledTimes(3);
    await relay.transformEngineLine(lineA);
    expect(convert).toHaveBeenCalledTimes(3);
    await relay.transformEngineLine(lineB);
    expect(convert).toHaveBeenCalledTimes(4);
  });

  it("変換エラー・不正 JSON・対象外行・Abort 時に fail-open で元の行を返す", async () => {
    const heic = makeFtypBase64("heic", "fail-case");
    const throwing = createImageThumbnailRelay({
      convertHeicToPng: async () => { throw new Error("sips failed"); },
    });
    const heicLine = JSON.stringify({ type: "image_available", v: 2, id: "x", path: "/x.heic", mime: "image/heic", thumbnail: heic });
    expect(await throwing.transformEngineLine(heicLine)).toBe(heicLine);

    const malformed = '{"type":"image_available","thumbnail":';
    expect(await throwing.transformEngineLine(malformed)).toBe(malformed);

    const unrelated = JSON.stringify({ type: "chat_output", v: 2, streamId: "s", role: "assistant", text: "hello", eof: true });
    expect(await throwing.transformEngineLine(unrelated)).toBe(unrelated);

    const aborted = new AbortController();
    aborted.abort();
    const slowConvert = vi.fn(async () => PNG_BASE64);
    const relay = createImageThumbnailRelay({ convertHeicToPng: slowConvert });
    expect(await relay.transformEngineLine(heicLine, aborted.signal)).toBe(heicLine);
    expect(slowConvert).not.toHaveBeenCalled();

    // 変換中の Abort でも即座に元の行を返す
    const midAbort = new AbortController();
    const neverEnding = createImageThumbnailRelay({
      convertHeicToPng: () => new Promise<string | undefined>(() => {}),
    });
    const pending = neverEnding.transformEngineLine(heicLine, midAbort.signal);
    midAbort.abort();
    expect(await pending).toBe(heicLine);
  });

  it("createSipsHeicConverter と createSipsFileThumbnailer が一時ファイルを 0600 で作成・後始末する", async () => {
    const dir = await mkdtemp(join(tmpdir(), "tailii-fake-sips-"));
    tempDirs.push(dir);
    const fakeSips = join(dir, "fake-sips.sh");
    const logPath = join(dir, "args.log");
    const modePath = join(dir, "mode.log");
    await writeFile(fakeSips, [
      "#!/bin/sh",
      `printf '%s\n' "$@" > "${logPath}"`,
      'out=""',
      'src=""',
      'prev=""',
      'for arg in "$@"; do',
      '  if [ "$prev" = "--out" ]; then out="$arg"; fi',
      '  case "$arg" in *.heic) src="$arg" ;; esac',
      '  prev="$arg"',
      "done",
      `if [ -n "$src" ]; then ls -l "$src" > "${modePath}"; fi`,
      'printf "\\211PNG\\r\\n\\032\\nfake-png" > "$out"',
    ].join("\n"), { mode: 0o700 });
    await chmod(fakeSips, 0o700);

    const convert = createSipsHeicConverter(fakeSips, 3_000);
    const heic = makeFtypBase64("heic", "real-script");
    const pngBase64 = await convert(heic);
    expect(pngBase64).toBeTruthy();
    expect(Buffer.from(pngBase64!, "base64").subarray(0, 4).toString("latin1")).toBe("\x89PNG");
    const convertArgs = (await readFile(logPath, "utf8")).trim().split("\n");
    const tempInPath = convertArgs.find(arg => arg.endsWith("input.heic"))!;
    const tempOutPath = convertArgs.find(arg => arg.endsWith("output.png"))!;
    expect(tempInPath).toBeTruthy();
    expect(tempOutPath).toBeTruthy();
    expect((await readFile(modePath, "utf8")).startsWith("-rw-------")).toBe(true);
    await expect(stat(tempInPath)).rejects.toThrow();
    await expect(stat(tempOutPath)).rejects.toThrow();

    const sourceFile = join(dir, "sample.heic");
    await writeFile(sourceFile, Buffer.from(heic, "base64"), { mode: 0o600 });
    const thumb = createSipsFileThumbnailer(fakeSips, 3_000);
    const thumbBase64 = await thumb(sourceFile);
    expect(thumbBase64).toBeTruthy();
    expect(Buffer.from(thumbBase64!, "base64").subarray(0, 4).toString("latin1")).toBe("\x89PNG");
    const thumbArgs = (await readFile(logPath, "utf8")).trim().split("\n");
    expect(thumbArgs).toContain("-Z");
    expect(thumbArgs).toContain("256");
    const thumbOutPath = thumbArgs.find(arg => arg.endsWith("thumb.png"))!;
    await expect(stat(thumbOutPath)).rejects.toThrow();

    // 失敗する sips でも例外を投げず undefined を返す
    const failingSips = join(dir, "fail-sips.sh");
    await writeFile(failingSips, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
    await chmod(failingSips, 0o700);
    expect(await createSipsHeicConverter(failingSips, 3_000)(heic)).toBeUndefined();
    expect(await createSipsFileThumbnailer(failingSips, 3_000)(sourceFile)).toBeUndefined();
    expect(await stat(sourceFile)).toBeTruthy();
    expect(await readdir(dir)).toContain("sample.heic");
  });
});
