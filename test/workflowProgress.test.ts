import { describe, expect, it, vi } from "vitest";
import {
  buildAgentMessagePrompt,
  buildAgentStopPrompt,
  commandPreview,
  effectiveParent,
  failedRows,
  finishedRows,
  flatRows,
  focusRunningNode,
  isBackgroundCommand,
  isSwarmWorker,
  nodeKindBadge,
  nodeSubtitle,
  quoteCommandForComposer,
  runningRows,
} from "../src/domain/workflowProgress";
import type { ControlMessage, SubagentNode } from "../src/protocol/messages";
import { decodeWireMessage, type SocketLike } from "../src/protocol/wsClient";
import { createAppStore } from "../src/stores/appStore";

class FakeSocket implements SocketLike {
  readyState = 1;
  onopen: SocketLike["onopen"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  onmessage: SocketLike["onmessage"] = null;
  sent: ControlMessage[] = [];
  send(data: string): void { this.sent.push(JSON.parse(data)); }
  close(): void { this.readyState = 3; }
  reply(message: unknown): void {
    this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(message) }));
  }
}

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
  };
}

describe("workflowProgress domain", () => {
  const swarm: SubagentNode = {
    nodeId: "sw-1", toolUseId: "tu-1", agentType: "swarm", label: "worker-ui",
    depth: 0, status: "running", currentActivity: "CSS 調整中", ts: 2000, startTs: 1000,
    model: "claude-opus-5", effort: "high",
  };
  const childSub: SubagentNode = {
    nodeId: "sub-1", toolUseId: "tu-2", parentNodeId: "sw-1", agentType: "Explore", label: "トークン調査",
    depth: 1, status: "completed", ts: 1800, startTs: 1100,
  };
  const cmdRun: SubagentNode = {
    nodeId: "cmd-1", toolUseId: "tu-3", parentNodeId: "sw-1", agentType: "Bash", kind: "command",
    label: "テスト監視", command: "cd /tmp/app && npm run test:watch", depth: 1, status: "running", ts: 2500, startTs: 1500,
  };
  const cmdFail: SubagentNode = {
    nodeId: "cmd-2", toolUseId: "tu-4", agentType: "Bash", kind: "command",
    label: "npm run lint", command: "npm run lint", depth: 0, status: "error", exitCode: 2, ts: 2100, startTs: 1900,
  };

  it("classifies swarm workers, subagents, and background commands and formats subtitles", () => {
    expect(isSwarmWorker(swarm)).toBe(true);
    expect(isBackgroundCommand(cmdRun)).toBe(true);
    expect(nodeKindBadge(swarm).key).toBe("swarm");
    expect(nodeKindBadge(cmdRun).key).toBe("command");
    expect(nodeSubtitle(swarm)).toContain("Opus 5");
    expect(commandPreview(cmdRun.command!)).toBe("npm run test:watch");
  });

  it("flattens agent trees safely even with cyclic or missing parents", () => {
    const a: SubagentNode = { nodeId: "a", toolUseId: "t1", parentNodeId: "b", agentType: "Explore", label: "A", depth: 0, status: "running", ts: 1 };
    const b: SubagentNode = { nodeId: "b", toolUseId: "t2", parentNodeId: "a", agentType: "Explore", label: "B", depth: 0, status: "running", ts: 2 };
    const parents = new Map<string, string | null>([["a", "b"], ["b", "a"]]);
    expect(effectiveParent(a, parents)).toBeNull();
    expect(effectiveParent(b, parents)).toBeNull();
    expect(flatRows([a, b]).map(r => r.node.nodeId)).toEqual(["a", "b"]);
  });

  it("separates running, finished, and failed rows with agent/command filters", () => {
    const all = [swarm, childSub, cmdRun, cmdFail];
    expect(runningRows(all, "all").map(r => [r.node.nodeId, r.indent])).toEqual([
      ["sw-1", 0],
      ["sub-1", 1],
      ["cmd-1", 0],
    ]);
    expect(runningRows(all, "agents").map(r => r.node.nodeId)).toEqual(["sw-1", "sub-1"]);
    expect(runningRows(all, "commands").map(r => r.node.nodeId)).toEqual(["cmd-1"]);
    expect(finishedRows(all, "all").map(r => r.node.nodeId)).toEqual(["cmd-2"]);
    expect(failedRows(all, "all").map(r => r.node.nodeId)).toEqual(["cmd-2"]);
    expect(focusRunningNode(all)?.nodeId).toBe("cmd-1");
  });

  it("quotes command output with safe backtick fences and builds Claude/Agy control prompts", () => {
    const quote = quoteCommandForComposer(cmdFail, "line 1\n```js\ncode\n```", false);
    expect(quote).toContain("$ npm run lint");
    expect(quote).toContain("````");
    expect(buildAgentMessagePrompt("claude", swarm, "続けて")).toContain("SendMessage");
    expect(buildAgentStopPrompt("agy", swarm)).toContain("停止してください");
  });
});

describe("workflowProgress protocol and store", () => {
  it("decodes flat subagent_node and transcript/control responses on the wire", () => {
    const decodedNode = decodeWireMessage(JSON.stringify({
      type: "subagent_node", v: 2, nodeId: "w-1", toolUseId: "t-1", agentType: "swarm",
      label: "verifier", depth: 0, status: "running", ts: 1000, model: "claude-sonnet-5-5",
    }));
    expect(decodedNode).toMatchObject({ type: "subagent_node", nodeId: "w-1", agentType: "swarm" });

    const decodedTranscript = decodeWireMessage(JSON.stringify({
      type: "subagent_transcript_response", v: 2, id: "r1", nodeId: "w-1",
      entries: [{ role: "assistant", text: "ok", ts: 1001 }], omitted: 0,
    }));
    expect(decodedTranscript).toMatchObject({ type: "subagent_transcript_response", nodeId: "w-1" });

    const decodedStop = decodeWireMessage(JSON.stringify({
      type: "background_command_stop_response", v: 2, id: "r2", nodeId: "c-1", status: "stopped",
    }));
    expect(decodedStop).toMatchObject({ type: "background_command_stop_response", status: "stopped" });
  });

  it("seeds demo workflow nodes (swarm, subagents, commands) and supports transcript, message, and stop", async () => {
    const store = createAppStore({ storage: memoryStorage() });
    store.setDemo(true);
    const mapItem = store.items().find(i => i.sessionId === "demo-map")!;
    expect(mapItem.running).toBe(2);
    store.openDetail(mapItem);

    expect(store.chat.workflow.hasNodes()).toBe(true);
    expect(store.chat.workflow.runningSwarmCount()).toBe(2);
    expect(store.chat.workflow.runningCommandCount()).toBe(1);
    expect(store.chat.workflow.failedTaskCount()).toBe(1);

    await store.chat.workflow.loadTranscript("demo-swarm-ui");
    expect(store.chat.workflow.transcripts()["demo-swarm-ui"]?.entries.length).toBeGreaterThan(0);

    const worker = store.chat.workflow.nodesMap()["demo-swarm-ui"]!;
    await expect(store.chat.workflow.messageAgent(worker, "色も確認して")).resolves.toEqual({ ok: true });
    expect(store.chat.workflow.transcripts()["demo-swarm-ui"]?.entries.some(e => e.text === "色も確認して")).toBe(true);

    await expect(store.chat.workflow.stopCommand("demo-cmd-watch")).resolves.toEqual({ ok: true });
    expect(store.chat.workflow.nodesMap()["demo-cmd-watch"]?.status).toBe("completed");

    await expect(store.chat.workflow.stopAllAgents()).resolves.toEqual({ ok: true });
    expect(store.chat.workflow.runningTaskCount()).toBe(0);
    store.dispose();
  });

  it("ingests live subagent_node and sends transcript/stop/message RPCs for Codex", async () => {
    const sockets: FakeSocket[] = [];
    const store = createAppStore({
      storage: memoryStorage(),
      createSocket: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
    });
    store.connect("ws://127.0.0.1:47832/ws");
    const wire = sockets[0]!;
    wire.onopen?.(new Event("open"));
    wire.reply({ type: "channel_hello", v: 2, maxVersion: 2 });
    const listReq = wire.sent.find(m => m.type === "claude_session_list_request") as { id: string };
    wire.reply({
      type: "claude_session_list_response", v: 2, id: listReq.id, liveSessionsResolved: true,
      claudeSessions: [{ sessionId: "x1", cwd: "/work", title: "Codex Swarm", agent: "codex", liveSessionName: "s-x1" }],
    });
    await Promise.resolve();

    const item = store.items().find(i => i.sessionId === "x1")!;
    store.openDetail(item);
    const aliveReq = wire.sent.find(m => m.type === "session_alive_query") as { id: string };
    wire.reply({ type: "session_alive_query_result", v: 2, id: aliveReq.id, name: "s-x1", alive: true });
    await Promise.resolve();
    const histReq = wire.sent.find(m => m.type === "history_page_request") as { id: string };
    wire.reply({ type: "history_page_response", v: 2, id: histReq.id, lines: [], hasMore: false, hostNowMs: 5000 });
    await Promise.resolve();
    await Promise.resolve();
    const reattach = wire.sent.find(m => m.type === "session_reattach") as { id: string };
    // session_reattach ACK の直後に届く subagent_node（backfill / snapshot）が保持・再生される
    wire.reply({ type: "session_list_response", v: 2, id: reattach.id, sessions: [{ name: "s-x1", cwd: "/work", alive: true, agent: "codex", providerSessionId: "x1" }] });
    wire.reply({
      type: "subagent_node", v: 2, nodeId: "child-1", toolUseId: "tu-1", agentType: "swarm",
      label: "worker-api", depth: 0, status: "running", ts: 5000, startTs: 4500,
    });
    await vi.waitFor(() => expect(store.chat.workflow.hasNodes()).toBe(true));

    // Message single Codex worker via subagent_control_request
    const node = store.chat.workflow.nodesMap()["child-1"]!;
    const msgPromise = store.chat.workflow.messageAgent(node, "優先度を上げて");
    const ctrlReq = wire.sent.find(m => m.type === "subagent_control_request") as { id: string; action: string; nodeId: string; text: string };
    expect(ctrlReq).toMatchObject({ action: "message", nodeId: "child-1", text: "優先度を上げて" });
    wire.reply({ type: "subagent_control_response", v: 2, id: ctrlReq.id, status: "ok" });
    await expect(msgPromise).resolves.toEqual({ ok: true });

    store.dispose();
  });
});
