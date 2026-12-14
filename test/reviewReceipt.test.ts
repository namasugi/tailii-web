import { describe, expect, it } from "vitest";
import { ChatTimeline, type ChatReviewReceipt } from "../src/domain/chatTimeline";
import type { ChatRole, MessageOf } from "../src/protocol/messages";

const echoText = "確認カードの結果です。\nボタンを大きくする";

function output(streamId: string, text: string, role: ChatRole = "user", eof = true): MessageOf<"chat_output"> {
  return { type: "chat_output", v: 2, streamId, role, text, eof };
}

function receipt(deckId = "first", text = echoText, minute = 0): ChatReviewReceipt {
  return { deckId, cards: [{ id: "button", title: "保存ボタン" }],
    result: { answeredAt: new Date(Date.UTC(2026, 11, 12, 10, minute)).toISOString(),
      requestId: "result-" + deckId, text, answers: [{ cardId: "button", verdict: "fix", reasons: ["ボタンを大きくする"] }] } };
}

describe("会話の確認カード受領結果", () => {
  it("先に届いたホストの発話を会話順を保ったままカードの回答に置換する", () => {
    const timeline = new ChatTimeline();
    timeline.receive(output("before", "確認して", "assistant"));
    timeline.receive(output("echo", echoText));
    timeline.receive(output("after", "直します", "assistant"));
    timeline.recordReview(receipt());
    expect(timeline.list().map(row => [row.kind, row.id])).toEqual([
      ["text", "before"], ["review", "review:first"], ["text", "after"],
    ]);
  });

  it("回答が先に届いても同じカードや遅れて届いたエコーを二重表示しない", () => {
    const timeline = new ChatTimeline();
    timeline.recordReview(receipt());
    expect(timeline.list().map(row => row.id)).toEqual(["review:first"]);
    timeline.receive(output("echo", echoText.replace("\n", "\r\n")));
    timeline.recordReview(receipt());
    expect(timeline.list().map(row => row.id)).toEqual(["review:first"]);
  });

  it("履歴のエコーを照合し、別の発話、アシスタントの繰り返し、別会話はそのままにする", () => {
    const timeline = new ChatTimeline();
    const another = new ChatTimeline();
    timeline.recordReview(receipt());
    timeline.addPage([output("quoted", echoText, "assistant"), output("echo", echoText),
      output("note", "同じ文字列を含む別の発話\n" + echoText)].map(row => JSON.stringify(row)), "older");
    another.receive(output("regular", echoText));
    expect(timeline.list().map(row => row.id)).toEqual(["quoted", "review:first", "note"]);
    expect(another.list().map(row => row.id)).toEqual(["regular"]);
  });

  it("同じ本文の回答も発話1件ずつに照合し、すでに対応が分かった通常発話の位置をずらさない", () => {
    const timeline = new ChatTimeline();
    const allOK = "全部 OK です。";
    timeline.receive(output("first-echo", allOK));
    timeline.recordReview(receipt("first", allOK, 0));
    timeline.list();
    timeline.receive(output("second-echo", allOK));
    timeline.recordReview(receipt("second", allOK, 1));
    timeline.list();
    timeline.receive(output("ordinary", allOK));
    expect(timeline.list().map(row => row.id)).toEqual(["review:first", "review:second", "ordinary"]);
  });
});
