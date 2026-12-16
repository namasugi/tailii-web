import { describe, expect, it, vi } from "vitest";
import { ChatTimeline } from "../src/domain/chatTimeline";
import { decodeBase64ImageUrl } from "../src/domain/hostFiles";
import {
  createImagePreviewStore, fetchHostImageById, MAX_IMAGE_PREVIEW_TABS,
} from "../src/stores/imagePreviewStore";
import type { ControlMessage } from "../src/protocol/messages";
import type { WsClient } from "../src/protocol/wsClient";

describe("imagePreviewStore & ChatTimeline image_available", () => {
  it("PNG/JPEG/WebP の base64 サムネイルを判定して data URL に変換する", () => {
    const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]).toString("base64");
    const jpegBytes = Buffer.from([255, 216, 255, 224, 0, 16]).toString("base64");
    expect(decodeBase64ImageUrl(pngBytes)).toBe(`data:image/png;base64,${pngBytes}`);
    expect(decodeBase64ImageUrl(jpegBytes)).toBe(`data:image/jpeg;base64,${jpegBytes}`);
  });

  it("ChatTimeline が image_available を取り込み att-* と重複する read-* を省く", () => {
    const timeline = new ChatTimeline();
    timeline.receive({
      type: "image_available", v: 2, id: "att-1-0", path: "/tmp/a.png", mime: "image/png", thumbnail: "AA==",
    });
    timeline.receive({
      type: "image_available", v: 2, id: "read-tool-1", path: "/tmp/a.png", mime: "image/png", thumbnail: "AA==",
    });
    timeline.receive({
      type: "image_available", v: 2, id: "read-tool-2", path: "/tmp/b.png", mime: "image/png", thumbnail: "AA==",
    });
    const images = timeline.list().filter(row => row.kind === "image");
    expect(images.map(row => row.id)).toEqual(["att-1-0", "read-tool-2"]);
  });

  it("最大10タブまで保持し、ギャラリーの前後移動・最小化・復元ができる", () => {
    const store = createImagePreviewStore(() => undefined, () => 2, () => true);
    for (let i = 0; i < MAX_IMAGE_PREVIEW_TABS + 2; i++) {
      store.openGallery([{ id: `img-${i}`, title: `pic-${i}.png`, directUrl: `blob:${i}` }]);
    }
    expect(store.tabs()).toHaveLength(MAX_IMAGE_PREVIEW_TABS);
    expect(store.presented()).toBe(true);
    store.minimize();
    expect(store.presented()).toBe(false);
    store.restore();
    expect(store.presented()).toBe(true);

    store.openGallery([
      { id: "g1", title: "1.png", directUrl: "blob:1" },
      { id: "g2", title: "2.png", directUrl: "blob:2" },
    ], 0, "gallery");
    expect(store.activeItem()?.id).toBe("g1");
    expect(store.stepGallery(1)).toBe(true);
    expect(store.activeItem()?.id).toBe("g2");
    expect(store.stepGallery(1)).toBe(false);
    store.closeAll();
    expect(store.tabs()).toHaveLength(0);
  });

  it("fetchHostImageById が maxPixelSize なしで原本チャンクを受信して Blob に結合する", async () => {
    const listeners = new Map<string, (msg: ControlMessage) => void>();
    const sent: ControlMessage[] = [];
    const client = {
      send: vi.fn((msg: ControlMessage) => {
        sent.push(msg);
        const listener = listeners.get("img-42");
        listener?.({ type: "image_fetch_response", v: 2, id: "img-42", seq: 0, data: Buffer.from("hello").toString("base64"), eof: false, mime: "image/png" });
        listener?.({ type: "image_fetch_response", v: 2, id: "img-42", seq: 1, data: Buffer.from("world").toString("base64"), eof: true, mime: "image/png" });
      }),
      subscribeResponse: vi.fn((id: string, cb: (msg: ControlMessage) => void) => {
        listeners.set(id, cb);
        return () => listeners.delete(id);
      }),
    } as unknown as Pick<WsClient, "send" | "subscribeResponse">;
    const blob = await fetchHostImageById(client, 2, "img-42", new AbortController().signal);
    expect(sent[0]).toEqual({ type: "image_fetch_request", v: 2, id: "img-42" });
    expect(blob.type).toBe("image/png");
    expect(await blob.text()).toBe("helloworld");
  });
});
