import { t } from "../i18n/locale";
import { REVIEW_CARD_REASONS, type ReviewAnswer, type ReviewCard } from "./reviewCards";

export interface ReviewPin {
  x: number;
  y: number;
  asset: string;
  label?: string;
}

export type ReviewDrawing = {
  asset: string;
  width: number;
  height: number;
  strokes: number[][];
  png?: string;
};

export type ReviewDraftAnswer = ReviewAnswer & { drawing?: ReviewDrawing };

export interface ReviewCardDraft {
  verdict?: ReviewAnswer["verdict"];
  reasons?: string[];
  comment?: string;
  pin?: ReviewPin;
  drawing?: ReviewDrawing;
}

const drawingNoteBudget = 155;

export function drawingAssetLabel(asset: string): string {
  const index = Number(asset.substring(5)) + 1;
  return asset === "before" ? t("変更前", "Before") : t(`今回の資料 ${index}`, `Current asset ${index}`);
}

export type ReviewDrafts = Record<string, ReviewCardDraft>;

export function reviewReasons(card: ReviewCard): string[] {
  return [...new Set([...(card.options ?? []), ...REVIEW_CARD_REASONS[card.kind]])];
}

export function swipeVerdict(dx: number, dy: number, elapsedMs: number, width: number): "fix" | "ok" | undefined {
  const distance = Math.abs(dx);
  if (distance < 36 || distance <= Math.abs(dy) * 1.4) return undefined;
  if (distance < Math.min(Math.max(width * .26, 54), 108) && distance / Math.max(elapsedMs, 1) < .65) {
    return undefined;
  }
  return dx < 0 ? "fix" : "ok";
}

export function reviewPinText(pin: ReviewPin): string {
  const asset = pin.asset === "before" ? t("変更前", "Before")
    : /^show-\d+$/.test(pin.asset)
      ? t(`今回の資料 ${Number(pin.asset.substring(5)) + 1}`, `Current asset ${Number(pin.asset.substring(5)) + 1}`)
      : t("資料", "Asset");
  const pinpoint = pin.label?.replace(/[\r\n]/g, " ").trim().slice(0, 60);
  const x = Math.round(pin.x);
  const y = Math.round(pin.y);
  return t(
    `場所: ${asset}${pinpoint && pinpoint !== asset ? `（${pinpoint}）` : ""}、左から ${x}%、上から ${y}%`,
    `Location: ${asset}${pinpoint && pinpoint !== asset ? ` (${pinpoint})` : ""}, ${x}% from left, ${y}% from top`,
  );
}

export function reviewCommentLimit(pin?: ReviewPin, drawing?: ReviewDrawing): number {
  return 300 - (pin ? reviewPinText(pin).length + 1 : 0) - (drawing ? drawingNoteBudget + 1 : 0);
}

export function reviewFixDetails(card: ReviewCard, draft: ReviewCardDraft) {
  const reasons = reviewReasons(card).filter(reason => draft.reasons?.includes(reason));
  const comment = draft.comment?.trim();
  const note = [draft.pin && reviewPinText(draft.pin), comment].filter(Boolean).join("\n");
  const drawing = readReviewDrawing(draft.drawing, card);
  return { reasons, note, drawing, valid: !!(reasons.length || note || drawing)
    && note.length <= 300 - (drawing ? drawingNoteBudget + 1 : 0) };
}

export function buildReviewAnswers(cards: readonly ReviewCard[], drafts: ReviewDrafts): ReviewDraftAnswer[] {
  return cards.map(card => {
    const draft = drafts[card.id];
    if (draft?.verdict === "ok") return { cardId: card.id, verdict: "ok" };
    if (draft?.verdict !== "fix") return { cardId: card.id, verdict: "skip" };
    const { reasons, note, valid, drawing } = reviewFixDetails(card, draft);
    if (!valid) return { cardId: card.id, verdict: "skip" };
    return { cardId: card.id, verdict: "fix", ...(reasons.length ? { reasons } : {}), ...(note ? { note } : {}), ...(drawing ? { drawing } : {}) };
  });
}

export function readReviewDrafts(key: string, cards: readonly ReviewCard[]): ReviewDrafts {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? "null") as ReviewDrafts | null;
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
    return Object.fromEntries(cards.flatMap(card => {
      const draft = Object.hasOwn(saved, card.id) ? saved[card.id] : undefined;
      if (!draft || typeof draft !== "object") return [];
      const verdict = draft.verdict === "ok" || draft.verdict === "fix" || draft.verdict === "skip" ? draft.verdict : undefined;
      const reasons = Array.isArray(draft.reasons) ? reviewReasons(card).filter(reason => draft.reasons!.includes(reason)) : [];
      const comment = typeof draft.comment === "string" ? draft.comment.slice(0, 300) : undefined;
      const pin = readPin(draft.pin, card);
      const drawing = readReviewDrawing(draft.drawing, card);
      return [[card.id, { verdict, reasons, comment, pin, drawing }]];
    }));
  } catch {
    return {};
  }
}

export function readReviewDrawing(value: unknown, card?: ReviewCard): ReviewDrawing | undefined {
  if (!value || typeof value !== "object") return;
  const { asset, width, height, strokes, png } = value as Partial<ReviewDrawing>;
  if (typeof asset !== "string" || !/^(?:before|show-[0-3])$/.test(asset)) return;
  if (card) {
    const media = asset === "before" ? card.before : card.show[Number(asset.substring(5))];
    if (media?.type !== "image" && media?.type !== "html") return;
  }
  if (!drawingDimension(width) || !drawingDimension(height) || !Array.isArray(strokes) || !strokes.length || strokes.length > 32) return;
  let coordinates = 0;
  for (const stroke of strokes) {
    if (!Array.isArray(stroke) || stroke.length < 2 || stroke.length % 2 !== 0) return;
    coordinates += stroke.length;
    if (coordinates > 16_000 || stroke.some(point => typeof point !== "number" || !Number.isFinite(point) || point < 0 || point > 1)) return;
  }
  const isPng = typeof png === "string" && png.length <= 699_074 && /^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(png);
  return { asset, width, height, strokes, ...(isPng && { png }) };
}

function drawingDimension(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value < 100_000;
}

function readPin(pin: ReviewPin | undefined, card: ReviewCard): ReviewPin | undefined {
  if (!pin || typeof pin !== "object" || !Number.isFinite(pin.x) || pin.x < 0 || pin.x > 100
    || !Number.isFinite(pin.y) || pin.y < 0 || pin.y > 100) return;
  if (!(pin.asset === "before" && card.before) && !card.show.some((_, index) => pin.asset === `show-${index}`)) return;
  return { x: pin.x, y: pin.y, asset: pin.asset, label: typeof pin.label === "string" ? pin.label.slice(0, 60) : undefined };
}

export function saveReviewDrafts(key: string, drafts?: ReviewDrafts): void {
  try {
    if (drafts && Object.keys(drafts).length) sessionStorage.setItem(key, JSON.stringify(drafts));
    else sessionStorage.removeItem(key);
  } catch {
    // 容量不足でも線と位置は下書きとして復元できるようにする。
    if (!drafts) return;
    try {
      const compact = Object.fromEntries(Object.entries(drafts).map(([id, draft]) =>
        [id, { ...draft, ...(draft.drawing && { drawing: { ...draft.drawing, png: undefined } }) }]));
      sessionStorage.setItem(key, JSON.stringify(compact));
    } catch { /* 保存領域が使えないときは、画面を開いている間も編集できる。 */ }
  }
}
