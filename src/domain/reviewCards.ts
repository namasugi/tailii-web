import { t } from "../i18n/locale";

// The host owns these fields and the available built-in reasons (review-cards-v1.md).
export const REVIEW_CARD_REASONS = {
  look: ["位置・ずれ", "余白・大きさ", "色・コントラスト", "文字が切れる", "想定と違う"],
  text: ["言い回し", "長い", "用語が違う", "内容が誤り"],
  change: ["範囲が広い", "足りない", "不要な変更", "場所が違う"],
  behavior: ["動かない", "遅い・カクつく", "順番が違う", "想定と違う"],
  decision: ["別の案がいい", "理由が弱い", "保留にしたい"],
} as const;

const reviewReasonLabels: Record<string, readonly [string, string]> = {
  "位置・ずれ": ["位置・ずれ", "Position / alignment"],
  "余白・大きさ": ["余白・大きさ", "Spacing / size"],
  "色・コントラスト": ["色・コントラスト", "Color / contrast"],
  "文字が切れる": ["文字が切れる", "Text clipped"],
  "想定と違う": ["想定と違う", "Not as expected"],
  "言い回し": ["言い回し", "Wording"],
  "長い": ["長い", "Too long"],
  "用語が違う": ["用語が違う", "Wrong terminology"],
  "内容が誤り": ["内容が誤り", "Inaccurate content"],
  "範囲が広い": ["範囲が広い", "Scope too broad"],
  "足りない": ["足りない", "Missing parts"],
  "不要な変更": ["不要な変更", "Unnecessary change"],
  "場所が違う": ["場所が違う", "Wrong location"],
  "動かない": ["動かない", "Does not work"],
  "遅い・カクつく": ["遅い・カクつく", "Slow / laggy"],
  "順番が違う": ["順番が違う", "Wrong order"],
  "別の案がいい": ["別の案がいい", "Prefer another option"],
  "理由が弱い": ["理由が弱い", "Weak rationale"],
  "保留にしたい": ["保留にしたい", "Put on hold"],
};

export function reviewReasonLabel(reason: string): string {
  const pair = Object.hasOwn(reviewReasonLabels, reason) ? reviewReasonLabels[reason] : undefined;
  return pair ? t(pair[0], pair[1]) : reason;
}

export type ReviewCardKind = keyof typeof REVIEW_CARD_REASONS;
export type ReviewDeckState = "open" | "answered" | "superseded" | "dismissed";
export type ReviewCardShow =
  | { type: "text"; text: string; label?: string }
  | { type: "diff"; patch: string; truncated?: true; label?: string }
  | { type: "image"; path: string; bytes: number; mime: string; width: number; height: number; label?: string }
  | { type: "video"; path: string; bytes: number; mime: string; label?: string }
  | { type: "html"; path: string; bytes: number; mime: string; width?: number; label?: string }
  | { type: "url"; url: string; width?: number; label?: string };

export interface ReviewCard {
  id: string;
  kind: ReviewCardKind;
  title: string;
  ask: string;
  show: ReviewCardShow[];
  before?: ReviewCardShow;
  options?: string[];
  refs?: string[];
}

export interface ReviewDeckSummary {
  deckId: string;
  conversation: string;
  conversationId: string;
  taskId?: string;
  attempt?: number;
  title: string;
  state: ReviewDeckState;
  createdAt: string;
  updatedAt: string;
  cards: number;
  carried?: number;
  ok?: number;
  fix?: number;
}

export interface ReviewPreviousDeck {
  deckId: string;
  cards: { cardId: string; answer?: ReviewAnswer; show: ReviewCardShow[] }[];
  ok: { cardId: string; title: string }[];
}

export interface ReviewDeck extends Omit<ReviewDeckSummary, "cards"> {
  cards: ReviewCard[];
  result?: ReviewResult;
  previous?: ReviewPreviousDeck;
}

export interface ReviewAnswer {
  cardId: string;
  verdict: "ok" | "fix" | "skip";
  reasons?: string[];
  note?: string;
}

export interface ReviewResult {
  requestId: string;
  answers: ReviewAnswer[];
  note?: string;
  text: string;
  answeredAt: string;
}

export function summarizeReviewDeck(deck: ReviewDeck): ReviewDeckSummary {
  const { cards, result, previous: _previous, ...summary } = deck;
  return {
    ...summary, cards: cards.length,
    ...(result && {
      ok: result.answers.filter(answer => answer.verdict === "ok").length,
      fix: result.answers.filter(answer => answer.verdict === "fix").length,
    }),
  };
}
