import { describe, expect, it, vi } from "vitest";
import type { ControlMessage } from "../src/protocol/messages";
import type { WsClient } from "../src/protocol/wsClient";
import {
  composeAttachmentMessage, formatAttachmentBytes, isImageFile, isLargePastedText,
  makePastedTextFile, uploadChatFile,
} from "../src/domain/chatAttachments";

describe("chatAttachments", () => {
  it("長文や多行の貼り付けをファイル化対象として判定する", () => {
    expect(isLargePastedText("短いメモ")).toBe(false);
    expect(isLargePastedText("a".repeat(8 * 1024 + 1))).toBe(true);
    expect(isLargePastedText(Array.from({ length: 41 }, (_, i) => `line ${i}`).join("\n"))).toBe(true);
    const file = makePastedTextFile("hello\nworld", new Date(2026, 11, 13, 16, 30, 5));
    expect(file.name).toBe("pasted-20261213-163005.txt");
    expect(file.size).toBe(11);
  });

  it("添付パスを本文の先頭にスペース区切りで合成する", () => {
    expect(composeAttachmentMessage(["/tmp/a.png", "/tmp/b.txt"], "確認して")).toBe("/tmp/a.png /tmp/b.txt 確認して");
    expect(composeAttachmentMessage(["/tmp/a.png"], "  ")).toBe("/tmp/a.png");
    expect(composeAttachmentMessage([], "hello")).toBe("hello");
    expect(isImageFile({ name: "a.webp", type: "" })).toBe(true);
    expect(isImageFile({ name: "a.txt", type: "text/plain" })).toBe(false);
    expect(formatAttachmentBytes(1536)).toBe("1.5 KB");
  });

  it("uploadChatFile が start -> chunk -> finish を送信してパスを返す", async () => {
    let seq = 0;
    const sent: unknown[] = [];
    const client = {
      makeId: () => `web-${++seq}`,
      send: vi.fn(),
      request: vi.fn(async (msg: ControlMessage) => {
        sent.push(msg);
        const upload = msg as Extract<ControlMessage, { type: "web_chat_upload_request" }>;
        return {
          type: "web_chat_upload_response" as const,
          v: 2,
          id: upload.id,
          uploadId: upload.uploadId,
          path: upload.action === "finish" ? "/Users/me/.tailii/uploads/up-12345678-a.txt" : undefined,
        };
      }),
    } as unknown as Pick<WsClient, "request" | "send" | "makeId">;
    const file = new File(["abc"], "a.txt", { type: "text/plain" });
    const progress: number[] = [];
    const uploaded = await uploadChatFile(client, 2, file, false, new AbortController().signal, p => progress.push(p));
    expect(uploaded).toEqual({ path: "/Users/me/.tailii/uploads/up-12345678-a.txt" });
    expect(sent.map(m => (m as { action: string }).action)).toEqual(["start", "chunk", "finish"]);
    expect(progress).toEqual([1]);
  });

  it("uploadChatFile が finish 応答の thumbnail をそのまま返す", async () => {
    let seq = 0;
    const client = {
      makeId: () => `web-${++seq}`,
      send: vi.fn(),
      request: vi.fn(async (msg: ControlMessage) => {
        const upload = msg as Extract<ControlMessage, { type: "web_chat_upload_request" }>;
        return {
          type: "web_chat_upload_response" as const,
          v: 2,
          id: upload.id,
          uploadId: upload.uploadId,
          path: upload.action === "finish" ? "/Users/me/.tailii/uploads/img-12345678.heic" : undefined,
          thumbnail: upload.action === "finish" ? "iVBORw0KGgo=" : undefined,
        };
      }),
    } as unknown as Pick<WsClient, "request" | "send" | "makeId">;
    const file = new File(["heic"], "photo.heic", { type: "image/heic" });
    const uploaded = await uploadChatFile(client, 2, file, true, new AbortController().signal);
    expect(uploaded).toEqual({
      path: "/Users/me/.tailii/uploads/img-12345678.heic",
      thumbnail: "iVBORw0KGgo=",
    });
  });
});
