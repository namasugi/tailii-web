import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatTimeline } from "../src/domain/chatTimeline";
import { initialApiAgentConfig } from "../src/domain/apiAgent";
import { sessionKey, type SessionListItem } from "../src/domain/sessionFilters";
import type { ControlMessage, MessageOf } from "../src/protocol/messages";
import type { SocketLike } from "../src/protocol/wsClient";
import { createAppStore } from "../src/stores/appStore";

class TestSocket implements SocketLike {
  readyState = 0;
  onopen: SocketLike["onopen"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  onmessage: SocketLike["onmessage"] = null;
  sent: ControlMessage[] = [];

  open(): void {
    this.readyState = 1;
    this.onopen?.(new Event("open"));
    this.deliver({ type: "channel_hello", v: 2, maxVersion: 2 });
  }

  send(data: string): void { this.sent.push(JSON.parse(data) as ControlMessage); }
  close(): void { this.readyState = 3; }
  fail(): void { this.onclose?.({} as CloseEvent); }
  deliver(event: ControlMessage): void { this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(event) })); }
  raw(data: string): void { this.onmessage?.(new MessageEvent("message", { data })); }

  last<T extends ControlMessage["type"]>(type: T): MessageOf<T> {
    const value = [...this.sent].reverse().find(item => item.type === type);
    expect(value, type).toBeDefined();
    return value as MessageOf<T>;
  }
}

const item = (name: string, agent: SessionListItem["agent"] = "claude", live = true): SessionListItem => ({
  key: sessionKey(agent, `${name}-id`), sessionId: `${name}-id`, title: name, agent, cwd: "/work",
  sessionName: live ? name : undefined, live, busy: false, turn: false, peerLive: false, peerBridged: false,
  api: false, worktree: false, unread: false, pinned: false, running: 0,
});

const line = (id: string, text: string, eof = true): MessageOf<"chat_output"> => ({
  type: "chat_output", v: 2, streamId: id, role: "assistant", text, eof,
});

const stopList = (id: string, row: SessionListItem): MessageOf<"session_list_response"> => ({
  type: "session_list_response", v: 2, id,
  sessions: [{ name: row.sessionName!, agent: row.agent, cwd: row.cwd, providerSessionId: row.sessionId, alive: true,
    executionRoute: row.executionRoute }],
});

const apiRow = (name: string, live = true): SessionListItem => ({ ...item(name, "claude", live), api: true, executionRoute: "api" });
const apiStatus = (session: string, change: Partial<MessageOf<"api_agent_status">> = {}): MessageOf<"api_agent_status"> => ({
  type: "api_agent_status", v: 2, session, state: "idle", model: initialApiAgentConfig.model, budget: initialApiAgentConfig.budget,
  permissionMode: "default", usage: { totalUsd: 0, turns: 0, unconfirmedTurns: 0 }, queued: 0, ...change,
});

const waiting = (id: string): MessageOf<"question_prompt"> => ({ type: "question_prompt", v: 2, id,
  questions: [{ header: "確認", question: "進めますか？", multiSelect: false, options: [{ label: "はい", description: "" }] }],
});

function setup() {
  const sockets: TestSocket[] = [];
  const store = createAppStore({ storage: { getItem: () => null, setItem: () => {} }, createSocket: () => {
    const socket = new TestSocket();
    sockets.push(socket);
    return socket;
  } });
  store.start();
  const socket = sockets[0]!;
  socket.open();
  return { store, socket, sockets };
}

async function reachAttach(socket: TestSocket, row: SessionListItem, history: string[] = [], hasMore = false) {
  const alive = socket.last("session_alive_query");
  socket.deliver({ type: "session_alive_query_result", v: 2, id: alive.id, name: row.sessionName!, alive: true });
  await Promise.resolve();
  if (socket.sent.at(-1)?.type === "history_page_request") {
    socket.deliver({ type: "history_page_response", v: 2, id: socket.last("history_page_request").id,
      lines: history, hasMore, hostNowMs: 10_000 });
    await Promise.resolve();
    await Promise.resolve();
  }
  return socket.last("session_reattach");
}

afterEach(() => vi.useRealTimers());

describe("会話の履歴", () => {
  it("Claude の発言は会話IDと開いたときの実行経路を送り、経路が変わったら自動で再送しない", async () => {
    const { store, socket } = setup();
    try {
      const sessionId = "0ad205bb-8a13-4a74-a51c-1622536c9d3d";
      const row = { ...item("route-chat"), sessionId, key: sessionKey("claude", sessionId) };
      store.openDetail(row);
      const reattach = await reachAttach(socket, row);
      socket.deliver(stopList(reattach.id, row));
      await Promise.resolve();
      const send = store.chat.send("定額プランからの発言");
      const message = socket.last("chat_send");
      expect(message).toMatchObject({ expectedConversationId: sessionId, expectedExecutionRoute: "terminal" });
      socket.deliver({ type: "chat_send_result", v: 2, id: message.id, status: "failed", error: "execution_route_changed" });
      expect(await send).toBe(false);
      expect(store.chat.error()).toContain("会話の実行経路が変わりました");
      expect(socket.sent.filter(frame => frame.type === "chat_send")).toHaveLength(1);
    } finally { store.dispose(); }
  });

  it("古いページを先頭に置き、同じ本文のライブ別名と確定の重複を除く", () => {
    const timeline = new ChatTimeline();
    timeline.addPage([JSON.stringify(line("history", "返信"))], "recent");
    timeline.receive({ type: "chat_stream_alias", v: 2, streamId: "live", aliasStreamIds: ["history"] });
    timeline.receive(line("live", "返", false));
    timeline.receive(line("live", "信", false));
    timeline.receive(line("live", ""));
    timeline.addPage([JSON.stringify(line("older", "古い返信"))], "older");
    expect(timeline.list().map(row => row.kind === "text" && row.text)).toEqual(["古い返信", "返信"]);
  });

  it("ページを取得して差分購読し、再接続では送信せずログを保持する", async () => {
    vi.useFakeTimers();
    const { store, socket, sockets } = setup();
    try {
      const row = item("chat-a");
      store.openDetail(row);
      const attach = await reachAttach(socket, row, [JSON.stringify(line("history", "初回"))], true);
      expect(attach).toMatchObject({ name: "chat-a", newerThanMs: 5_000 });
      socket.deliver(stopList(attach.id, row));
      socket.deliver(line("live", "これから"));
      await Promise.resolve();
      const older = store.chat.older();
      const page = socket.last("history_page_request");
      expect(page).toMatchObject({ beforeStreamId: "history", name: "chat-a" });
      socket.deliver({ type: "history_page_response", v: 2, id: page.id, lines: [JSON.stringify(line("old", "前回"))],
        hasMore: false, hostNowMs: 12_000 });
      await older;
      expect(store.chat.rows().map(row => row.kind === "text" && row.text)).toEqual(["前回", "初回", "これから"]);
      socket.deliver({ type: "approval_request", v: 2, id: "old", session: "chat-a",
        tool: "Bash", summary: "旧承認", cwd: "/work" });
      expect(store.chat.approvals()[0]?.id).toBe("old");
      const sending = store.chat.send("利用者の入力");
      expect(socket.last("chat_send")).toMatchObject({ session: "chat-a", text: "利用者の入力" });
      expect(socket.last("chat_send")).not.toHaveProperty("expectedExecutionRoute");
      socket.fail();
      await expect(sending).resolves.toBe(false);
      expect(store.chat.sending()).toBe(false);
      expect(store.chat.link()).toBe("offline");
      expect(store.chat.approvals()).toEqual([]);
      await vi.advanceTimersByTimeAsync(1_000);
      const replacement = sockets[1]!;
      replacement.open();
      const reattach = await reachAttach(replacement, row);
      expect(reattach.newerThanMs).toBe(5_000);
      replacement.deliver(stopList(reattach.id, row));
      replacement.deliver(line("live", "これから"));
      await Promise.resolve();
      expect(store.chat.link()).toBe("ready");
      expect(store.chat.rows()).toHaveLength(3);
      expect(store.chat.approvals()).toEqual([]);
      expect(replacement.sent.some(frame => frame.type === "chat_send")).toBe(false);
    } finally { store.dispose(); }
  });

  it("切断中に端末が変わった会話を最新の端末で購読し、古い死活照会を無視する", async () => {
    vi.useFakeTimers();
    const { store, socket, sockets } = setup();
    try {
      const row = item("chat-a");
      store.openDetail(row);
      const attach = await reachAttach(socket, row, [JSON.stringify(line("history", "初回"))]);
      socket.deliver(stopList(attach.id, row));
      await Promise.resolve();
      expect(store.chat.link()).toBe("ready");
      socket.fail();
      await vi.advanceTimersByTimeAsync(1_000);
      const replacement = sockets[1]!;
      replacement.open();
      const outdated = replacement.last("session_alive_query");
      const resumed = { ...row, sessionName: "chat-b" };
      replacement.deliver({
        type: "claude_session_list_response", v: 2, id: replacement.last("claude_session_list_request").id,
        claudeSessions: [{ ...row, liveSessionName: resumed.sessionName }], liveSessionsResolved: true,
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(store.detail()?.sessionName).toBe("chat-b");
      expect(replacement.last("session_alive_query").name).toBe("chat-b");
      replacement.deliver({ type: "session_alive_query_result", v: 2, id: outdated.id, name: "chat-a", alive: false });
      const reattach = await reachAttach(replacement, resumed);
      expect(reattach).toMatchObject({ name: "chat-b", newerThanMs: 5_000 });
      replacement.deliver(stopList(reattach.id, resumed));
      await Promise.resolve();
      expect(store.chat.link()).toBe("ready");
      expect(store.chat.rows().map(row => row.kind === "text" && row.text)).toEqual(["初回"]);
    } finally { store.dispose(); }
  });

  it("会話を切り替えたら、古い応答・承認・設問は新しい会話へ流さない", async () => {
    const { store, socket } = setup();
    try {
      const first = item("first");
      const second = item("second", "codex");
      store.openDetail(first);
      const firstAttach = await reachAttach(socket, first);
      store.openDetail(second);
      expect(socket.last("session_idle_hint").name).toBe("first");
      socket.deliver(stopList(firstAttach.id, first));
      socket.deliver(line("old", "前の会話"));
      socket.deliver(waiting("old-question"));
      const secondAttach = await reachAttach(socket, second);
      socket.deliver(stopList(secondAttach.id, second));
      socket.deliver(line("new", "次の会話"));
      socket.deliver({ type: "approval_request", v: 1, id: "old-approval", session: "first", tool: "tool", summary: "確認", cwd: "/work" });
      socket.deliver(waiting("current-question"));
      await Promise.resolve();
      expect(store.chat.rows().map(row => row.kind === "text" && row.text)).toEqual(["次の会話"]);
      expect(store.chat.approvals()).toEqual([]);
      await store.chat.decide("old-approval", "allow");
      const answer = { questionIndex: 0, multiSelect: false, selectedOptionIndexes: [0] };
      await store.chat.answer("old-question", [answer]);
      expect(socket.sent.some(frame => frame.type === "approval_decision" || frame.type === "question_answer")).toBe(false);
      const pending = store.chat.answer("current-question", [answer]);
      expect(socket.last("question_answer")).toMatchObject({ session: "second", id: "current-question", answers: [answer] });
      socket.deliver({ type: "remote_pending_cleared", v: 2, kind: "question", session: "second", id: "current-question" });
      await pending;
      expect(store.chat.question()).toBeUndefined();
      const sending = store.chat.send("次の指示");
      const turn = socket.last("codex_turn_start");
      expect(turn.session).toBe("second");
      socket.deliver({ type: "codex_turn_start_result", v: 2, id: turn.id, status: "started" });
      await expect(sending).resolves.toBe(true);
    } finally { store.dispose(); }
  });

  it("送信中の会話に戻ると完了まで再送を止め、他の会話の送信結果は表示しない", async () => {
    const { store, socket } = setup();
    const first = item("first");
    const second = item("second");
    const select = async (row: SessionListItem) => {
      store.openDetail(row);
      const attach = await reachAttach(socket, row);
      socket.deliver(stopList(attach.id, row));
      await Promise.resolve();
      expect(store.chat.link()).toBe("ready");
    };
    try {
      await select(first);
      const firstSend = store.chat.send("最初の指示");
      const firstRequest = socket.last("chat_send");

      await select(second);
      expect(store.chat.sending()).toBe(false);
      const secondSend = store.chat.send("別の指示");
      const secondRequest = socket.last("chat_send");
      expect(secondRequest.session).toBe(second.sessionName);

      await select(first);
      expect(store.chat.sending()).toBe(true);
      await expect(store.chat.send("重複する指示")).resolves.toBe(false);
      expect(socket.sent.filter(frame => frame.type === "chat_send")).toHaveLength(2);

      socket.deliver({ type: "chat_send_result", v: 2, id: secondRequest.id, status: "failed", error: "別の会話の送信エラー" });
      await expect(secondSend).resolves.toBe(false);
      expect(store.chat.sending()).toBe(true);
      expect(store.chat.error()).toBeUndefined();

      socket.deliver({ type: "chat_send_result", v: 2, id: firstRequest.id, status: "failed", error: "最初の会話の送信エラー" });
      await expect(firstSend).resolves.toBe(false);
      expect(store.chat.sending()).toBe(false);
      expect(store.chat.error()).toBe("最初の会話の送信エラー");
    } finally { store.dispose(); }
  });

  it("送信中の会話に戻って切断された後、再接続すると送信し直せる", async () => {
    vi.useFakeTimers();
    const { store, socket, sockets } = setup();
    try {
      const first = item("first");
      store.openDetail(first);
      const attach = await reachAttach(socket, first);
      socket.deliver(stopList(attach.id, first));
      await Promise.resolve();
      const sending = store.chat.send("切断前の指示");
      socket.last("chat_send");
      store.openDetail(item("second"));
      store.openDetail(first);
      expect(store.chat.sending()).toBe(true);

      socket.fail();
      await expect(sending).resolves.toBe(false);
      expect(store.chat.sending()).toBe(false);
      await vi.advanceTimersByTimeAsync(1_000);
      const replacement = sockets[1]!;
      replacement.open();
      const reattach = await reachAttach(replacement, first);
      replacement.deliver(stopList(reattach.id, first));
      await Promise.resolve();
      expect(store.chat.sending()).toBe(false);
      const retry = store.chat.send("接続後の指示");
      const request = replacement.last("chat_send");
      replacement.deliver({ type: "chat_send_result", v: 2, id: request.id, status: "accepted" });
      await expect(retry).resolves.toBe(true);
    } finally { store.dispose(); }
  });

  it("停止中の会話は、会話を開くだけでは起動しない", () => {
    const { store, socket } = setup();
    try {
      store.openDetail(item("stopped", "claude", false));
      expect(store.chat.link()).toBe("stopped");
      expect(socket.sent.some(frame => frame.type === "session_start" || frame.type === "session_reattach")).toBe(false);
    } finally { store.dispose(); }
  });

  it("起動名が別の会話に再利用されていた場合は仮の履歴を公開しない", async () => {
    const { store, socket } = setup();
    try {
      const wanted = item("reused");
      store.openDetail(wanted);
      const attach = await reachAttach(socket, wanted, [JSON.stringify(line("wrong", "別の会話の履歴"))], true);
      expect(store.chat.rows()).toEqual([]);
      expect(attach.webConversationId).toBe(wanted.sessionId);
      socket.deliver(stopList(attach.id, { ...wanted, sessionId: "another-conversation-id" }));
      socket.deliver(line("wrong-live", "別の会話の応答"));
      await Promise.resolve();
      expect(store.chat.link()).toBe("failed");
      expect(store.chat.rows()).toEqual([]);
      expect(store.chat.hasMore()).toBe(false);
    } finally { store.dispose(); }
  });

  it("端末の簡略 reattach 応答では一覧を遡って会話IDを照合してから履歴とライブを表示する", async () => {
    const { store, socket } = setup();
    try {
      const row = item("chat-codex", "codex");
      store.openDetail(row);
      const attach = await reachAttach(socket, row, [JSON.stringify(line("prior", "履歴"))]);
      socket.deliver({ type: "session_list_response", v: 2, id: attach.id,
        sessions: [{ name: row.sessionName!, cwd: row.cwd, backend: "herdr", alive: true }] });
      socket.deliver(line("active", "ライブ応答"));
      socket.deliver(waiting("buffered-question"));
      await Promise.resolve();
      expect(store.chat.rows()).toEqual([]);
      expect(store.chat.question()).toBeUndefined();
      const first = socket.last("session_list_request");
      expect(first.webAttachId).toBe(attach.id);
      socket.deliver({ type: "session_list_response", v: 2, id: first.id, sessions: [], nextCursor: "next" });
      await Promise.resolve();
      const second = socket.last("session_list_request");
      expect(second).toMatchObject({ cursor: "next", webAttachId: attach.id });
      socket.deliver(stopList(second.id, row));
      await Promise.resolve();
      await Promise.resolve();
      expect(store.chat.link()).toBe("ready");
      expect(store.chat.rows().map(row => row.kind === "text" && row.text)).toEqual(["履歴", "ライブ応答"]);
      expect(store.chat.question()?.id).toBe("buffered-question");
    } finally { store.dispose(); }
  });

  it.each(["allow", "deny"] as const)("デモで承認を %s してから設問を出し、再入室で復元しない", async (decision) => {
    const { store } = setup();
    try {
      store.setDemo(true);
      const approval = store.items().find(item => item.sessionName === "demo-export-live")!;
      const question = store.items().find(item => item.sessionName === "demo-audio-live")!;
      expect(store.pending().map(({ kind }) => kind)).toEqual(["approval"]);
      expect(Object.fromEntries(store.tailSlots().map(({ item, state }) => [item.sessionName, state]))).toEqual({
        "demo-map-live": "run", "demo-export-live": "you", "demo-audio-live": "idle", "demo-search-live": "run",
      });
      store.openDetail(question);
      expect(store.chat.question()).toBeUndefined();
      store.openDetail(approval);
      expect(store.chat.approvals()).toHaveLength(1);
      await store.chat.decide("demo-approval", decision);
      expect(store.pending().map(({ kind }) => kind)).toEqual(["question"]);
      store.closeDetail();
      store.openDetail(approval);
      expect(store.chat.approvals()).toEqual([]);
      store.openDetail(question);
      expect(store.chat.question()?.id).toBe("demo-question");
      await store.chat.answer("demo-question", [{ questionIndex: 0, multiSelect: false, selectedOptionIndexes: [0] }]);
      expect(store.pending()).toEqual([]);
      store.closeDetail();
      store.openDetail(question);
      expect(store.chat.question()).toBeUndefined();
      store.setDemo(false);
      expect(store.pending()).toEqual([]);
      store.setDemo(true);
      expect(store.pending().map(({ kind }) => kind)).toEqual(["approval"]);
    } finally { store.dispose(); }
  });
});

describe("会話のライブ表示", () => {
  it("端末の停止通知を優先し、切断で前回のフレームを残して再接続時に通番を取り直す", async () => {
    vi.useFakeTimers();
    const { store, socket, sockets } = setup();
    try {
      const row = item("chat-a");
      store.openDetail(row);
      socket.deliver(stopList((await reachAttach(socket, row)).id, row));
      await Promise.resolve();
      const preview = (seq: number, text: string) => ({ type: "pane_preview", v: 2, session: "chat-a", seq, active: true, text } as const);
      socket.deliver(preview(50, "最初の作業"));
      expect(store.chat.preview()?.text).toBe("最初の作業");
      socket.deliver({ type: "session_processing_state", v: 2, session: "chat-a", active: false });
      socket.deliver(preview(51, "遅れて届いた作業"));
      expect(store.chat.preview()).toBeUndefined();
      socket.deliver({ type: "session_processing_state", v: 2, session: "chat-a", active: true });
      expect(store.chat.preview()).toBeUndefined();
      socket.deliver(preview(52, "次の作業"));
      socket.fail();
      expect(store.chat.preview()).toMatchObject({ seq: 52, text: "次の作業" });
      expect(store.chat.previewFresh()).toBe(false);
      await vi.advanceTimersByTimeAsync(1_000);
      const replacement = sockets[1]!;
      replacement.open();
      replacement.deliver(stopList((await reachAttach(replacement, row)).id, row));
      replacement.deliver(preview(1, "再接続後の状態"));
      await Promise.resolve();
      expect(store.chat.preview()).toMatchObject({ seq: 1, text: "再接続後の状態" });
      expect(store.chat.previewFresh()).toBe(true);
    } finally { store.dispose(); }
  });

  it("API 作業は設定の同期前に送信を止め、処理中の入力と中断をホストで確認する", async () => {
    const { store, socket } = setup();
    try {
      const row = apiRow("sdk");
      store.openDetail(row);
      const attach = await reachAttach(socket, row);
      expect(attach).toMatchObject({ webExecutionRoute: "api", webConversationId: row.sessionId });
      socket.deliver(stopList(attach.id, row));
      await Promise.resolve();
      expect(await store.chat.send("準備前の指示")).toBe(false);

      socket.deliver(apiStatus("sdk", { state: "running", progress: { phase: "tool", toolName: "Read" }, queued: 1, sendNowAvailable: true }));
      const sending = store.chat.send("作業中の追加指示");
      const send = socket.last("chat_send");
      await expect(store.chat.send("二重送信")).resolves.toBe(false);
      socket.deliver({ type: "chat_send_result", v: 2, id: send.id, status: "accepted" });
      await expect(sending).resolves.toBe(true);

      const now = store.chat.runApiAction("sendNow");
      const sendNow = socket.last("chat_send_now");
      expect(sendNow.expectedApiConversationId).toBe(row.sessionId);
      socket.deliver({ type: "chat_send_now_result", v: 2, id: sendNow.id, status: "sent" });
      await now;
      const stopping = store.chat.runApiAction("interrupt");
      const interrupt = socket.last("pane_key_send");
      expect(interrupt).toMatchObject({ key: "C-c", session: "sdk", expectedApiConversationId: row.sessionId });
      socket.deliver({ type: "pane_key_send_result", v: 2, id: interrupt.id, ok: true, error: null });
      await stopping;
      expect(store.chat.apiStatus()?.state).toBe("running");
      socket.deliver(apiStatus("sdk", { outcome: "interrupted", restoredTexts: ["未読の追加指示"] }));
      expect(store.chat.apiRestore()?.texts).toEqual(["未読の追加指示"]);
    } finally { store.dispose(); }
  });

  it("API 作業の設定変更はワイヤーの受理と新しい状態の両方で確定する", async () => {
    const { store, socket } = setup();
    try {
      const row = apiRow("sdk");
      store.openDetail(row);
      socket.deliver(stopList((await reachAttach(socket, row)).id, row));
      socket.deliver(apiStatus("sdk"));
      await Promise.resolve();
      const config = { ...initialApiAgentConfig, budget: { ...initialApiAgentConfig.budget, turnUsd: 3 } };
      const saving = store.chat.configureApi(config);
      const request = socket.last("api_agent_configure");
      expect(request.expectedApiConversationId).toBe(row.sessionId);
      expect(request.config).not.toHaveProperty("keySource");
      socket.deliver({ type: "api_agent_configure_result", v: 2, id: request.id, session: "sdk", ok: true });
      await Promise.resolve();
      expect(store.chat.apiConfiguring()).toBe(true);
      socket.deliver(apiStatus("sdk", { budget: config.budget }));
      await expect(saving).resolves.toBe(true);
      expect(store.chat.apiStatus()?.budget.turnUsd).toBe(3);
    } finally { store.dispose(); }
  });

  it("停止した API 作業は SDK の準備を確かめて同じ会話を API 経路で再開する", async () => {
    const { store, socket } = setup();
    try {
      const row = apiRow("sdk", false);
      store.openDetail(row);
      expect(store.chat.link()).toBe("stopped");
      const resuming = store.chat.attach(true, initialApiAgentConfig);
      const prepare = socket.last("api_agent_prepare_request");
      expect(socket.sent.filter(frame => frame.type === "session_start")).toHaveLength(0);
      socket.deliver({ type: "api_agent_prepare_response", v: 2, id: prepare.id, state: "ready" });
      const start = await vi.waitFor(() => socket.last("session_start"));
      expect(start).toMatchObject({ resumeSessionId: row.sessionId, executionRoute: "api", deferSubscribe: true });
      const runtime = { ...row, sessionName: start.name };
      socket.deliver(stopList(start.id, runtime));
      const history = await vi.waitFor(() => socket.last("history_page_request"));
      socket.deliver({ type: "history_page_response", v: 2, id: history.id, lines: [], hasMore: false, hostNowMs: 10_000 });
      const attach = await vi.waitFor(() => socket.last("session_reattach"));
      socket.deliver(stopList(attach.id, runtime));
      socket.deliver(apiStatus(start.name));
      await expect(resuming).resolves.toBe(true);
      expect(store.chat.link()).toBe("ready");
      expect(store.chat.apiStatus()?.state).toBe("idle");
    } finally { store.dispose(); }
  });

  it("引き継ぎ中に端末の終了を受けても、同じ会話 ID の API 作業だけを購読する", async () => {
    const { store, socket } = setup();
    try {
      const row = item("terminal");
      store.openDetail(row);
      socket.deliver(stopList((await reachAttach(socket, row)).id, row));
      await Promise.resolve();
      const switching = store.chat.switchApiRoute(row, async () => {
        socket.deliver({ type: "session_liveness_event", v: 2, session: "terminal", alive: false });
        return { state: "changed", route: "api", session: "new-runtime" };
      });
      await Promise.resolve();
      const lookup = socket.last("session_list_request");
      await expect(store.chat.send("引き継ぎ中の送信")).resolves.toBe(false);
      const next = { ...row, api: true, executionRoute: "api" as const, sessionName: "new-runtime" };
      socket.deliver(stopList(lookup.id, next));
      await expect(switching).resolves.toMatchObject({ state: "changed", route: "api" });
      expect(store.detail()).toMatchObject({ api: true, sessionId: row.sessionId, sessionName: "new-runtime" });
      expect(socket.last("session_alive_query").name).toBe("new-runtime");
      expect(socket.sent.filter(frame => frame.type === "session_start")).toHaveLength(0);
    } finally { store.dispose(); }
  });

  it("定額プランに戻した後の会話を自動で起動しない", async () => {
    const { store, socket } = setup();
    try {
      const row = apiRow("sdk");
      store.openDetail(row);
      socket.deliver(stopList((await reachAttach(socket, row)).id, row));
      socket.deliver(apiStatus("sdk"));
      await Promise.resolve();
      const switching = store.chat.switchApiRoute(row, async () => {
        socket.deliver({ type: "session_liveness_event", v: 2, session: "sdk", alive: false });
        return { state: "changed", route: "terminal" };
      });
      await Promise.resolve();
      const history = socket.last("claude_session_list_request");
      socket.deliver({ type: "claude_session_list_response", v: 2, id: history.id, liveSessionsResolved: true,
        claudeSessions: [{ sessionId: row.sessionId, cwd: row.cwd, title: row.title }] });
      await expect(switching).resolves.toMatchObject({ state: "changed", route: "terminal" });
      expect(store.detail()).toMatchObject({ api: false, live: false });
      expect(store.chat.link()).toBe("stopped");
      expect(socket.sent.filter(frame => frame.type === "session_start")).toHaveLength(0);
    } finally { store.dispose(); }
  });

  it("バックグラウンド初回送信に background:true を付け、失敗時は自動再送せず手動再送で元の clientMessageId を再利用する", async () => {
    const { store, socket } = setup();
    try {
      const bgItem = { ...apiRow("bg-api"), key: "claude:bg-api", sessionId: "bg-api" };
      store.chat.queueInitialMessage(bgItem.key, "最初の指示", {
        sessionName: "bg-api",
        item: bgItem,
        sendInBackground: true,
      });
      const sentFrame = socket.last("chat_send");
      expect(sentFrame.session).toBe("bg-api");
      expect(sentFrame.text).toBe("最初の指示");
      expect(sentFrame.background).toBe(true);
      const originalClientId = sentFrame.clientMessageId;

      // ホストが failed（配信不明含む）を返した場合
      socket.deliver({ type: "chat_send_result", v: 2, id: sentFrame.id, status: "failed", error: "rpc_timeout" });
      await Promise.resolve();
      await Promise.resolve();

      // 会話を開いても自動再送されず、入力欄へ復元されること（H-3）
      store.openDetail(bgItem);
      socket.deliver(stopList((await reachAttach(socket, bgItem)).id, bgItem));
      socket.deliver(apiStatus("bg-api"));
      await Promise.resolve();
      expect(socket.sent.filter(f => f.type === "chat_send")).toHaveLength(1);
      expect(store.chat.apiRestore()?.texts).toEqual(["最初の指示"]);
      expect(store.chat.error()).toBeTruthy();

      // 利用者が手動再送したとき、元の clientMessageId と explicitRetry:true が引き継がれること
      const retryPromise = store.chat.send("最初の指示");
      await Promise.resolve();
      const retryFrame = socket.last("chat_send");
      expect(retryFrame.clientMessageId).toBe(originalClientId);
      expect(retryFrame.explicitRetry).toBe(true);
      socket.deliver({ type: "chat_send_result", v: 2, id: retryFrame.id, status: "accepted" });
      await expect(retryPromise).resolves.toBe(true);

      // ワークフローノードが切断でクリアされること (M-6)
      store.chat.workflow.seedDemo([
        { nodeId: "sub-1", toolUseId: "tu-1", agentType: "general", depth: 1, status: "running", ts: Date.now(), label: "worker" },
      ], {});
      expect(store.chat.workflow.allNodes()).toHaveLength(1);
      store.chat.disconnected();
      expect(store.chat.workflow.allNodes()).toHaveLength(0);
    } finally { store.dispose(); }
  });

  it("Codex の配信不明再送で explicitRetry:true と元設定を維持し、前面初回送信中の閉→再オープン→失敗でも即座に復元する", async () => {
    const { store, socket } = setup();
    try {
      // 1) Codex バックグラウンド初回送信失敗 -> 再オープン -> 手動再送で explicitRetry:true と元 clientUserMessageId を維持 (H-3)
      const codexItem = {
        ...apiRow("cx-bg"),
        key: "codex:cx-bg",
        sessionId: "cx-bg",
        sessionName: "cx-bg",
        agent: "codex" as const,
        api: false,
        executionRoute: undefined,
      };
      store.chat.queueInitialMessage(codexItem.key, "Codex初回", {
        sessionName: "cx-bg",
        item: codexItem,
        sendInBackground: true,
      });
      const cxInitial = socket.last("codex_turn_start");
      const cxOriginalId = cxInitial.clientUserMessageId;
      socket.deliver({ type: "codex_turn_start_result", v: 2, id: cxInitial.id, status: "failed", error: "uncertain" });
      await Promise.resolve();
      await Promise.resolve();

      store.openDetail(codexItem);
      socket.deliver(stopList((await reachAttach(socket, codexItem)).id, codexItem));
      await Promise.resolve();
      expect(socket.sent.filter(f => f.type === "codex_turn_start")).toHaveLength(1);
      expect(store.chat.apiRestore()?.texts).toEqual(["Codex初回"]);

      // 確認カード自動生成を途中でオンにしても、手動再送時は元の wire text を維持する (H-3)
      store.chat.review.setAuto(true);
      const cxRetry = store.chat.send("Codex初回");
      await Promise.resolve();
      const cxRetryFrame = socket.last("codex_turn_start");
      expect(cxRetryFrame.clientUserMessageId).toBe(cxOriginalId);
      expect(cxRetryFrame.explicitRetry).toBe(true);
      expect(cxRetryFrame.text).toBe(cxInitial.text);
      socket.deliver({ type: "codex_turn_start_result", v: 2, id: cxRetryFrame.id, status: "started" });
      await expect(cxRetry).resolves.toBe(true);
      store.chat.review.setAuto(false);
      store.closeDetail();

      // 2) 前面初回送信中に閉じる -> 再オープンして接続完了 -> 元の送信が失敗 -> 開いている画面へ即復元 (NEW-M-1)
      const fgItem = {
        ...apiRow("fg-reopen"),
        key: "claude:fg-reopen",
        sessionId: "fg-reopen",
        sessionName: "fg-reopen",
        api: false,
        executionRoute: undefined,
      };
      store.chat.queueInitialMessage(fgItem.key, "再オープン復元テスト", { sessionName: "fg-reopen" });
      store.openDetail(fgItem);
      socket.deliver(stopList((await reachAttach(socket, fgItem)).id, fgItem));
      await Promise.resolve();
      const firstFgSend = socket.last("chat_send");
      expect(firstFgSend.text).toBe("再オープン復元テスト");

      // 応答が返る前に一度閉じてすぐ開き直す
      store.closeDetail();
      store.openDetail(fgItem);
      socket.deliver(stopList((await reachAttach(socket, fgItem)).id, fgItem));
      await Promise.resolve();

      // 最初の前面送信が失敗して返る -> 開いている現在の会話へ即座に復元されること
      socket.deliver({ type: "chat_send_result", v: 2, id: firstFgSend.id, status: "failed", error: "rpc_timeout" });
      await Promise.resolve();
      await Promise.resolve();
      expect(store.chat.apiRestore()?.texts).toEqual(["再オープン復元テスト"]);
      store.closeDetail();

      // 3) 前面初回送信中に閉じる -> 再オープン -> 元の送信が成功した場合は誤って下書き復元しないこと
      const fgOkItem = {
        ...apiRow("fg-reopen-ok"),
        key: "claude:fg-reopen-ok",
        sessionId: "fg-reopen-ok",
        sessionName: "fg-reopen-ok",
        api: false,
        executionRoute: undefined,
      };
      store.chat.queueInitialMessage(fgOkItem.key, "再オープン成功テスト", { sessionName: "fg-reopen-ok" });
      store.openDetail(fgOkItem);
      socket.deliver(stopList((await reachAttach(socket, fgOkItem)).id, fgOkItem));
      await Promise.resolve();
      const firstOkSend = socket.last("chat_send");
      store.closeDetail();
      store.openDetail(fgOkItem);
      socket.deliver(stopList((await reachAttach(socket, fgOkItem)).id, fgOkItem));
      await Promise.resolve();
      const restoreTokenBefore = store.chat.apiRestore()?.token;
      socket.deliver({ type: "chat_send_result", v: 2, id: firstOkSend.id, status: "accepted" });
      await Promise.resolve();
      await Promise.resolve();
      expect(store.chat.apiRestore()?.token).toBe(restoreTokenBefore);
    } finally { store.dispose(); }
  });

  it("初回全履歴再送中は historyLoading で隠し、pc:history-done で一括公開する", async () => {
    const { store, socket } = setup();
    try {
      const row = item("agy-chat", "agy");
      store.openDetail(row);
      const attach = await reachAttach(socket, row);
      socket.deliver(stopList(attach.id, row));
      await Promise.resolve();
      socket.deliver(line("pc:history-begin", ""));
      socket.deliver(line("old-1", "古い発言"));
      socket.deliver(line("old-2", "最新の返信"));
      expect(store.chat.historyLoading()).toBe(true);
      expect(store.chat.rows()).toEqual([]);

      socket.deliver(line("pc:history-done", "1700000000000"));
      expect(store.chat.historyLoading()).toBe(false);
      expect(store.chat.rows().map(r => r.kind === "text" && r.text)).toEqual(["古い発言", "最新の返信"]);
    } finally { store.dispose(); }
  });

  it("anchorMissing 時は次のホスト由来行へアンカーを飛ばして遡り読み込みを継続する", async () => {
    const { store, socket } = setup();
    try {
      const row = item("skip-anchor");
      store.openDetail(row);
      const attach = await reachAttach(socket, row, [
        JSON.stringify(line("missing-id", "合成行")),
        JSON.stringify(line("valid-id", "有効行")),
      ], true);
      socket.deliver(stopList(attach.id, row));
      await Promise.resolve();

      const loading = store.chat.older();
      const firstReq = socket.last("history_page_request");
      expect(firstReq).toMatchObject({ beforeStreamId: "missing-id", limit: 48 });
      socket.deliver({ type: "history_page_response", v: 2, id: firstReq.id, lines: [], hasMore: false, hostNowMs: 12_000, anchorMissing: true });
      await vi.waitFor(() => expect(socket.last("history_page_request").beforeStreamId).toBe("valid-id"));
      const secondReq = socket.last("history_page_request");
      socket.deliver({
        type: "history_page_response", v: 2, id: secondReq.id,
        lines: [JSON.stringify(line("earlier-id", "さらに過去"))], hasMore: false, hostNowMs: 12_000,
      });
      await loading;
      expect(store.chat.rows().map(r => r.kind === "text" && r.text)).toEqual(["さらに過去", "合成行", "有効行"]);
      expect(store.chat.error()).toBeUndefined();
    } finally { store.dispose(); }
  });

  it("agy の作業中に処理状態・ツール実行・応答ストリームで liveActivity が更新される", async () => {
    const { store, socket } = setup();
    try {
      const row = item("agy-live", "agy");
      store.openDetail(row);
      const attach = await reachAttach(socket, row);
      socket.deliver(stopList(attach.id, row));
      await Promise.resolve();

      socket.deliver({ type: "session_processing_state", v: 2, session: "agy-live", active: true });
      expect(store.chat.liveActivity()).toMatchObject({ active: true, phase: "thinking", toolCount: 0 });

      socket.deliver({ type: "tool_activity", v: 2, activity: { id: "t1", name: "run_command", label: "npm test" } });
      expect(store.chat.liveActivity()).toMatchObject({ active: true, phase: "tool", lastToolLabel: "npm test", toolCount: 1 });

      socket.deliver(line("stream-1", "確認中…", false));
      expect(store.chat.liveActivity()).toMatchObject({ active: true, phase: "responding", toolCount: 1 });

      socket.deliver({ type: "session_processing_state", v: 2, session: "agy-live", active: false });
      expect(store.chat.liveActivity()).toMatchObject({ active: false, toolCount: 0 });
    } finally { store.dispose(); }
  });

  it("新規会話の仮キーから正式 ID とタイトルへ自動更新されても詳細トークンを維持する", async () => {
    const { store, socket } = setup();
    try {
      const provisional: SessionListItem = {
        ...item("web-new-1"),
        key: sessionKey("claude", "web-new-1"),
        sessionId: "web-new-1",
        sessionName: "web-new-1",
        title: "新しい会話",
      };
      store.registerNewSession(provisional);
      store.openDetail(provisional);
      const tokenBefore = store.detailToken();
      expect(store.detail()?.title).toBe("新しい会話");

      const listReq = socket.last("claude_session_list_request");
      socket.deliver({
        type: "claude_session_list_response",
        v: 2,
        id: listReq.id,
        liveSessionsResolved: true,
        claudeSessions: [{
          sessionId: "real-uuid-1",
          cwd: "/work",
          title: "自動生成された会話タイトル",
          hasProviderTitle: true,
          agent: "claude",
          liveSessionName: "web-new-1",
        }],
      });
      await Promise.resolve();
      expect(store.detail()?.sessionId).toBe("real-uuid-1");
      expect(store.detail()?.title).toBe("自動生成された会話タイトル");
      expect(store.detailToken()).toBe(tokenBefore);
    } finally { store.dispose(); }
  });

  it("フラット形式の tool_activity が履歴ページとライブ受信の両方でタイムラインと liveActivity に反映される", async () => {
    const { store, socket } = setup();
    try {
      const row = item("chat-todo", "claude");
      store.openDetail(row);
      const reattach = await reachAttach(socket, row, [
        JSON.stringify({
          type: "tool_activity", v: 1, id: "t-hist-todo", name: "TodoWrite", label: "Todoを更新しました",
          todos: [{ content: "設計", status: "completed" }, { content: "実装", status: "in_progress" }],
        }),
      ]);
      socket.deliver(stopList(reattach.id, row));
      await Promise.resolve();

      expect(store.chat.rows()).toEqual([{
        kind: "tool",
        id: "t-hist-todo",
        tool: {
          id: "t-hist-todo", name: "TodoWrite", label: "Todoを更新しました",
          todos: [{ content: "設計", status: "completed" }, { content: "実装", status: "in_progress" }],
        },
      }]);

      socket.deliver({ type: "session_processing_state", v: 2, session: "chat-todo", active: true, startedAtMs: Date.now() - 15_000 });
      socket.raw(JSON.stringify({
        type: "tool_activity", v: 1, id: "t-live-bash", name: "Bash", label: "実行 npm test", command: "npm test",
      }) + "\n");
      expect(store.chat.rows()).toHaveLength(2);
      expect(store.chat.liveActivity()).toMatchObject({
        active: true, phase: "tool", lastToolLabel: "実行 npm test", toolCount: 1,
      });
    } finally { store.dispose(); }
  });

  it("session_processing_state.startedAtMs を引き継ぎ、会話の閉じ直しでタイマーが 0s に戻らず、startedAtMs 欠落時は現在時刻を捏造しない", async () => {
    const { store, socket } = setup();
    try {
      const turnStart = Date.now() - 45_000;
      const row = item("agy-timer", "agy");

      // 会話を開く前にホストから処理中と開始時刻を受け取る
      socket.deliver({ type: "session_processing_state", v: 2, session: "agy-timer", active: true, startedAtMs: turnStart });
      store.openDetail({ ...row, busy: true });
      expect(store.chat.liveActivity().active).toBe(true);
      expect(store.chat.liveActivity().startedAt).toBe(turnStart);

      const attach1 = await reachAttach(socket, row);
      socket.deliver(stopList(attach1.id, row));
      await Promise.resolve();
      socket.deliver({ type: "session_processing_state", v: 2, session: "agy-timer", active: true, startedAtMs: turnStart });
      socket.raw(JSON.stringify({ type: "tool_activity", v: 1, id: "t-1", name: "Bash", label: "npm test" }) + "\n");
      expect(store.chat.liveActivity()).toMatchObject({
        active: true, phase: "tool", startedAt: turnStart, toolCount: 1, lastToolLabel: "npm test",
      });

      // 一度閉じて開き直しても startedAt・phase・toolCount を維持する
      store.closeDetail();
      store.openDetail({ ...row, busy: true });
      expect(store.chat.liveActivity()).toMatchObject({
        active: true, phase: "tool", startedAt: turnStart, toolCount: 1, lastToolLabel: "npm test",
      });

      // WS 切断等で active: false を取りこぼした場合でも、busy: false の会話を開けば古い進行中状態を破棄して誤復元しない
      store.closeDetail();
      store.openDetail({ ...row, busy: false });
      expect(store.chat.liveActivity().active).toBe(false);
      expect(store.chat.liveActivity().startedAt).toBeUndefined();

      // 閉じている間に active: false が届いたら保存済みの進行中状態を消す
      store.openDetail({ ...row, busy: true });
      const attach2 = await reachAttach(socket, row);
      socket.deliver(stopList(attach2.id, row));
      await Promise.resolve();
      socket.deliver({ type: "session_processing_state", v: 2, session: "agy-timer", active: true, startedAtMs: turnStart });
      store.closeDetail();
      socket.deliver({ type: "session_processing_state", v: 2, session: "agy-timer", active: false });
      store.openDetail(row);
      expect(store.chat.liveActivity().active).toBe(false);
      expect(store.chat.liveActivity().startedAt).toBeUndefined();

      // 旧ホスト（startedAtMs なし）で途中参加した場合は Date.now() を捏造しない
      const legacy = item("agy-legacy", "agy");
      store.openDetail({ ...legacy, busy: true });
      expect(store.chat.liveActivity().active).toBe(true);
      expect(store.chat.liveActivity().startedAt).toBeUndefined();
      const attachLegacy = await reachAttach(socket, legacy);
      socket.deliver(stopList(attachLegacy.id, legacy));
      await Promise.resolve();
      socket.deliver({ type: "session_processing_state", v: 2, session: "agy-legacy", active: true });
      expect(store.chat.liveActivity().active).toBe(true);
      expect(store.chat.liveActivity().startedAt).toBeUndefined();
    } finally { store.dispose(); }
  });

  it("会話を開いた直後に SessionActivity のライブ pane_preview を初期シードする", async () => {
    const { store, socket } = setup();
    try {
      const row = item("chat-preview", "claude");
      const frame = {
        type: "pane_preview", v: 2, session: "chat-preview", seq: 7, active: true,
        text: "✢ Thinking… (42s · esc to interrupt)",
      } as const;
      socket.deliver(frame);
      store.openDetail({ ...row, busy: true });
      expect(store.chat.preview()).toEqual(frame);
      expect(store.chat.previewFresh()).toBe(true);
    } finally { store.dispose(); }
  });
});
