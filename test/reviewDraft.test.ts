import { describe, expect, it, vi } from "vitest";
import type { ReviewCard } from "../src/domain/reviewCards";
import {
  buildReviewAnswers, readReviewDrafts, reviewCommentLimit, reviewFixDetails, saveReviewDrafts, swipeVerdict,
} from "../src/domain/reviewDraft";

const card: ReviewCard = {
  id: "button", kind: "look", title: "再生ボタン", ask: "この大きさでいい？", options: ["大きくする", "位置を下げる"],
  show: [{ type: "html", path: "/review/show.html", bytes: 100, mime: "text/html" }],
};

describe("確認カードの下書き", () => {
  it("端末幅と速度に合わせて横払いを判定し、縦の動きと短いタップを通す", () => {
    expect(swipeVerdict(-98, 12, 550, 340)).toBe("fix");
    expect(swipeVerdict(96, 12, 550, 340)).toBe("ok");
    expect(swipeVerdict(43, 6, 54, 340)).toBe("ok");
    expect(swipeVerdict(100, 110, 100, 340)).toBeUndefined();
    expect(swipeVerdict(-33, 1, 20, 340)).toBeUndefined();
    expect(swipeVerdict(43, 6, 550, 340)).toBeUndefined();
  });

  it("選んだ指摘と任意のコメントに、表示中の素材内の位置を添える", () => {
    const pin = { x: 50.2, y: 78.6, asset: "show-0", label: "再生ボタン" };
    expect(buildReviewAnswers([card], { button: {
      verdict: "fix", reasons: ["大きくする", "不明な理由", "位置・ずれ"], comment: "指を離す時に押しにくい", pin,
    } })).toEqual([{
      cardId: "button", verdict: "fix", reasons: ["大きくする", "位置・ずれ"],
      note: "場所: 今回の資料 1（再生ボタン）、左から 50%、上から 79%\n指を離す時に押しにくい",
    }]);
    expect(reviewFixDetails(card, { pin, comment: "あ".repeat(reviewCommentLimit(pin)) }).valid).toBe(true);
    expect(reviewFixDetails(card, { pin, comment: "あ".repeat(reviewCommentLimit(pin) + 1) }).valid).toBe(false);
  });

  it("未回答と後回しを skip にし、OK に未送信のコメントを含めない", () => {
    const other = { ...card, id: "caption" };
    expect(buildReviewAnswers([card, other], { button: { verdict: "ok", comment: "メモ" } })).toEqual([
      { cardId: card.id, verdict: "ok" }, { cardId: other.id, verdict: "skip" },
    ]);
    expect(buildReviewAnswers([card], { button: { verdict: "fix" } })).toEqual([{ cardId: card.id, verdict: "skip" }]);
  });

  it("長い1筆の手描きだけで指摘でき、OKとあとでには付けない", () => {
    const drawing = { asset: "show-0", width: 3000, height: 2000, strokes: [Array<number>(1600).fill(.5)] };
    expect(reviewFixDetails(card, { drawing }).valid).toBe(true);
    expect(buildReviewAnswers([card], { button: { verdict: "fix", drawing } })).toEqual([
      { cardId: "button", verdict: "fix", drawing },
    ]);
    expect(buildReviewAnswers([card], { button: { verdict: "ok", drawing } })).toEqual([
      { cardId: "button", verdict: "ok" },
    ]);
    expect(buildReviewAnswers([card], { button: { verdict: "skip", drawing } })).toEqual([
      { cardId: "button", verdict: "skip" },
    ]);
  });

  it("下書き復元は今回のカードと素材、選べる理由に絞る", () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => storage.get(key),
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });
    try {
      saveReviewDrafts("conversation:deck", {
        button: { verdict: "fix", reasons: ["大きくする", "不明な理由"], comment: "前の指摘", pin: { x: 42, y: 21, asset: "show-2" } },
        unrelated: { verdict: "ok" },
      });
      expect(readReviewDrafts("conversation:deck", [card])).toEqual({
        button: { verdict: "fix", reasons: ["大きくする"], comment: "前の指摘", pin: undefined },
      });
      expect(readReviewDrafts("otherConversation:deck", [card])).toEqual({});
      saveReviewDrafts("conversation:deck");
      expect(readReviewDrafts("conversation:deck", [card])).toEqual({});
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
