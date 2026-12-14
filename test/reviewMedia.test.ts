import { afterEach, describe, expect, it, vi } from "vitest";
import type { ControlMessage, MessageOf } from "../src/protocol/messages";
import type { WsClient } from "../src/protocol/wsClient";
import { fetchReviewAsset, type ReviewFile } from "../src/stores/reviewMediaStore";

const deckId = "rc-a2222222-b123-4123-8123-a23456789cde";
const assetId = "f2222222-b123-4123-8123-a23456789cde";
const asset = { type: "html", bytes: 6, mime: "text/html",
  path: `/Users/me/.tailii/review-cards/${deckId}/assets/${assetId}/asset.html` } satisfies ReviewFile;

function fakeClient() {
  let listener: ((message: ControlMessage) => void) | undefined;
  const mock = {
    send: vi.fn<(message: ControlMessage) => void>(),
    makeId: () => "request-asset",
    subscribeResponse: vi.fn((_id: string, callback: (message: ControlMessage) => void) => {
      listener = callback;
      return () => { listener = undefined; };
    }),
  };
  return {
    ...mock,
    client: mock as unknown as WsClient,
    chunk(message: Omit<MessageOf<"file_fetch_response">, "type" | "v" | "id">) {
      listener?.({ type: "file_fetch_response", v: 2, id: "request-asset", ...message });
    },
  };
}

describe("確認カードの素材の受信", () => {
  afterEach(() => vi.useRealTimers());

  it("ホストが写した素材だけを、登録したサイズと順番を検査しながら受信する", async () => {
    const connection = fakeClient();
    const transfer = fetchReviewAsset(connection.client, 2, deckId, asset, new AbortController().signal);
    expect(connection.send).toHaveBeenCalledWith({ type: "file_fetch_request", v: 2, id: "request-asset", path: asset.path });
    connection.chunk({ seq: 0, data: btoa("<p>"), eof: false, size: 6 });
    connection.chunk({ seq: 1, data: btoa("ok!"), eof: true, size: 6 });
    const blob = await transfer;
    expect(blob.type).toBe("text/html");
    expect(await blob.text()).toBe("<p>ok!");
    expect(connection.send).toHaveBeenCalledTimes(1);
  });

  it("別の組のファイル、相対パス、対象外の種類や未登録の名前を要求しない", async () => {
    const connection = fakeClient();
    const signal = new AbortController().signal;
    for (const path of [asset.path.replace(deckId, "rc-" + assetId), asset.path.slice(1),
      asset.path.replace("/.tailii/", "/../.tailii/"), asset.path.replace("asset.html", "private.html"),
      asset.path.replace("asset.html", "asset.svg")]) {
      await expect(fetchReviewAsset(connection.client, 2, deckId, { ...asset, path }, signal)).rejects.toThrow("読み込めません");
    }
    expect(connection.send).not.toHaveBeenCalled();
  });

  it.each(["sequence", "size", "empty", "premature"] as const)("不正なチャンクを受けた場合は中止する (%s)", async kind => {
    const connection = fakeClient();
    const transfer = fetchReviewAsset(connection.client, 2, deckId, asset, new AbortController().signal);
    connection.chunk({ seq: kind === "sequence" ? 1 : 0, data: kind === "empty" ? "   " : btoa("<p>"),
      size: kind === "size" ? 7 : 6, eof: kind === "premature" });
    await expect(transfer).rejects.toThrow("正しく受信できませんでした");
    expect(connection.send).toHaveBeenLastCalledWith({ type: "file_fetch_cancel", v: 2, id: "request-asset" });
  });

  it("カードを離れると受信を中止する", async () => {
    const connection = fakeClient();
    const controller = new AbortController();
    const transfer = fetchReviewAsset(connection.client, 2, deckId, asset, controller.signal);
    controller.abort();
    await expect(transfer).rejects.toMatchObject({ name: "AbortError" });
    expect(connection.send).toHaveBeenLastCalledWith({ type: "file_fetch_cancel", v: 2, id: "request-asset" });
  });
});
