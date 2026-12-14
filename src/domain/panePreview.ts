import { t } from "../i18n/locale";
import type { MessageOf } from "../protocol/messages";

export interface PaneProgress {
  title: string;
  metrics: string[];
  details: string[];
}

export function stripTerminalControls(text: string): string {
  return text.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "");
}

const interruptHint = /esc to interrupt/i;
const footer = /^(?:[›❯]|[⏵⏸]|[─━]{3,})|(?:\? for shortcuts|context left|tokens queued)/i;
const waiting = /^(?:Do you want to proceed\?|Allow |Permission |Would you like to |Approve )|(?:Enter to select|esc to cancel)/i;
const detailsMarker = /^[⎿└│▪▫■□◼◻☐☑☒●⏺•]\s*(.+)$/;

function compactParts(value: string): string[] {
  return value.split(/[·•]/).map(part => part.trim()).filter(part => part.length > 0 && !interruptHint.test(part));
}

function elapsed(value: string): string {
  const duration = /^(?:(\d+)h\s*)?(?:(\d+)m\s*)?(?:(\d+)s)?$/.exec(value);
  if (!duration || value === "") return value;
  const [, hours, minutes, seconds] = duration;
  return [
    hours && t(`${hours}時間`, `${hours}h`),
    minutes && t(`${minutes}分`, `${minutes}m`),
    seconds && t(`${seconds}秒`, `${seconds}s`),
  ].filter(Boolean).join(t("", " "));
}

function detailsBelow(lines: string[]): string[] {
  const details: string[] = [];
  for (const line of lines) {
    if (footer.test(line) || waiting.test(line)) break;
    const detail = detailsMarker.exec(line)?.[1];
    if (detail && !interruptHint.test(detail)) details.push(detail.slice(0, 300));
    if (details.length === 3) break;
  }
  return details;
}

function metricsFrom(line: string): string[] {
  return compactParts(line).slice(0, 4).map(elapsed);
}

function withoutCodexQueue(lines: string[]): string[] {
  let composer = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (composer === -1) {
      if (line.startsWith("›")) composer = i;
    } else if (line.trimEnd() === "• Queued follow-up inputs") {
      const queued = lines.slice(i + 1, composer);
      // 実際のキューは入力欄の直前で字下げされている。同じ見出しを含む発言は残す。
      return queued.some(entry => entry.trim()) && queued.every(entry => !entry.trim() || entry.startsWith("  "))
        ? [...lines.slice(0, i), ...lines.slice(composer)] : lines;
    }
  }
  return lines;
}

function codexProgress(lines: string[]): PaneProgress | undefined {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (line.startsWith("■ Conversation interrupted") || waiting.test(line)) return undefined;
    if (!line.startsWith("• ") || footer.test(line)) continue;
    // 確定回答も • で始まる。処理中の行だけに付く中断の案内が判断の根拠。
    if (!interruptHint.test(line)) return undefined;
    const title = line.slice(2).split(/\s*\(|\s+[·•]\s+|\s*esc to interrupt/i, 1)[0]!
      .replace(/(?:…|\.{3})+$/, "").trim();
    if (!title) return undefined;
    const metrics = metricsFrom(/\(([^)]*)\)/.exec(line)?.[1] ?? "");
    return { title: title === "Working" ? t("作業中", "Working") : title.slice(0, 120), metrics, details: detailsBelow(lines.slice(i + 1)) };
  }
}

function claudeProgress(lines: string[]): PaneProgress | undefined {
  const interruptFooter = lines.slice(-8).some(line => /^(?:[⏵⏸]|esc to interrupt)/i.test(line) && interruptHint.test(line));
  const scrolled = lines.slice(-8).some(line => /^(?:[0-9]+ new messages?|Jump to bottom)(?: \(click\) ↓|: \S+ to scroll| \([^)]+\) ↓| ↓)?$/i.test(line));
  if (scrolled) return { title: t("端末をスクロール中", "Scrolling terminal"), metrics: [], details: [] };
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]!;
    if (waiting.test(line)) return undefined;
    if (footer.test(line) || detailsMarker.test(line)) continue;
    const headline = /^[·✢✳✵✶✻✽✺*]\s+(.+)$/.exec(line)?.[1];
    if (!headline || /\sfor \d+(?:\s|[hms])/i.test(headline)) break;
    const match = /^(.+?)(?:…|\.{3})\s*(?:\((.*)\))?$/.exec(headline);
    if (!match && !/^Waiting for [1-9]\d* background agents? to finish$/.test(headline)) break;
    const title = match?.[1] ?? headline;
    const common: Record<string, string> = {
      Thinking: t("考え中", "Thinking"),
      Working: t("作業中", "Working"),
      Streaming: t("返答を生成中", "Responding"),
    };
    return { title: Object.hasOwn(common, title) ? common[title]! : title.slice(0, 120),
      metrics: metricsFrom(match?.[2] ?? ""), details: detailsBelow(lines.slice(i + 1)) };
  }
  if (interruptFooter) return { title: t("返答を生成中", "Responding"), metrics: [], details: [] };
}

export function paneProgress(preview: MessageOf<"pane_preview">): PaneProgress | undefined {
  if (!preview.active) return undefined;
  // 右の補助パネルに表示された過去の状態を本文として扱わない。
  const lines = stripTerminalControls(preview.text).split("\n").map(line => line.split(/\s{2,}│/, 1)[0]!);
  const normalized = (values: string[]) => values.map(line => line.trim()).filter(Boolean);
  if (preview.mode === "codex_terminal") return codexProgress(normalized(withoutCodexQueue(lines)));
  if (preview.mode === undefined) return claudeProgress(normalized(lines));
}

export function paneSnippet(preview: MessageOf<"pane_preview">): string | undefined {
  const progress = paneProgress(preview);
  return progress ? [progress.title, ...progress.metrics].join(" · ") : undefined;
}
