import { t } from "../i18n/locale";
import type { ChatRole } from "../protocol/messages";

export type ChatPeerKind = "peer" | "subagentReport" | "idleNotice";

export interface ChatPeerMeta {
  kind: ChatPeerKind;
  senderName?: string;
}

export interface PresentedCrossSessionMessage {
  kind: ChatPeerKind;
  senderName: string;
  body: string;
}

export interface PresentedChatMessage {
  role: ChatRole;
  text: string;
  peer?: ChatPeerMeta;
}

const ENVELOPE_TAGS = ["cross-session-message", "agent-message"] as const;
type EnvelopeTag = (typeof ENVELOPE_TAGS)[number];

const WAKE_PREFIX = /^Another Claude .*:$/u;
const HANDBACK_MARKER = "[Subagent hand-back]";
const HANDBACK_REPORT_FOLLOWS = "The report follows:";
const HANDBACK_INDENT = "  ";

const IDLE_NOTICE_MARKER = "[Cross-session idle notice]";
const IDLE_NOTICE_CLAUSE = '", which you asked to be notified about, is idle now';
const IDLE_NOTICE_GUIDANCE = "This is an automated notice from that session's harness";
const IDLE_NOTICE_TIME_PREFIX = "— it finished a turn at ";
const IDLE_NOTICE_REPORT_PREFIX = "Its harness reports: «";
const IDLE_NOTICE_REPORT_CLOSE = "»";
const DELIVERY_NOTICE_MARKER = "[Cross-session delivery notice]";
const ARTIFACT_ATTACHED_OPEN = "<artifact-attached";

const SYSTEM_REMINDER_OPEN = "<system-reminder>";
const REMINDER_CLOSER_RE = /^<\/[a-z-]*reminder>$/;
const AGENT_TASK_ID_RE = /^a[0-9a-f]{16}$/;

/** ANSI エスケープシーケンス（SGR 等）を除去する。 */
export function stripAnsi(text: string): string {
  if (!text.includes("\u001b")) return text;
  return text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");
}

/** Claude Code のエージェントのタスク ID 形（`a` + 16 桁の小文字 16 進）か。 */
export function isAgentTaskId(name: string): boolean {
  return AGENT_TASK_ID_RE.test(name);
}

/** サブエージェント（報告・タスク ID 形の送信元）のタスク ID 先頭 7 桁。それ以外は undefined。 */
export function agentShortId(peer: ChatPeerMeta): string | undefined {
  if (peer.kind === "idleNotice" || !peer.senderName || !isAgentTaskId(peer.senderName)) return undefined;
  return peer.senderName.slice(0, 7);
}

/** ピアカード見出しの本体（タスク ID を添える前）。 */
export function peerHeaderBase(peer: ChatPeerMeta): string {
  if (peer.kind === "subagentReport") return t("サブエージェントの報告", "Subagent report");
  const name = peer.senderName?.trim() || undefined;
  if (peer.kind === "idleNotice") {
    return name
      ? t(`${name} が待機状態になりました`, `${name} is now idle`)
      : t("別セッションが待機状態になりました", "Another session is now idle");
  }
  if (name && isAgentTaskId(name)) return t("サブエージェントから", "From subagent");
  return name ? t(`${name} から`, `From ${name}`) : t("別セッションから", "From another session");
}

/** ピアカードの見出し（サブエージェントのタスク ID 先頭 7 桁付き）。 */
export function peerHeaderText(peer: ChatPeerMeta): string {
  const header = peerHeaderBase(peer);
  const id = agentShortId(peer);
  return id ? `${header} · ${id}` : header;
}

/**
 * 別セッション / 別エージェントからのメッセージ封筒、サブエージェント完了報告（hand-back）、
 * 別セッションの待機通知（idle notice）を転写する。該当しなければ undefined。
 */
export function presentCrossSessionMessage(rawText: string): PresentedCrossSessionMessage | undefined {
  const idle = presentIdleNotice(rawText);
  if (idle !== undefined) return idle;
  if (!ENVELOPE_TAGS.some(tag => rawText.includes(`<${tag}`))) return undefined;

  const lines = stripAnsi(rawText).split("\n").map(unfoldLine);
  let index = 0;
  let sawWakePrefix = false;
  while (index < lines.length) {
    const line = (lines[index] ?? "").trim();
    if (line === "") {
      index += 1;
      continue;
    }
    if (!sawWakePrefix && WAKE_PREFIX.test(line)) {
      sawWakePrefix = true;
      index += 1;
      continue;
    }
    break;
  }
  if (index >= lines.length) return undefined;
  const open = parseOpenLine((lines[index] ?? "").trim());
  if (!open) return undefined;

  const fromName = attributeValue("from-name", open.openTag);
  // `<cross-session-message>` の from は uds ソケットパスなので名前には使わない。
  const senderName = fromName ?? (open.tag === "agent-message" ? attributeValue("from", open.openTag) : undefined) ?? "";

  const bodyLines: string[] = [];
  if (open.inlineBody !== undefined) {
    bodyLines.push(open.inlineBody);
  } else {
    const closer = `</${open.tag}>`;
    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      const line = lines[cursor] ?? "";
      // 閉じタグは column 0 の行だけ（インデントされた同文は本文）。行末の空白は許容する。
      if (line.trimEnd() === closer) break;
      bodyLines.push(line);
    }
  }

  if (open.tag === "agent-message" && looksLikeHandback(bodyLines)) {
    return { kind: "subagentReport", senderName, body: handbackReport(bodyLines) };
  }
  return { kind: "peer", senderName, body: bodyLines.join("\n").trim() };
}

/**
 * 会話ログの 1 メッセージ（chat_output）を表示用へ整形する。
 * 非表示にすべき内部ノイズは undefined を返す。
 */
export function presentChatMessage(role: ChatRole, rawText: string): PresentedChatMessage | undefined {
  if (role === "user") {
    const artifactNotice = presentArtifactAttachment(rawText);
    if (artifactNotice !== undefined) return { role: "system", text: artifactNotice };

    const deliveryNotice = presentCrossSessionDeliveryNotice(rawText);
    if (deliveryNotice !== undefined) return { role: "system", text: deliveryNotice };

    const cross = presentCrossSessionMessage(rawText);
    if (cross !== undefined) {
      return {
        role: "user",
        text: cross.body,
        peer: { kind: cross.kind, ...(cross.senderName ? { senderName: cross.senderName } : {}) },
      };
    }

    const trimmedRaw = rawText.trim();
    if (trimmedRaw.startsWith("Base directory for this skill:")) return undefined;
    if (isCompactSummaryText(trimmedRaw)) return undefined;
    if (isLocalCommandModelCopyText(rawText)) return undefined;

    if (trimmedRaw.startsWith("<command-") || trimmedRaw.startsWith("<local-command-")) {
      if (trimmedRaw.startsWith("<local-command-caveat>")) return undefined;
      const out = firstTagContent(rawText, "local-command-stdout") ?? firstTagContent(rawText, "local-command-stderr");
      if (out !== undefined) {
        const cleaned = stripAnsi(out).trim();
        return cleaned ? { role: "system", text: cleaned } : undefined;
      }
      const name = firstTagContent(rawText, "command-name");
      if (name !== undefined) {
        const args = firstTagContent(rawText, "command-args")?.trim() ?? "";
        const label = (args ? `${name} ${args}` : name).trim();
        return { role: "system", text: `▶ ${label}` };
      }
    }

    if (trimmedRaw.startsWith("<bash-")) {
      const command = firstTagContent(rawText, "bash-input");
      if (command !== undefined) {
        const trimmed = command.trim();
        return trimmed ? { role: "user", text: `!${trimmed}` } : undefined;
      }
      const out = firstTagContent(rawText, "bash-stdout");
      const err = firstTagContent(rawText, "bash-stderr");
      if (out !== undefined || err !== undefined) {
        const cleaned = [out ?? "", err ?? ""]
          .map(part => stripAnsi(part).trim())
          .filter(Boolean)
          .join("\n");
        return cleaned ? { role: "system", text: cleaned } : undefined;
      }
    }

    if (rawText.startsWith("Caveat: The messages below were generated")) return undefined;

    if (rawText.includes("<task-notification>")) {
      const lines = presentTaskNotifications(rawText);
      if (lines.length > 0) return { role: "system", text: lines.join("\n") };
    }

    if (trimmedRaw.startsWith("[Image") && trimmedRaw.endsWith("]")) return undefined;

    if (rawText.includes(SYSTEM_REMINDER_OPEN)) {
      const cleaned = stripAnsi(removingAllTagBlocks(rawText, "system-reminder"));
      if (!cleaned.trim()) return undefined;
      return { role: "user", text: compactAttachmentRefs(cleaned) };
    }

    return { role: "user", text: compactAttachmentRefs(stripAnsi(rawText)) };
  }

  if (rawText.startsWith("Caveat: The messages below were generated")) return undefined;

  if (role === "assistant") {
    if (rawText.includes("No response requested.") && rawText.trim() === "No response requested.") {
      return undefined;
    }
    const stripped = stripAnsi(rawText);
    const cleaned = removingInjectedReminderBlocks(stripped);
    if (cleaned !== stripped) {
      if (!cleaned.trim()) return undefined;
      return { role: "assistant", text: cleaned };
    }
    return { role: "assistant", text: stripped };
  }

  return { role: "system", text: stripAnsi(rawText) };
}

/** 長いサブエージェント報告の折りたたみ判定（文字数または行数）。 */
export function shouldCollapseSubagentReport(text: string): boolean {
  return text.length > 600 || text.split("\n").length > 12;
}

/** 折りたたみ時に表示する先頭プレビュー。 */
export function subagentReportPreview(text: string): string {
  const lines = text.split("\n");
  const headLines = lines.slice(0, 10).join("\n");
  if (headLines.length <= 480 && lines.length > 10) {
    return `${headLines.trimEnd()}\n…`;
  }
  return `${text.slice(0, 480).trimEnd()}…`;
}

function presentIdleNotice(rawText: string): PresentedCrossSessionMessage | undefined {
  if (!rawText.includes(IDLE_NOTICE_MARKER)) return undefined;
  const head = stripAnsi(rawText).trimStart();
  if (!head.startsWith(IDLE_NOTICE_MARKER)) return undefined;
  const rest = head.slice(IDLE_NOTICE_MARKER.length).trimStart();
  if (!rest.startsWith('"')) return undefined;
  const clause = rest.indexOf(IDLE_NOTICE_CLAUSE, 1);
  if (clause < 0) return undefined;

  const senderName = rest.slice(1, clause).trim();
  let detail = rest.slice(clause + IDLE_NOTICE_CLAUSE.length);
  let tail = "";
  const guidance = detail.lastIndexOf(IDLE_NOTICE_GUIDANCE);
  if (guidance >= 0) {
    const sentenceEnd = /\.(?=\s|$)/u.exec(detail.slice(guidance + IDLE_NOTICE_GUIDANCE.length));
    if (sentenceEnd !== null) {
      tail = detail.slice(guidance + IDLE_NOTICE_GUIDANCE.length + sentenceEnd.index + 1);
      detail = detail.slice(0, guidance);
    }
  }
  detail = dropLeadingPeriod(detail.trim());

  const parts: string[] = [];
  if (detail.startsWith(IDLE_NOTICE_TIME_PREFIX)) {
    const after = detail.slice(IDLE_NOTICE_TIME_PREFIX.length);
    const ends = [after.indexOf(". "), after.indexOf(IDLE_NOTICE_REPORT_PREFIX)].filter(i => i >= 0);
    const cut = ends.length > 0 ? Math.min(...ends) : after.length;
    const time = dropTrailingPeriod(after.slice(0, cut).trim());
    if (time !== "") parts.push(t(`${time} にターンを終えました`, `Finished a turn at ${time}`));
    detail = after.slice(cut);
  }
  const report = detail.indexOf(IDLE_NOTICE_REPORT_PREFIX);
  if (report >= 0) {
    pushIdleFragment(parts, detail.slice(0, report));
    const inner = detail.slice(report + IDLE_NOTICE_REPORT_PREFIX.length);
    const close = inner.lastIndexOf(IDLE_NOTICE_REPORT_CLOSE);
    const body = (close >= 0 ? inner.slice(0, close) : inner).trim();
    if (body !== "") parts.push(body);
    detail = close >= 0 ? inner.slice(close + IDLE_NOTICE_REPORT_CLOSE.length) : "";
  }
  pushIdleFragment(parts, detail);
  pushIdleFragment(parts, tail);
  return { kind: "idleNotice", senderName, body: parts.join("\n\n") };
}

function pushIdleFragment(parts: string[], fragment: string): void {
  const text = dropLeadingPeriod(fragment.trim());
  if (text !== "") parts.push(text);
}

function dropLeadingPeriod(text: string): string {
  return text.startsWith(".") ? text.slice(1).trimStart() : text;
}

function dropTrailingPeriod(text: string): string {
  return text.endsWith(".") ? text.slice(0, -1).trimEnd() : text;
}

function unfoldLine(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}

interface OpenLine {
  tag: EnvelopeTag;
  openTag: string;
  inlineBody?: string;
}

function parseOpenLine(line: string): OpenLine | undefined {
  for (const tag of ENVELOPE_TAGS) {
    const prefix = `<${tag}`;
    if (!line.startsWith(prefix)) continue;
    const boundary = line.charAt(prefix.length);
    if (boundary !== " " && boundary !== ">") continue;
    const end = openTagEnd(line, prefix.length);
    if (end < 0) return undefined;
    const openTag = line.slice(0, end + 1);
    const rest = line.slice(end + 1);
    if (rest === "") return { tag, openTag };
    const closer = `</${tag}>`;
    if (!rest.endsWith(closer)) return undefined;
    return { tag, openTag, inlineBody: rest.slice(0, rest.length - closer.length) };
  }
  return undefined;
}

function openTagEnd(line: string, from: number): number {
  let quoted = false;
  for (let i = from; i < line.length; i += 1) {
    const ch = line.charAt(i);
    if (ch === '"') quoted = !quoted;
    else if (ch === ">" && !quoted) return i;
  }
  return -1;
}

function attributeValue(name: string, openTag: string): string | undefined {
  const prefix = ` ${name}="`;
  const start = openTag.indexOf(prefix);
  if (start < 0) return undefined;
  const valueStart = start + prefix.length;
  const end = openTag.indexOf('"', valueStart);
  if (end < 0) return undefined;
  const value = openTag.slice(valueStart, end);
  return value === "" ? undefined : value;
}

function firstContentLine(bodyLines: string[]): number {
  return bodyLines.findIndex(line => line.trim() !== "");
}

function reportFollowsLine(bodyLines: string[], first: number): number {
  if (first < 0) return -1;
  for (let i = first; i < bodyLines.length; i += 1) {
    const line = bodyLines[i] ?? "";
    if (i > first && (line.trim() === "" || line.startsWith(HANDBACK_INDENT))) return -1;
    if (line.trimEnd().endsWith(HANDBACK_REPORT_FOLLOWS)) return i;
  }
  return -1;
}

function looksLikeHandback(bodyLines: string[]): boolean {
  const first = firstContentLine(bodyLines);
  if (first < 0 || !(bodyLines[first] ?? "").trimStart().startsWith(HANDBACK_MARKER)) return false;
  return reportFollowsLine(bodyLines, first) >= 0;
}

function handbackReport(bodyLines: string[]): string {
  const first = firstContentLine(bodyLines);
  const follows = reportFollowsLine(bodyLines, first);
  let start = 0;
  if (follows >= 0) start = follows + 1;
  else if (first >= 0 && (bodyLines[first] ?? "").trimStart().startsWith(HANDBACK_MARKER)) start = first + 1;
  return bodyLines
    .slice(start)
    .map(line => (line.startsWith(HANDBACK_INDENT) ? line.slice(HANDBACK_INDENT.length) : line))
    .join("\n")
    .trim();
}

function isCompactSummaryText(trimmed: string): boolean {
  return trimmed.startsWith("This session is being continued from a previous conversation that ran out of context.");
}

function isLocalCommandModelCopyText(text: string): boolean {
  const lines = text.replaceAll("\r", "").trim().split("\n").filter(Boolean);
  return lines.length >= 3
    && lines[0]!.trim() === "## Context Usage"
    && lines[1]!.startsWith("**Model:**")
    && lines[2]!.startsWith("**Tokens:**");
}

function firstTagContent(text: string, tag: string): string | undefined {
  const openTag = `<${tag}>`;
  const closeTag = `</${tag}>`;
  const open = text.indexOf(openTag);
  if (open < 0) return undefined;
  const bodyStart = open + openTag.length;
  const close = text.indexOf(closeTag, bodyStart);
  if (close < 0) return undefined;
  return text.slice(bodyStart, close);
}

function presentArtifactAttachment(rawText: string): string | undefined {
  if (!rawText.includes(ARTIFACT_ATTACHED_OPEN)) return undefined;
  const trimmed = stripAnsi(rawText).trimStart();
  if (!trimmed.startsWith(ARTIFACT_ATTACHED_OPEN)) return undefined;
  const next = trimmed.charAt(ARTIFACT_ATTACHED_OPEN.length);
  if (next !== " " && next !== "/" && next !== ">") return undefined;
  const end = artifactTagEnd(trimmed, ARTIFACT_ATTACHED_OPEN.length);
  if (end < 0) return undefined;
  const tag = trimmed.slice(0, end + 1);
  const url = decodedTagAttribute(tag, "url");
  if (!url || !/^https:\/\/[^\s"<>]+$/u.test(url)) return undefined;
  const title = (decodedTagAttribute(tag, "title") ?? "").replace(/\s+/gu, " ").trim();
  const prefix = t("📎 アーティファクトを添付", "📎 Attached artifact");
  const head = title ? `${prefix}: ${title}` : prefix;
  return `${head}\n${url}`;
}

function artifactTagEnd(text: string, from: number): number {
  let quoted = false;
  for (let i = from; i < text.length; i += 1) {
    const ch = text.charAt(i);
    if (ch === '"') quoted = !quoted;
    else if (ch === ">" && !quoted) return i;
    else if (ch === "\n" && !quoted) return -1;
  }
  return -1;
}

function decodedTagAttribute(tag: string, name: string): string | undefined {
  const match = new RegExp(`\\s${name}="([^"]*)"`, "u").exec(tag);
  const raw = match?.[1];
  if (!raw) return undefined;
  return raw
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function deliveryStatusLabel(status: string): string | undefined {
  switch (status) {
    case "held by that session":
      return t("相手の会話で承認待ちです", "held for approval by that session");
    case "denied by the recipient user":
      return t("相手が拒否したため、届きませんでした", "denied by the recipient user");
    case "not approved before expiry":
      return t("承認待ちの期限が切れたため、届きませんでした", "not approved before expiry");
    case "approved and released to that session":
      return t("相手の会話で承認され、保留が解除されました", "approved and released to that session");
    case "refused":
      return t("相手の会話が受け付けなかったため、届きませんでした", "refused by that session");
    default:
      return undefined;
  }
}

function presentCrossSessionDeliveryNotice(rawText: string): string | undefined {
  if (!rawText.includes(DELIVERY_NOTICE_MARKER)) return undefined;
  const trimmed = stripAnsi(rawText).trimStart();
  if (!trimmed.startsWith(`${DELIVERY_NOTICE_MARKER} `)) return undefined;
  const detail = trimmed.slice(DELIVERY_NOTICE_MARKER.length + 1);
  const heading = t("⇄ 別セッションへのメッセージ", "⇄ Cross-session message");
  if (detail.startsWith("Do not resend now: ") && detail.includes(" dropped at that session's inbox")) {
    return t(
      `${heading}は相手の受信箱で破棄されたため、届きませんでした`,
      `${heading} was dropped at that session's inbox`,
    );
  }
  const status = /^(?:Your message to another session was|\d+ of your messages to another session were) ([^(:.\n]+)/u
    .exec(detail)?.[1]?.trimEnd();
  const label = status !== undefined ? deliveryStatusLabel(status) : undefined;
  return label !== undefined
    ? t(`${heading}は${label}`, `${heading}: ${label}`)
    : t(`${heading}の配送通知`, `${heading} delivery notice`);
}

function presentTaskNotifications(rawText: string): string[] {
  const lines: string[] = [];
  const blockPattern = /<task-notification>([\s\S]*?)(?:<\/task-notification>|$)/g;
  for (const match of rawText.matchAll(blockPattern)) {
    const block = match[1] ?? "";
    const summary = taskNotificationSummary(block);
    if (summary !== undefined) {
      lines.push(`⚙️ ${summary}`);
      continue;
    }
    const status = firstTagContent(block, "status")?.trim() ?? "";
    const label = status
      ? t(`バックグラウンドタスク通知（${status}）`, `Background task notification (${status})`)
      : t("バックグラウンドタスク通知", "Background task notification");
    lines.push(`⚙️ ${label}`);
  }
  return lines;
}

function taskNotificationSummary(rawText: string): string | undefined {
  const raw = firstTagContent(rawText, "summary");
  if (raw === undefined) return undefined;
  const decoded = raw
    .replace(/<\/?em>/g, '"')
    .replace(/<\/?[A-Za-z][^<>]*>/g, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
  const collapsed = decoded.trim().replace(/\s+/g, " ");
  if (!collapsed) return undefined;
  const limit = 200;
  return collapsed.length > limit ? `${collapsed.slice(0, limit)}…` : collapsed;
}

function removingAllTagBlocks(text: string, tag: string): string {
  const openTag = `<${tag}>`;
  const closeTag = `</${tag}>`;
  if (!text.includes(openTag)) return text;
  let result = text;
  while (true) {
    const open = result.indexOf(openTag);
    if (open < 0) break;
    const close = result.indexOf(closeTag, open + openTag.length);
    result = close >= 0
      ? result.slice(0, open) + result.slice(close + closeTag.length)
      : result.slice(0, open);
  }
  return result;
}

function isBlankLine(line: string): boolean {
  for (let i = 0; i < line.length; i += 1) {
    const ch = line.charAt(i);
    if (ch !== " " && ch !== "\t" && ch !== "\r") return false;
  }
  return true;
}

function fenceRun(line: string): { marker: "`" | "~"; length: number; rest: string } | undefined {
  let pos = 0;
  while (pos < line.length && line.charAt(pos) === " ") {
    pos += 1;
    if (pos > 3) return undefined;
  }
  if (pos >= line.length) return undefined;
  const marker = line.charAt(pos);
  if (marker !== "`" && marker !== "~") return undefined;
  let length = 0;
  while (pos < line.length && line.charAt(pos) === marker) {
    length += 1;
    pos += 1;
  }
  if (length < 3) return undefined;
  return { marker, length, rest: line.slice(pos) };
}

/**
 * assistant text へ行頭形で追記された `<system-reminder>` ブロックを除去する。
 * CommonMark のフェンス付きコードブロック内や本文中の引用は保持する。
 */
export function removingInjectedReminderBlocks(text: string): string {
  if (!text.includes(`${SYSTEM_REMINDER_OPEN}\n`) && !text.includes(`${SYSTEM_REMINDER_OPEN}\r\n`)) {
    return text;
  }
  const lines = text.split("\n");
  const kept: string[] = [];
  let openFence: { marker: "`" | "~"; length: number } | undefined;
  let depth = 0;
  let afterBlock = false;
  let removedAny = false;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const core = unfoldLine(line);
    if (depth > 0) {
      if (core === SYSTEM_REMINDER_OPEN) {
        depth += 1;
      } else if (REMINDER_CLOSER_RE.test(core)) {
        depth -= 1;
      }
      continue;
    }
    if (!openFence && core === SYSTEM_REMINDER_OPEN && index + 1 < lines.length) {
      depth = 1;
      removedAny = true;
      while (kept.length > 0 && isBlankLine(kept[kept.length - 1]!)) kept.pop();
      afterBlock = true;
      continue;
    }
    if (afterBlock) {
      if (isBlankLine(core)) continue;
      if (kept.length > 0) kept.push("");
      afterBlock = false;
    }
    if (openFence) {
      const run = fenceRun(core);
      if (run && run.marker === openFence.marker && run.length >= openFence.length && isBlankLine(run.rest)) {
        openFence = undefined;
      }
    } else {
      const run = fenceRun(core);
      if (run) openFence = { marker: run.marker, length: run.length };
    }
    kept.push(line);
  }
  return removedAny ? kept.join("\n") : text;
}

/** user 発話中の添付参照（`@"/abs/path"`, `@/abs/path`, `…/.tailii/uploads/…`）を `📎 ファイル名` へ縮約する。 */
export function compactAttachmentRefs(text: string): string {
  if (!text.includes("@") && !text.includes("/.tailii/uploads/")) return text;
  const base = (path: string) => {
    const parts = path.split("/").filter(Boolean);
    return parts.at(-1) ?? path;
  };
  return text
    .replace(/@"(\/[^"]+)"/g, (_match, path: string) => `📎 ${base(path)}`)
    .replace(/@(\/[^\s"]+)/g, (_match, path: string) => `📎 ${base(path)}`)
    .replace(/\/[^\s"]*\/\.tailii\/uploads\/[^\s"]+/g, match => `📎 ${base(match)}`);
}
