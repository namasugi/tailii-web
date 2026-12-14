import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { relayReviewDrawing } from "../server/reviewDrawingRelay";

const requestId = "web-0123456789abcdef01234567";
const drawing = { asset: "show-0", width: 300, height: 150, strokes: [[0, 0, .5, .7, 1, 1]] };

function send(directory: string, answers: object[]) {
  return new Promise<{ output?: string; error?: string }>(resolve => {
    const handled = relayReviewDrawing(JSON.stringify({
      type: "review_cards_answer", v: 2, requestId, deckId: "rc-sample", answers,
    }), {
      forward: output => resolve({ output }),
      sendLine: error => { resolve({ error }); },
      signal: new AbortController().signal,
    }, directory);
    expect(handled).toBe(true);
  });
}

it("元の確認回答の指摘に座標ファイルを添え、同じ依頼は同じファイルを使う", async () => {
  const directory = await mkdtemp(join(tmpdir(), "tailii-review-drawing-test-"));
  try {
    const answers = [
      { cardId: "fix", verdict: "fix", drawing },
      { cardId: "skip", verdict: "skip", drawing },
      { cardId: "ok", verdict: "ok", drawing },
    ];
    const first = await send(directory, answers);
    expect(first.error).toBeUndefined();
    expect(await send(directory, answers)).toEqual(first);
    const names = await readdir(directory);
    expect(names).toHaveLength(1);
    const path = join(directory, names[0]!);
    expect(JSON.parse(await readFile(path, "utf-8"))).toMatchObject(drawing);
    expect(JSON.parse(first.output!).answers).toEqual([
      { cardId: "fix", verdict: "fix", note: `手描き座標（今回の資料 1） ${path}` },
      { cardId: "skip", verdict: "skip" },
      { cardId: "ok", verdict: "ok" },
    ]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("手描きの形式が不正なら回答を送らず、素材も保存しない", async () => {
  const directory = await mkdtemp(join(tmpdir(), "tailii-review-drawing-invalid-"));
  try {
    for (const invalid of [{ ...drawing, strokes: [[3, 1]] }, { ...drawing, png: "data:image/png;base64,AAAA" }]) {
      const result = await send(directory, [{ cardId: "fix", verdict: "fix", drawing: invalid }]);
      expect(result.output).toBeUndefined();
      expect(JSON.parse(result.error!)).toMatchObject({ id: requestId, code: "review_drawing_failed" });
    }
    expect(await readdir(directory)).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("有効なPNGを元のバイトで保存し、画像として参照できる", async () => {
  const directory = await mkdtemp(join(tmpdir(), "tailii-review-drawing-image-"));
  const encoded = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jCuoAAAAASUVORK5CYII=";
  try {
    const result = await send(directory, [
      { cardId: "fix", verdict: "fix", drawing: { ...drawing, png: "data:image/png;base64," + encoded } },
    ]);
    expect(result.error).toBeUndefined();
    const [name] = await readdir(directory);
    expect(name).toMatch(/\.png$/);
    const path = join(directory, name!);
    expect((await readFile(path)).toString("base64")).toBe(encoded);
    expect(JSON.parse(result.output!).answers[0].note).toBe(`手描き画像（今回の資料 1） ${path}`);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
