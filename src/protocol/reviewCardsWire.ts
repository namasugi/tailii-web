import { REVIEW_CARD_REASONS, type ReviewAnswer, type ReviewDeck, type ReviewDeckSummary, type ReviewResult } from "../domain/reviewCards";
import type { ReviewDraftAnswer } from "../domain/reviewDraft";

export interface ReviewCardsWireError {
  code: string;
  message: string;
  hint?: string;
  candidates?: string[];
}

export type ReviewCardsChanged = {
  type: "review_cards_changed";
  v: number;
  conversation: string;
  conversationId: string;
  deck: ReviewDeckSummary | null;
};

export type ReviewCardsMessage =
  | { type: "review_cards_list_request"; v: number; id: string; conversationIds: string[] }
  | { type: "review_cards_get_request"; v: number; id: string; deckId: string }
  | { type: "review_cards_answer"; v: number; requestId: string; deckId: string; answers: ReviewDraftAnswer[]; note?: string }
  | { type: "review_cards_list_response"; v: number; id: string; decks: ReviewDeckSummary[]; error?: ReviewCardsWireError }
  | { type: "review_cards_get_response"; v: number; id: string; deck: ReviewDeck | null; error?: ReviewCardsWireError }
  | ({ type: "review_cards_answer_result"; v: number; requestId: string; deckId: string } & (
      { ok: true; result: ReviewResult } | { ok: false; error: ReviewCardsWireError }))
  | ReviewCardsChanged;

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function id(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256 && !value.includes("\0");
}

function string(value: unknown): value is string { return typeof value === "string"; }
function count(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value >= 0; }
function positive(value: unknown): value is number { return count(value) && value > 0; }
function optional(value: unknown, check: (value: unknown) => boolean): boolean { return value === undefined || check(value); }
function array(value: unknown, check: (value: unknown) => boolean, min = 0, max = Number.MAX_SAFE_INTEGER): boolean {
  return Array.isArray(value) && value.length >= min && value.length <= max && value.every(check);
}
function date(value: unknown): boolean { return string(value) && Number.isFinite(Date.parse(value)); }

function wireError(value: unknown): boolean {
  return object(value) && id(value.code) && string(value.message)
    && optional(value.hint, string) && optional(value.candidates, value => array(value, id));
}

function show(value: unknown): boolean {
  if (!object(value) || !optional(value.label, string)) return false;
  switch (value.type) {
    case "text": return string(value.text);
    case "diff": return string(value.patch) && (value.truncated === undefined || value.truncated === true);
    case "image": return string(value.path) && string(value.mime) && count(value.bytes) && positive(value.width) && positive(value.height);
    case "video": return string(value.path) && string(value.mime) && count(value.bytes);
    case "html": return string(value.path) && string(value.mime) && count(value.bytes) && optional(value.width, positive);
    case "url": return string(value.url) && optional(value.width, positive);
    default: return false;
  }
}

function card(value: unknown): boolean {
  return object(value) && id(value.id) && string(value.kind) && Object.hasOwn(REVIEW_CARD_REASONS, value.kind)
    && string(value.title) && string(value.ask) && array(value.show, show, 1, 4)
    && optional(value.before, show) && optional(value.options, value => array(value, string, 0, 4))
    && optional(value.refs, value => array(value, string, 0, 4));
}

function deck(value: unknown): value is Record<string, unknown> {
  return object(value) && id(value.deckId) && id(value.conversationId) && id(value.conversation)
    && string(value.title) && date(value.createdAt) && date(value.updatedAt)
    && (value.state === "open" || value.state === "answered" || value.state === "superseded" || value.state === "dismissed")
    && optional(value.taskId, id) && optional(value.attempt, count)
    && optional(value.carried, count) && optional(value.ok, count) && optional(value.fix, count);
}

function summary(value: unknown): boolean {
  return deck(value) && positive(value.cards) && value.cards <= 24;
}

function answer(value: unknown): boolean {
  return object(value) && id(value.cardId) && (value.verdict === "ok" || value.verdict === "fix" || value.verdict === "skip")
    && optional(value.reasons, value => array(value, string, 0, 9)) && optional(value.note, string);
}

function result(value: unknown): boolean {
  return object(value) && id(value.requestId) && array(value.answers, answer, 0, 24)
    && string(value.text) && date(value.answeredAt) && optional(value.note, string);
}

function previous(value: unknown): boolean {
  return object(value) && id(value.deckId)
    && array(value.cards, entry => object(entry) && id(entry.cardId) && optional(entry.answer, answer)
      && array(entry.show, show, 0, 4), 0, 24)
    && array(value.ok, entry => object(entry) && id(entry.cardId) && string(entry.title), 0, 24);
}

export function isReviewCardsWireMessage(value: Record<string, unknown>): boolean {
  switch (value.type) {
    case "review_cards_list_request":
      return id(value.id) && array(value.conversationIds, id, 1);
    case "review_cards_get_request":
      return id(value.id) && id(value.deckId);
    case "review_cards_answer":
      return id(value.requestId) && id(value.deckId) && array(value.answers, answer, 0, 24) && optional(value.note, string);
    case "review_cards_list_response":
      return id(value.id) && array(value.decks, summary) && optional(value.error, wireError);
    case "review_cards_get_response":
      return id(value.id) && optional(value.error, wireError)
        && (value.deck === null || deck(value.deck) && array(value.deck.cards, card, 1, 24)
          && optional(value.deck.result, result) && optional(value.deck.previous, previous));
    case "review_cards_answer_result":
      return id(value.deckId) && id(value.requestId)
        && (value.ok === true ? result(value.result) : value.ok === false && wireError(value.error));
    case "review_cards_changed": {
      const change = value.deck;
      return id(value.conversation) && id(value.conversationId)
        && (change === null || object(change) && summary(change)
          && change.conversationId === value.conversationId && change.conversation === value.conversation);
    }
    default:
      return false;
  }
}
