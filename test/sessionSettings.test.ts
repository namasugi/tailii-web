import { describe, expect, it, vi } from "vitest";
import type { SessionListItem } from "../src/domain/sessionFilters";
import type { ControlMessage } from "../src/protocol/messages";
import { decodeWireMessage, type WsClient } from "../src/protocol/wsClient";
import { agyEffortsForModel, codexOptionsForTurn, createSessionSettingsStore } from "../src/stores/sessionSettingsStore";

function item(agent: SessionListItem["agent"], name: string, taskId?: string): SessionListItem {
  return {
    key: agent + ":" + name, sessionId: name + "-id", sessionName: name, title: name, agent, cwd: "/work",
    live: true, busy: false, turn: false, peerLive: false, peerBridged: false, api: false,
    worktree: false, unread: false, pinned: false, running: 0, taskId,
  };
}

function fixture() {
  const text = new Map<string, string>();
  const storage = { getItem: (key: string) => text.get(key) ?? null, setItem: (key: string, data: string) => { text.set(key, data); } };
  const request = vi.fn<(message: ControlMessage) => Promise<ControlMessage>>();
  const client = { makeId: () => "request-id", request } as unknown as WsClient;
  const send = vi.fn(async (_text: string) => true);
  let endpoint = "ws://a/";
  const settings = createSessionSettingsStore(() => client, () => 2, () => true, send,
    { storage, endpoint: () => endpoint });
  return { settings, request, send, switchHost: () => { endpoint = "ws://b/"; } };
}

describe("Web の会話設定", () => {
  it("Codex 出力フィールドを検査し、タスク側権限を優先する", () => {
    expect(codexOptionsForTurn({ sandbox: "workspace-write", approvalPolicy: "on-request",
      collaborationMode: "plan", effort: "high" }, true)).toEqual({ collaborationMode: "plan", effort: "high" });
    expect(codexOptionsForTurn({ sandbox: "danger-full-access", approvalPolicy: "never" } as never, false)).toEqual({});
  });

  it("別の会話や接続先に権限を引き継がない", () => {
    const { settings, switchHost } = fixture();
    const selected = item("codex", "first");
    settings.select(selected, false);
    expect(settings.codexTurn()).toEqual({});
    settings.configureCodex("sandbox", "read-only");
    settings.configureCodex("effort", "high");
    expect(settings.codexTurn()).toEqual({ sandbox: "read-only", effort: "high" });
    settings.select(item("codex", "second"), false);
    expect(settings.codexTurn()).toEqual({});
    settings.select(selected, false);
    expect(settings.codexTurn()).toEqual({ sandbox: "read-only", effort: "high" });
    settings.receive({ type: "codex_confirmed_permissions", v: 2, session: "second", state: "confirmed", profileKind: "custom" });
    expect(settings.sandboxLocked()).toBe(false);
    settings.receive({ type: "codex_confirmed_permissions", v: 2, session: "first", state: "confirmed", profileKind: "custom" });
    expect(settings.codexTurn()).toEqual({ effort: "high" });
    switchHost();
    settings.select(selected, false);
    expect(settings.codexTurn()).toEqual({});
    settings.select(item("codex", "task-room", "task-1"), false);
    settings.configureCodex("sandbox", "workspace-write");
    expect(settings.codexTurn()).toEqual({});
  });

  it("Claude のモードはホスト応答を使い、工数は確定通知まで保留する", async () => {
    const { settings, request, send } = fixture();
    settings.select(item("claude", "first"), false);
    request.mockResolvedValueOnce({ type: "mode_set_response", v: 2, id: "request-id", mode: "default" });
    await settings.refresh();
    expect(request.mock.calls[0]?.[0]).toMatchObject({ type: "mode_get", session: "first" });
    expect(settings.remoteMode()).toBe("default");
    request.mockResolvedValueOnce({ type: "mode_set_response", v: 2, id: "request-id", mode: "plan" });
    await settings.configureRemote("mode", "plan");
    expect(request.mock.calls[1]?.[0]).toMatchObject({ type: "mode_set", mode: "plan" });
    expect(settings.remoteMode()).toBe("plan");
    await settings.configureRemote("effort", "high");
    expect(send).toHaveBeenCalledWith("/effort high");
    expect(settings.requestedEffort()).toBe("high");
    expect(settings.remoteEffort()).toBeUndefined();
    settings.receive({ type: "chat_output", v: 2, streamId: "pc:effort", role: "system", text: "high", eof: true });
    expect(settings.remoteEffort()).toBe("high");
    expect(settings.requestedEffort()).toBeUndefined();
  });

  it("設定の応答が会話の切り替えに遅れても古い値を表示しない", async () => {
    const { settings, request } = fixture();
    settings.select(item("claude", "first"), false);
    let resolve!: (reply: ControlMessage) => void;
    request.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const old = settings.refresh();
    settings.select(item("claude", "second"), false);
    resolve({ type: "mode_set_response", v: 2, id: "request-id", mode: "auto" });
    await old;
    expect(settings.remoteMode()).toBeUndefined();
    expect(settings.pending()).toBe(false);
  });

  it("Antigravity の工数とモードは会話で選べる候補から送る", async () => {
    const { settings, request } = fixture();
    const models = [{ modelId: "agent", name: "Agent", supportedEfforts: ["low", "high"] },
      { modelId: "orchestrator", name: "Orchestrator" }];
    expect(agyEffortsForModel(models, "orchestrator", ["low"])).toEqual([]);
    expect(agyEffortsForModel([models[1]!], "orchestrator", ["high"])).toEqual(["high"]);
    settings.select(item("agy", "thread"), false);
    const response: ControlMessage = { type: "agy_model_list_response", v: 2, id: "request-id", session: "thread",
      currentModelId: "agent", currentModeId: "fast", currentEffort: "low", models,
      modes: [{ modeId: "fast", name: "通常" }, { modeId: "plan", name: "プラン" }] };
    expect(decodeWireMessage(JSON.stringify(response))).toEqual(response);
    expect(decodeWireMessage(JSON.stringify({ ...response, modes: [{ modeId: false, name: "通常" }] }))).toBeUndefined();
    request.mockResolvedValueOnce(response);
    await settings.refresh();
    expect(settings.remoteMode()).toBe("fast");
    expect(settings.agyEfforts()).toEqual(["low", "high"]);
    await settings.configureRemote("effort", "max");
    expect(request).toHaveBeenCalledTimes(1);
    request.mockResolvedValueOnce({ type: "agy_mode_set_response", v: 2, id: "request-id", session: "thread", ok: true });
    await settings.configureRemote("mode", "plan");
    expect(settings.remoteMode()).toBe("plan");
    request.mockResolvedValueOnce({ type: "agy_effort_set_response", v: 2, id: "request-id", session: "thread", ok: true });
    await settings.configureRemote("effort", "high");
    expect(request.mock.calls[2]?.[0]).toMatchObject({ type: "agy_effort_set_request", session: "thread", effort: "high" });
    expect(settings.remoteEffort()).toBe("high");
  });
});
