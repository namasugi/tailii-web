import { once } from "node:events";
import type { Writable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { createApprovalRelay } from "../server/approvalRelay";
import { createNdjsonOutput } from "../server/wsServer";

const attach = (name: string, id: string, conversationId = name) => JSON.stringify({
  type: "session_reattach", v: 2, id, name, webAgent: "claude", webConversationId: conversationId,
});
const response = (name: string, id: string, conversationId = name) => JSON.stringify({
  type: "session_list_response", v: 2, id, sessions: [{ name, cwd: "/work", alive: true, providerSessionId: conversationId }],
});
const decision = (id: string, session: string) => JSON.stringify({ type: "approval_decision", v: 2, id, session, decision: "allow" });
const request = (id: string) => JSON.stringify({ type: "approval_request", v: 1, id, tool: "Tool", summary: "確認", cwd: "/work" });

function setup() {
  const controller = new AbortController();
  const delivered: Record<string, unknown>[] = [];
  const seen: unknown[] = [];
  const outputs: Writable[] = [];
  const start = vi.fn<Parameters<typeof createApprovalRelay>[0]["start"]>(async (_session, { input, output, signal }) => {
    outputs.push(output);
    input.on("data", chunk => seen.push(JSON.parse(chunk.toString())));
    expect(signal?.aborted).toBe(false);
    await once(input, "end");
  });
  const relay = createApprovalRelay({ signal: controller.signal, start, createOutput: createNdjsonOutput,
    sendLine: line => { delivered.push(JSON.parse(line)); } });
  return { relay, controller, start, seen, delivered, outputs };
}

describe("Web の会話ごとの承認チャネル", () => {
  it("ホスト応答の起動名と会話IDを照合し、閉じた購読を開始しない", async () => {
    const { relay, controller, start } = setup();
    try {
      relay.fromBrowser(attach("chat-a", "attach-a", "original"));
      relay.observeEngine(response("chat-a", "attach-a", "replacement"));
      relay.fromBrowser(attach("hub", "reserved"));
      relay.observeEngine(response("hub", "reserved"));
      relay.fromBrowser(attach("../escape", "traversal"));
      relay.observeEngine(response("../escape", "traversal"));
      relay.fromBrowser(attach("chat-b", "attach-b"));
      relay.fromBrowser(JSON.stringify({ type: "session_idle_hint", id: "close-b", name: "chat-b" }));
      relay.observeEngine(response("chat-b", "attach-b"));
      await Promise.resolve();
      expect(start).not.toHaveBeenCalled();
    } finally { controller.abort(); await relay.drained(); }
  });

  it("正しい承認チャネルが渡したIDの判断を一度だけ送り、会話の切り替えで閉じる", async () => {
    const { relay, controller, start, seen, delivered, outputs } = setup();
    try {
      expect(relay.fromBrowser(attach("chat-a", "attach-a"))).toBe(false);
      relay.observeEngine(response("chat-a", "attach-a"));
      await Promise.resolve();
      expect(start).toHaveBeenCalledWith("chat-a", expect.any(Object));
      outputs[0]!.write('{"type":"channel_hello","v":1,"maxVersion":2}\n');
      outputs[0]!.write(request("approval-a") + "\n");
      await expect.poll(() => delivered).toEqual([expect.objectContaining({ type: "approval_request", id: "approval-a", session: "chat-a" })]);
      expect(relay.fromBrowser(decision("unknown", "chat-a"))).toBe(true);
      expect(relay.fromBrowser(decision("approval-a", "chat-b"))).toBe(true);
      expect(seen).toEqual([]);
      expect(relay.fromBrowser(decision("approval-a", "chat-a"))).toBe(true);
      expect(relay.fromBrowser(decision("approval-a", "chat-a"))).toBe(true);
      expect(seen).toEqual([{ type: "approval_decision", v: 1, id: "approval-a", decision: "allow" }]);
      outputs[0]!.write('{"type":"approval_decision_result","v":1,"id":"approval-a","status":"applied"}\n');
      await expect.poll(() => delivered.at(-1)).toMatchObject({ type: "approval_decision_result", id: "approval-a", session: "chat-a" });
      relay.fromBrowser(attach("chat-b", "attach-b"));
      relay.observeEngine(response("chat-b", "attach-b"));
      await Promise.resolve();
      expect(start).toHaveBeenCalledWith("chat-b", expect.any(Object));
      expect(relay.fromBrowser(decision("approval-a", "chat-b"))).toBe(true);
      expect(seen).toHaveLength(1);
    } finally { controller.abort(); await relay.drained(); }
  });

  it("tmux の簡略 reattach 応答では相関の一致する一覧応答を待ってから承認を開始する", async () => {
    const { relay, controller, start } = setup();
    try {
      relay.fromBrowser(attach("chat-a", "attach-a", "provider-a"));
      relay.observeEngine(JSON.stringify({ type: "session_list_response", id: "attach-a", v: 2,
        sessions: [{ name: "chat-a", alive: true, backend: "tmux", cwd: "/work" }] }));
      relay.observeEngine(response("chat-a", "unrelated", "provider-a"));
      await Promise.resolve();
      expect(start).not.toHaveBeenCalled();
      relay.fromBrowser(JSON.stringify({ type: "session_list_request", id: "check", webAttachId: "attach-a", v: 2 }));
      relay.observeEngine(response("chat-a", "check", "provider-a"));
      await Promise.resolve();
      expect(start).toHaveBeenCalledOnce();
      expect(start).toHaveBeenCalledWith("chat-a", expect.any(Object));
    } finally { controller.abort(); await relay.drained(); }
  });
});
