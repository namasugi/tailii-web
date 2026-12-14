import type { KyubiTailSlot } from "../domain/sessionFilters";
import { t } from "../i18n/locale";
import type { StagePending } from "./stageLayout";

interface ConversationState {
  slots: readonly KyubiTailSlot[];
  pending?: StagePending;
}

export type ProgressCue = { text: string } & (
  | { source: "pending"; entry: StagePending }
  | { source: "slot"; entry: KyubiTailSlot }
);

const pendingText = (pending: StagePending) => pending.summary.trim()
  || (pending.kind === "question"
    ? t("質問への回答が必要です", "Answer required for a question")
    : t("操作の承認が必要です", "Approval required for an action"));

function samePending(before: StagePending, after: StagePending | undefined): boolean {
  return after?.id === before.id && after.session === before.session && after.kind === before.kind
    && after.tool === before.tool && pendingText(after) === pendingText(before);
}

function sameSlot(before: KyubiTailSlot, after: KyubiTailSlot | undefined): boolean {
  return after?.item.key === before.item.key && after.state === before.state
    && after.snippet.trim() === before.snippet.trim();
}

export function progressCueIsCurrent(cue: ProgressCue, next: ConversationState): boolean {
  return cue.source === "pending" ? samePending(cue.entry, next.pending)
    : next.slots.some((slot) => sameSlot(cue.entry, slot));
}

export function newProgressCue(previous: ConversationState | undefined, next: ConversationState): ProgressCue | undefined {
  const { pending } = next;
  if (pending && !samePending(pending, previous?.pending)) {
    return { source: "pending", entry: pending, text: pendingText(pending) };
  }
  for (const slot of next.slots) {
    if (slot.state !== "run" && slot.state !== "you") continue;
    const text = slot.snippet.trim();
    const before = previous?.slots.find(({ item }) => item.key === slot.item.key);
    if (!text || sameSlot(slot, before)) continue;
    if (text === slot.item.title.trim()) {
      if (slot.state === "you") return { source: "slot", entry: slot, text: t("確認をお願いします", "Please take a look") };
      continue;
    }
    const prefix = before?.snippet.trim();
    const spoken = prefix && before?.state === slot.state && text.startsWith(prefix)
      ? text.slice(prefix.length).trimStart() : text;
    return { source: "slot", entry: slot, text: spoken };
  }
}

interface MouthBeat {
  duration: number;
  opening: number;
}

export function mouthBeats(text: string): MouthBeat[] {
  const beats: MouthBeat[] = [];
  let duration = 0;
  let mora = "";
  const append = (length: number, opening: number) => {
    if (duration + length > 1250) return false;
    duration += length;
    beats.push({ duration: length, opening });
    return true;
  };
  const flush = () => {
    const syllable = mora;
    mora = "";
    return !syllable || append(112, .44 + syllable.codePointAt(0)! % 5 * .07);
  };
  const phrase = Array.from(text.trim()).slice(0, 38).join("");
  // 小書きのかなや長音は直前の音にまとめる。
  const tokens = phrase.match(/[a-z0-9]{1,4}|[。．.!！?？\n]+|[、，,・：:;；]+|[^\S\n]+|.[ぁぃぅぇぉゃゅょァィゥェォャュョヮゎー]*/giu) ?? [];
  for (const token of tokens) {
    const pause = /[。．.!！?？\n]/u.test(token) ? 178
      : /[、，,・：:;；]/u.test(token) ? 128 : /^\s/u.test(token) ? 45 : 0;
    if (pause) {
      if (!flush() || !append(pause, 0)) break;
    } else if (/^[a-z0-9]/iu.test(token)) {
      if (!flush() || !append(100 + token.length * 9, /[aeiou]/iu.test(token) ? .66 : .43)) break;
    } else if (mora) {
      if (!append(142, .43 + token.codePointAt(0)! % 5 * .07)) break;
      mora = "";
    } else {
      mora = token;
    }
  }
  flush();
  return beats;
}

export function mouthAt(beats: readonly MouthBeat[], elapsed: number): number | undefined {
  if (elapsed < 0) return;
  for (const { duration, opening } of beats) {
    if (elapsed < duration) return opening * (.1 + .9 * Math.sin(Math.PI * elapsed / duration));
    elapsed -= duration;
  }
}
