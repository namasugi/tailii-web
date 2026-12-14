import { afterEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT_USAGE_SCOPES, type AccountUsageResponse, type ControlMessage, type MessageOf } from "../src/protocol/messages";
import { fetchAccountUsage, resolveDefaultWsUrl, WsClient, type SocketLike } from "../src/protocol/wsClient";
import { createAppStore } from "../src/stores/appStore";

class TestSocket implements SocketLike {
  readyState = 0;
  onopen: SocketLike["onopen"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  onmessage: SocketLike["onmessage"] = null;
  frames: string[] = [];

  open(hello = true): void {
    this.readyState = 1;
    this.onopen?.(new Event("open"));
    if (hello) this.message({ type: "channel_hello", v: 2, maxVersion: 2 });
  }

  send(data: string): void {
    this.frames.push(data);
  }

  close(): void {
    this.readyState = 3;
  }

  fail(): void {
    this.close();
    this.onerror?.(new Event("error"));
  }

  message(message: ControlMessage): void {
    this.raw(JSON.stringify(message));
  }

  raw(data: string): void {
    this.onmessage?.(new MessageEvent("message", { data }));
  }

  sent(): ControlMessage[] {
    return this.frames.map((frame) => JSON.parse(frame));
  }
}

const notice = (id: string): ControlMessage => ({ type: "task_notification", v: 2, id, session: "demo",
  kind: "turn_done", taskReason: "finished", title: "完了", body: "処理が完了しました。" });
const usageResponse = (id: string, fields: Partial<AccountUsageResponse> = {}): AccountUsageResponse => ({
  type: "account_usage_response", v: 2, id, ...fields,
});

function setup() {
  const sockets: TestSocket[] = [];
  const onMessage = vi.fn();
  const onStatus = vi.fn();
  const onUnrecoveredError = vi.fn();
  const client = new WsClient({
    url: "ws://localhost/ws",
    createSocket: () => {
      const socket = new TestSocket();
      sockets.push(socket);
      return socket;
    },
    onMessage, onStatus, onUnrecoveredError,
  });
  client.connect();
  const current = () => sockets.at(-1)!;
  return { client, sockets, current, onMessage, onStatus, onUnrecoveredError };
}

afterEach(() => vi.useRealTimers());

describe("ホストへの WebSocket 接続", () => {
  it("ページの接続先を使い、最初にバージョンと機能を名乗る", () => {
    expect(resolveDefaultWsUrl({ protocol: "http:", host: "localhost:1234" })).toBe("ws://localhost:1234/ws");
    expect(resolveDefaultWsUrl({ protocol: "https:", host: "demo.example.invalid" })).toBe("wss://demo.example.invalid/ws");
    const { client, current, onStatus } = setup();
    current().open();
    expect(onStatus.mock.calls).toEqual([["connecting"], ["connected"]]);
    expect(current().sent()).toEqual([{
      type: "channel_hello", v: 2, maxVersion: 2, hostNotices: true, workdirChange: 1,
      modelFallback: 1, codexConfirmedPermissions: 1, autoCompactWindow: 1, reviewCards: 1,
    }]);
    expect(current().frames[0]?.endsWith("\n")).toBe(true);
    client.disconnect();
  });

  it("壊れた行と未知の型を読み飛ばし、分割された JSON はつなぎ直す", () => {
    const { client, current, onMessage } = setup();
    current().open();
    const first = notice("first");
    const second = notice("second");
    current().raw(`壊れた行\r\n{"type":"unsupported","v":2}\n{"type":"host_notices","v":2,"entries":null}\n${JSON.stringify(first)}\n`);
    const secondLine = JSON.stringify(second);
    current().raw(secondLine.slice(0, 28));
    current().raw(secondLine.slice(28) + "\n");
    current().raw("{incomplete:");
    current().message(notice("third"));
    expect(onMessage.mock.calls.slice(1)).toEqual([[first], [second], [notice("third")]]);
    client.disconnect();
  });

  it("会話の開始・終了を通知し、不正な生存状態を無視する", () => {
    const { client, current, onMessage } = setup();
    current().open();
    const started = { type: "session_liveness_event", v: 2, session: "demo", alive: true } as const;
    const ended = { ...started, alive: false };
    current().raw([
      JSON.stringify(started),
      JSON.stringify({ ...started, alive: "false" }),
      JSON.stringify({ ...started, session: null }),
      JSON.stringify(ended),
    ].join("\n"));
    expect(onMessage.mock.calls.slice(1)).toEqual([[started], [ended]]);
    client.disconnect();
  });

  it("同じIDの複数応答を通知し、完了応答で要求だけを終了する", async () => {
    const { client, current } = setup();
    current().open();
    const id = client.makeId();
    const onResponse = vi.fn();
    const subscribed = vi.fn();
    const unsubscribe = client.subscribeResponse(id, subscribed);
    const result = client.request({ type: "session_search_request", v: 2, id, query: "地図" }, 1000, {
      accept: (message) => message.type === "session_search_response" && message.complete !== false, onResponse,
    });
    const partial = { type: "session_search_response", v: 2, id, complete: false, results: [] } as const;
    const complete: ControlMessage = { ...partial, complete: true, results: [] };
    current().message({ ...partial, id: "different", results: [] });
    current().message({ ...partial, results: [] });
    current().message(complete);
    await expect(result).resolves.toEqual(complete);
    current().message(complete);
    unsubscribe();
    current().message(complete);
    expect(onResponse).toHaveBeenCalledTimes(2);
    expect(subscribed).toHaveBeenCalledTimes(3);
    client.disconnect();
  });

  it("エラー・期限切れ・手動切断で要求を解放する", async () => {
    vi.useFakeTimers();
    const { client, current } = setup();
    current().open();
    const message = { type: "session_list_request", v: 2, id: client.makeId() } as const;
    const error = expect(client.request(message)).rejects.toThrow("照会できません。");
    current().message({ type: "error", v: 2, id: message.id, code: "unavailable", message: "照会できません。" });
    await error;
    const timeout = expect(client.request(message, 100)).rejects.toThrow("時間内に");
    await vi.advanceTimersByTimeAsync(100);
    await timeout;
    const cancelled = expect(client.request(message)).rejects.toThrow("終了しました");
    client.disconnect();
    await cancelled;
    await expect(client.request(message)).rejects.toThrow("接続していません");
  });

  it("再接続の間隔を最大15秒まで広げ、条件が揃ったとき一度だけ通知する", () => {
    vi.useFakeTimers();
    const { client, sockets, current, onUnrecoveredError } = setup();
    current().open();
    current().fail();
    for (const wait of [1000, 2000, 4000, 8000, 15000, 15000]) {
      const length = sockets.length;
      vi.advanceTimersByTime(wait - 1);
      expect(sockets).toHaveLength(length);
      vi.advanceTimersByTime(1);
      expect(sockets).toHaveLength(length + 1);
      current().fail();
      if (length < 5) expect(onUnrecoveredError).not.toHaveBeenCalled();
    }
    expect(onUnrecoveredError).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(15_000);
    current().open();
    current().fail();
    const length = sockets.length;
    vi.advanceTimersByTime(1000);
    expect(sockets).toHaveLength(length + 1);
    client.disconnect();
    vi.advanceTimersByTime(60_000);
    expect(sockets).toHaveLength(length + 1);
    expect(onUnrecoveredError).toHaveBeenCalledTimes(1);
  });

  it("30秒経っても最初の切断を再接続の失敗に数えない", () => {
    vi.useFakeTimers();
    const { client, current, onUnrecoveredError } = setup();
    current().open();
    current().fail();
    // 1回目と2回目は応答なし。接続タイムアウトを過ぎてから失敗に数える。
    vi.advanceTimersByTime(33_000);
    expect(onUnrecoveredError).not.toHaveBeenCalled();
    vi.advanceTimersByTime(4_000);
    current().fail();
    expect(onUnrecoveredError).toHaveBeenCalledTimes(1);
    client.disconnect();
  });
});

describe("使用量の段階取得", () => {
  it("初回の部分応答を先に渡し、待機中の取得元だけ別のIDで取得する", async () => {
    const { client, current } = setup();
    current().open();
    const onPending = vi.fn();
    const onResponse = vi.fn();
    const result = fetchAccountUsage(client, { v: 2, onPending, onResponse });
    const initial = current().sent()[1]!;
    expect(initial).toMatchObject({ type: "account_usage_request", partial: true });
    expect([...onPending.mock.calls[0]![0]]).toEqual([...ACCOUNT_USAGE_SCOPES]);
    if (initial.type !== "account_usage_request") throw new Error("初回の使用量要求がありません");
    const partial = usageResponse(initial.id, { pending: ["agy", "codex"], host: { hostVersion: "1.0" } });
    current().message(partial);
    await vi.waitFor(() => expect(current().frames).toHaveLength(4));
    expect(onResponse).toHaveBeenCalledWith(partial, undefined);
    const scoped = current().sent().filter((message): message is MessageOf<"account_usage_request"> => message.type === "account_usage_request" && message.scope !== undefined);
    expect(scoped.map((message) => message.scope)).toEqual(["agy", "codex"]);
    expect(new Set([initial.id, ...scoped.map((message) => message.id)]).size).toBe(3);
    const agy = scoped[0]!;
    const codex = scoped[1]!;
    current().message(usageResponse(codex.id, { scope: "codex", codex: { weeklyPercent: 42 } }));
    await vi.waitFor(() => expect(onPending).toHaveBeenLastCalledWith(new Set(["agy"])));
    current().message(usageResponse(agy.id, { scope: "agy", agy: { groups: [] } }));
    await result;
    expect(onResponse.mock.calls.map((call) => call[1])).toEqual([undefined, "codex", "agy"]);
    expect(onPending).toHaveBeenLastCalledWith(new Set());
    client.disconnect();
  });
});

it("初回は現在のオリジンに接続し、デモを選ぶと接続を閉じて選択を保存する", () => {
  const saved = new Map<string, string>();
  const socket = new TestSocket();
  const createSocket = vi.fn((_url: string) => socket);
  const store = createAppStore({
    storage: { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => { saved.set(key, value); } },
    location: { protocol: "https:", host: "demo-box.tail0000.ts.net" },
    createSocket,
  });
  try {
    store.start();
    expect(createSocket.mock.calls).toEqual([["wss://demo-box.tail0000.ts.net/ws"]]);
    store.setDemo(true);
    expect(socket.readyState).toBe(3);
    expect(store.demo()).toBe(true);
    expect(saved.get("tailii.web.demo.v1")).toBe("true");
    expect(store.items().length).toBeGreaterThan(0);
  } finally {
    store.dispose();
  }
});
