import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { summarizeReviewDeck, type ReviewAnswer, type ReviewDeck } from "../src/domain/reviewCards";
import { sessionKey, type SessionListItem } from "../src/domain/sessionFilters";
import type { ControlMessage, MessageOf } from "../src/protocol/messages";
import { decodeWireMessage, WsClient, type SocketLike } from "../src/protocol/wsClient";
import { createChatStore } from "../src/stores/chatStore";
import { createReviewStore, visibleChatText } from "../src/stores/reviewStore";

class Socket implements SocketLike {
  readyState = 1;
  onopen: SocketLike["onopen"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  onmessage: SocketLike["onmessage"] = null;
  sent: ControlMessage[] = [];

  send(data: string): void { this.sent.push(JSON.parse(data) as ControlMessage); }
  close(): void { this.readyState = 3; }

  receive(message: ControlMessage): void {
    this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(message) }));
  }

  last<T extends ControlMessage["type"]>(type: T): MessageOf<T> {
    const message = [...this.sent].reverse().find(value => value.type === type);
    expect(message, type).toBeDefined();
    return message as MessageOf<T>;
  }
}

function memoryStorage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) };
}

function connection(receive?: (message: ControlMessage) => void) {
  const ws = new Socket();
  const client = new WsClient({ url: "ws://fixture.invalid", createSocket: () => ws, onMessage: receive });
  client.connect();
  ws.onopen?.(new Event("open"));
  ws.receive({ type: "channel_hello", v: 2, maxVersion: 2, reviewCards: 1 });
  return { ws, client };
}

const openItem: SessionListItem = {
  key: "codex:codex-one", sessionId: "codex-one", sessionName: "session-a", agent: "codex", cwd: "/work",
  title: "保存の文言", live: true, peerLive: false, peerBridged: false, busy: false, turn: false, worktree: false,
  api: false, unread: false, pinned: false, running: 0,
};
const date = "2026-12-01T08:00:00.000Z";
const openDeck: ReviewDeck = {
  deckId: "rc-example", conversation: "session-a", conversationId: "codex-one", title: "保存の文言",
  state: "open", createdAt: date, updatedAt: date,
  cards: [{
    id: "finish-label", kind: "text", title: "保存のボタン", ask: "保存後の動作が伝わりますか？",
    show: [{ type: "text", text: "保存して閉じる" }], options: ["「保存」だけにする"],
  }],
};
const openSummary = summarizeReviewDeck(openDeck);
const answers: ReviewAnswer[] = [{ cardId: "finish-label", verdict: "fix", note: "左側の文字も合わせる。", reasons: ["「保存」だけにする"] }];

function change(deck: ReviewDeck): MessageOf<"review_cards_changed"> {
  return { type: "review_cards_changed", v: 2, conversation: deck.conversation, conversationId: deck.conversationId, deck: summarizeReviewDeck(deck) };
}

describe("確認カードのワイヤー", () => {
  it("既存ホストの正本の一覧・詳細・回答・通知を読み取る", () => {
    const localUrl = new URL("./fixtures/review-cards-v1.ndjson", import.meta.url);
    const localRaw = readFileSync(localUrl, "utf8");
    const canonicalUrl = new URL("../../protocol/review-cards-v1.ndjson", import.meta.url);
    if (existsSync(canonicalUrl)) {
      expect(localRaw).toBe(readFileSync(canonicalUrl, "utf8"));
    }
    const fixtures = localRaw.trim().split("\n");
    for (const line of fixtures.filter(value => /"type":"review_cards_(changed|list_response|get_response|answer_result)"/.test(value))) {
      expect(decodeWireMessage(line)).toBeDefined();
    }
    expect(decodeWireMessage(JSON.stringify({ ...change(openDeck), conversationId: "別の会話" }))).toBeUndefined();
    const malformed = { type: "review_cards_get_response", v: 2, id: "get", deck: { ...openDeck, cards: [null] } };
    expect(decodeWireMessage(JSON.stringify(malformed))).toBeUndefined();
  });
});

describe("会話ごとの確認カード", () => {
  it("タスクに紐づく会話では保存済みの自動生成設定を使わず、デモでも手動でカードを作れる", () => {
    const review = createReviewStore(() => undefined, () => 2, () => true, () => true,
      async () => true, () => {}, {});
    review.select(openItem);
    review.setAuto(true);
    review.select({ ...openItem, taskId: "task-1" });
    expect(review.supported()).toBe(true);
    expect(review.canSetAuto()).toBe(false);
    review.setAuto(true);
    expect(review.auto()).toBe(false);
    review.completeDemoTurn();
    expect(review.summary()).toBeUndefined();
    review.completeDemoTurn("manual");
    expect(review.summary()?.state).toBe("open");
  });

  it("既定をオフとし、自動生成の指示を通常発話にだけ添え、同じ会話で設定を復元する", async () => {
    const storage = memoryStorage();
    const create = (endpoint: string) => createReviewStore(() => undefined, () => 2, () => false, () => true,
      async () => true, () => {}, { storage, endpoint: () => endpoint, hostSupports: () => true });
    const review = create("ws-one");
    review.select(openItem);
    expect(review.auto()).toBe(false);
    expect(review.wireText("続けて")).toBe("続けて");
    review.setAuto(true);
    const outgoing = review.wireText("ボタンを直して");
    expect(outgoing).toContain("tailii-host review put --conversation 'session-a' --json");
    expect(outgoing).toContain("<!doctype html>");
    expect(visibleChatText(outgoing)).toBe("ボタンを直して");
    expect(review.wireText("/effort high")).toBe("/effort high");
    const reopened = create("ws-one");
    reopened.select(openItem);
    expect(reopened.auto()).toBe(true);
    reopened.select({ ...openItem, key: "codex:other" });
    expect(reopened.auto()).toBe(false);
    const otherHost = create("ws-two");
    otherHost.select(openItem);
    expect(otherHost.auto()).toBe(false);
  });

  it("別の会話の通知を無視し、到着した最新カードより前の一覧結果を表示しない", async () => {
    const { ws, client } = connection();
    const review = createReviewStore(() => client, () => 2, () => false, () => true, async () => true, () => {}, { hostSupports: () => true });
    try {
      review.select(openItem);
      const refreshing = review.refresh();
      const list = ws.last("review_cards_list_request");
      expect(list.conversationIds).toEqual([openItem.sessionId]);
      review.changed(change({ ...openDeck, conversationId: "別会話" }));
      expect(review.summary()).toBeUndefined();
      review.changed(change(openDeck));
      ws.receive({ type: "review_cards_list_response", v: 2, id: list.id, decks: [] });
      await refreshing;
      expect(review.summary()).toEqual(openSummary);
      const opening = review.open();
      const get = ws.last("review_cards_get_request");
      ws.receive({ type: "review_cards_get_response", v: 2, id: get.id, deck: { ...openDeck, conversationId: "別会話" } });
      await opening;
      expect(review.deck()).toBeUndefined();
      expect(review.error()).toContain("照合");
    } finally {
      client.disconnect();
    }
  });

  it("未確定の回答を再試行するとき、作り直したクライアントでも同じIDと内容を使う", async () => {
    const storage = memoryStorage();
    const { ws, client } = connection();
    const create = () => createReviewStore(() => client, () => 2, () => false, () => true, async () => true, () => {},
      { storage, hostSupports: () => true });
    async function read() {
      const review = create();
      review.select(openItem);
      review.changed(change(openDeck));
      const opening = review.open();
      const get = ws.last("review_cards_get_request");
      ws.receive({ type: "review_cards_get_response", v: 2, id: get.id, deck: openDeck });
      await opening;
      return review;
    }
    try {
      const initial = await read();
      const sending = initial.answer(answers);
      const submit = ws.last("review_cards_answer");
      expect(submit.answers).toEqual(answers);
      ws.receive({ type: "review_cards_answer_result", v: 2, requestId: submit.requestId, deckId: submit.deckId,
        ok: false, error: { code: "delivery_unknown", message: "接続が切れました。" } });
      await expect(sending).resolves.toBe(false);
      expect(initial.retryAvailable()).toBe(true);
      const reloaded = await read();
      expect(reloaded.retryAvailable()).toBe(true);
      const retrying = reloaded.retry();
      expect(ws.last("review_cards_answer")).toEqual(submit);
      ws.receive({ type: "review_cards_answer_result", v: 2, requestId: submit.requestId, deckId: submit.deckId, ok: true,
        result: { requestId: submit.requestId, answers, text: "回答", answeredAt: date } });
      await expect(retrying).resolves.toBe(true);
      expect(reloaded.deck()?.state).toBe("answered");
      expect(reloaded.retryAvailable()).toBe(false);
    } finally {
      client.disconnect();
    }
  });

  it("会話の初回登録通知を、生存する新規セッションの安定IDで照合する", async () => {
    let chat: ReturnType<typeof createChatStore>;
    const { ws, client } = connection(message => chat?.receive(message));
    chat = createChatStore(() => client, () => 2, () => false, () => {}, () => {}, { hostSupports: () => true });
    try {
      chat.open({ ...openItem, key: sessionKey("codex", "session-a"), sessionId: "session-a" });
      ws.receive(change(openDeck));
      const listed = ws.last("session_list_request");
      ws.receive({ type: "session_list_response", v: 2, id: listed.id,
        sessions: [{ name: "session-a", providerSessionId: "codex-one", cwd: "/work", agent: "codex", alive: true }] });
      await Promise.resolve();
      await Promise.resolve();
      const cards = ws.last("review_cards_list_request");
      expect(cards.conversationIds).toEqual(["codex-one"]);
      ws.receive({ type: "review_cards_list_response", v: 2, id: cards.id, decks: [openSummary] });
      await Promise.resolve();
      expect(chat.review.summary()).toEqual(openSummary);
    } finally {
      chat.leave();
      client.disconnect();
    }
  });

  it("デモのカードがすぐ開き、元の会話に省略しなかった指摘を送り返す", async () => {
    const messages: string[] = [];
    const review = createReviewStore(() => undefined, () => 2, () => true, () => true,
      async () => true, text => messages.push(text), {});
    review.select({ ...openItem, key: "codex:demo-export", sessionId: "demo-export" });
    expect(review.summary()?.state).toBe("open");
    await review.open();
    const [first, second] = review.deck()!.cards;
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    await expect(review.answer([{ cardId: first!.id, verdict: "fix", note: "重なりを浅くする。" },
      { cardId: second!.id, verdict: "skip" }])).resolves.toBe(true);
    expect(messages[0]).toContain("重なりを浅くする。");
    expect(messages[0]).toContain("未確認");
  });
});
