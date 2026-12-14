import { afterEach, describe, expect, it, vi } from "vitest";
import { initialApiAgentConfig } from "../src/domain/apiAgent";
import {
  browseDemoSessionFolders, browseSessionFolders, childSessionFolder, createDemoSession,
  demoSessionModels, isSessionFolder, loadSessionModels, newSessionName, parentSessionFolder,
  SessionCreationUnconfirmed, startNewSession,
} from "../src/domain/newSession";
import type { ControlMessage } from "../src/protocol/messages";
import { WsClient, type SocketLike } from "../src/protocol/wsClient";

class HostSocket implements SocketLike {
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

let client: WsClient | undefined;

function fakeHost() {
  const wire = new HostSocket();
  const socket = new WsClient({ url: "ws://localhost/ws", createSocket: () => wire });
  client = socket;
  socket.connect();
  wire.onopen?.(new Event("open"));
  wire.reply({ type: "channel_hello", v: 2, maxVersion: 2 });
  return { wire, channel: { socket, version: 2 } };
}

afterEach(() => {
  client?.disconnect();
  client = undefined;
  vi.useRealTimers();
});

describe("新規会話の作業フォルダ", () => {
  it("ホストが解決できるパスを保ち、ルート、ホーム、空白を含む名前をたどる", () => {
    expect(["/", "/work/日本語 の資料 ", "~", "~/work"].every(isSessionFolder)).toBe(true);
    expect(["", "relative", "~another", "/bad\0path"].some(isSessionFolder)).toBe(false);
    expect(parentSessionFolder("/work/資料 ")).toBe("/work");
    expect(parentSessionFolder("/work/")).toBe("/");
    expect(parentSessionFolder("~/work/")).toBe("~");
    expect(parentSessionFolder("/")).toBeUndefined();
    expect(childSessionFolder("/", "work")).toBe("/work");
    expect(childSessionFolder("~/", "work")).toBe("~/work");
  });

  it("ID とパスが一致する閲覧応答から直下の名前だけを取り出す", async () => {
    const { wire, channel } = fakeHost();
    const result = browseSessionFolders(channel, "~/work");
    expect(wire.sent.at(-1)).toEqual({ type: "browse_request", v: 2, id: "web-1", path: "~/work" });
    wire.reply({ type: "browse_response", v: 2, id: "web-2", path: "~/work", entries: ["別の要求"] });
    wire.reply({ type: "browse_response", v: 2, id: "web-1", path: "~/other", entries: ["別のパス"] });
    wire.reply({ type: "browse_response", v: 2, id: "web-1", path: "~/work", entries: [null] });
    wire.reply({ type: "browse_response", v: 2, id: "web-1", path: "~/work", entries: ["資料", "資料", "..", "a/b", "", "test repo"], canCreateDirectory: true });
    await expect(result).resolves.toEqual(["資料", "test repo"]);
  });

  it("デモでは会話のサンプルから閲覧用のフォルダを得る", () => {
    const paths = ["/demo/notes", "/demo/app/src", "/demo/app/.claude/worktrees/demo", "/demo/notes"];
    expect(browseDemoSessionFolders("/", paths)).toEqual(["demo"]);
    expect(browseDemoSessionFolders("~", paths)).toEqual(["app", "notes"]);
    expect(browseDemoSessionFolders("/demo/app", paths)).toEqual(["src"]);
    expect(browseDemoSessionFolders("/demo/notes", paths)).toEqual([]);
  });
});

describe("新規会話のエージェントとモデル", () => {
  it.each(["claude", "codex"] as const)("%s はホストの一覧と既定モデルを使う", async (agent) => {
    const { wire, channel } = fakeHost();
    const choices = loadSessionModels(channel, agent);
    expect(wire.sent.at(-1)).toEqual({ type: `${agent}_model_list_request`, v: 2, id: "web-1" });
    wire.reply({ type: `${agent}_model_list_response`, v: 2, id: "web-1",
      models: [{ id: "one", displayName: "Model One" }, { id: "two", displayName: "Model Two", isDefault: true }] });
    await expect(choices).resolves.toEqual({ choices: [{ id: "one", label: "Model One" }, { id: "two", label: "Model Two" }],
      defaultLabel: "Model Two" });
  });

  it("Antigravity は会話を起動せずに下書き用モデルを取得する", async () => {
    const { wire, channel } = fakeHost();
    const choices = loadSessionModels(channel, "agy");
    expect(wire.sent.at(-1)).toEqual({ type: "agy_draft_models_request", v: 2, id: "web-1" });
    wire.reply({ type: "agy_draft_models_response", v: 2, id: "web-1", models: [{ modelId: "agy-1", name: "Model One" }], currentModelId: "agy-1" });
    await expect(choices).resolves.toEqual({ choices: [{ id: "agy-1", label: "Model One" }], defaultLabel: "Model One" });
  });

  it("モデル一覧の取得失敗を起動の失敗と区別する", async () => {
    const { wire, channel } = fakeHost();
    const choices = loadSessionModels(channel, "agy");
    wire.reply({ type: "agy_draft_models_response", v: 2, id: "web-1", models: [], error: "モデルを取得できません。" });
    await expect(choices).rejects.toThrow("モデルを取得できません。");
  });
});

describe("会話の作成", () => {
  it("API 作業は準備完了を確かめてから予算付きで起動する", async () => {
    vi.useFakeTimers();
    const { wire, channel } = fakeHost();
    const reportPreparation = vi.fn();
    const apiAgent = { ...initialApiAgentConfig, permissionMode: "plan" as const,
      budget: { turnUsd: 0.75, conversationUsd: 3, maxTurns: 15 }, keySource: { mode: "environment" as const, environmentVariable: "CLAUDE_EXEC_KEY" } };
    const creating = startNewSession(channel, { cwd: "/work", agent: "claude", apiAgent }, "web-api", { reportPreparation });
    expect(wire.sent.at(-1)).toMatchObject({ type: "api_agent_prepare_request", start: true });
    wire.reply({ type: "api_agent_prepare_response", v: 2, id: "web-1", state: "installing", phase: "downloading" });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(wire.sent.at(-1)).toMatchObject({ type: "api_agent_prepare_request", start: false, id: "web-2" });
    wire.reply({ type: "api_agent_prepare_response", v: 2, id: "web-2", state: "ready" });
    await vi.advanceTimersByTimeAsync(0);
    expect(wire.sent.at(-1)).toMatchObject({ type: "session_start", v: 2, id: "web-3", agentType: "claude", executionRoute: "api", apiAgent });
    wire.reply({ type: "session_list_response", v: 2, id: "web-3", sessions: [
      { name: "web-api", cwd: "/work", alive: true, agent: "claude", providerSessionId: "sd-conversation", executionRoute: "api" },
    ] });
    await expect(creating).resolves.toMatchObject({ sessionName: "web-api", api: true, executionRoute: "api" });
    expect(reportPreparation).toHaveBeenCalledWith("Agent SDK を取得中…");
  });

  it("対応しないホストに API 作業の開始要求を送らない", async () => {
    const { wire, channel } = fakeHost();
    const creating = startNewSession(channel, { cwd: "/work", agent: "claude", apiAgent: initialApiAgentConfig }, "web-api");
    wire.reply({ type: "error", v: 2, id: "web-1", code: "unsupported_message", message: "unknown type" });
    await expect(creating).rejects.toThrow("API 作業に対応していません");
    expect(wire.sent.map(frame => frame.type)).toEqual(["channel_hello", "api_agent_prepare_request"]);
  });

  it("API 作業のキー取得元はホスト側のファイルパスか環境変数名だけ受け付ける", async () => {
    const { wire, channel } = fakeHost();
    for (const keySource of [{ mode: "file", path: "" }, { mode: "file", path: "relative.txt" },
      { mode: "file", path: "/path\nnext" }, { mode: "environment", environmentVariable: "A-B" }, { mode: "custom", apiKey: "invalid" }]) {
      const apiAgent = { ...initialApiAgentConfig, keySource } as typeof initialApiAgentConfig;
      await expect(startNewSession(channel, { cwd: "/work", agent: "claude", apiAgent }, "web-api")).rejects.toThrow("設定を確認");
    }
    expect(wire.sent.map(frame => frame.type)).toEqual(["channel_hello"]);
  });

  it.each(["claude", "codex", "agy"] as const)("%s に指定したモデルで起動し、ホストが採用した名前を使う", async (agent) => {
    const { wire, channel } = fakeHost();
    const creating = startNewSession(channel, { cwd: "~/work", agent, model: "chosen-model", title: "  番号の整理  " }, "web-runtime");
    expect(wire.sent.at(-1)).toEqual({
      type: "session_start", v: 2, id: "web-1", name: "web-runtime", cwd: "~/work", agentType: agent,
      title: "番号の整理", deferSubscribe: true, [agent === "codex" ? "codexModel" : "model"]: "chosen-model",
    });
    wire.reply({ type: "session_list_response", v: 2, id: "web-1", adoptedName: "adopted", sessions: [
      { name: "unrelated", cwd: "/other", alive: true, agent, providerSessionId: "different-id" },
      { name: "adopted", cwd: "/home/user/work", alive: true, agent, providerSessionId: "conversation-id" },
    ] });
    await expect(creating).resolves.toMatchObject({
      key: `${agent}:conversation-id`, sessionId: "conversation-id", sessionName: "adopted", agent,
      cwd: "/home/user/work", title: "番号の整理", live: true,
    });
  });

  it("既定モデルのときはモデル欄を送らず、旧ホストでは送信した起動名を照合する", async () => {
    const { wire, channel } = fakeHost();
    const creating = startNewSession(channel, { cwd: "/work", agent: "claude" }, "web-runtime");
    expect(wire.sent.at(-1)).not.toHaveProperty("model");
    wire.reply({ type: "session_list_response", v: 2, id: "web-1", sessions: [
      { name: "web-runtime", cwd: "/work", alive: true, claudeSessionId: "legacy-id" },
    ] });
    await expect(creating).resolves.toMatchObject({ sessionName: "web-runtime", sessionId: "legacy-id", title: "新しい会話" });
  });

  it.each(["launch_failed", "codex_start_rejected"])("作成前に拒否された場合はホストの理由を伝える（%s）", async (code) => {
    const { wire, channel } = fakeHost();
    const creating = startNewSession(channel, { cwd: "/missing", agent: "codex" }, "web-runtime");
    wire.reply({ type: "error", v: 2, id: "web-1", code, message: "フォルダが見つかりません。" });
    await expect(creating).rejects.toMatchObject({ code, message: "フォルダが見つかりません。" });
    await expect(creating).rejects.not.toBeInstanceOf(SessionCreationUnconfirmed);
  });

  it.each([
    ["codex_start_uncertain", "codex", "Codex の会話が作られたか確認できません。会話一覧を確認してください。"],
    ["codex_terminal_failed", "codex", "Codex の会話 thread-id は作成されましたが、端末を開けませんでした。"],
    ["session_prepare_heartbeat_failed", "agy", "セッションの保護時刻を更新できませんでした。"],
    ["internal_error", "claude", "ホストでの処理に失敗しました。"],
  ] as const)("会話が作成済みの可能性がある場合は再作成を止める（%s）", async (code, agent, message) => {
    const { wire, channel } = fakeHost();
    const creating = startNewSession(channel, { cwd: "/work", agent }, "web-runtime");
    wire.reply({ type: "error", v: 2, id: "web-1", code, message });
    await expect(creating).rejects.toThrow(SessionCreationUnconfirmed);
    await expect(creating).rejects.toThrow(message);
  });

  it("Codex は 60 秒を過ぎてもホストの新規作成結果を待つ", async () => {
    vi.useFakeTimers();
    const { wire, channel } = fakeHost();
    const creating = startNewSession(channel, { cwd: "/work", agent: "codex" }, "web-runtime");
    const result = expect(creating).resolves.toMatchObject({ sessionId: "thread-id" });
    await vi.advanceTimersByTimeAsync(380_000);
    wire.reply({ type: "session_list_response", v: 2, id: "web-1", sessions: [
      { name: "web-runtime", cwd: "/work", alive: true, agent: "codex", providerSessionId: "thread-id" },
    ] });
    await result;
  });

  it("応答に新しい会話が無い場合は他の起動済み会話を開かない", async () => {
    const { wire, channel } = fakeHost();
    const creating = startNewSession(channel, { cwd: "/work", agent: "claude" }, "web-runtime");
    wire.reply({ type: "session_list_response", v: 2, id: "web-1", sessions: [
      { name: "unrelated", cwd: "/work", alive: true },
    ] });
    await expect(creating).rejects.toThrow(SessionCreationUnconfirmed);
  });

  it("作成中の切断は起動不能と確定できない結果として扱う", async () => {
    const { channel } = fakeHost();
    const creating = startNewSession(channel, { cwd: "/work", agent: "claude" }, "web-runtime");
    channel.socket.disconnect();
    await expect(creating).rejects.toThrow(SessionCreationUnconfirmed);
  });

  it("デモでも選択したエージェントとフォルダで開ける会話を作る", () => {
    const demo = createDemoSession({ cwd: "~/notes", agent: "agy", model: demoSessionModels.agy.choices[1]?.id, title: "デモの下書き" }, newSessionName());
    expect(demo).toMatchObject({ agent: "agy", cwd: "/demo/notes", title: "デモの下書き", live: true });
    expect(demo.sessionName).toMatch(/^demo-web-[0-9a-f]{24}$/);
    expect(demo.sessionId).toBe(demo.sessionName);
  });
});
