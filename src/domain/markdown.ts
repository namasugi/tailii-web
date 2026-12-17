export type MarkdownInline =
  | { type: "text"; value: string }
  | { type: "break" }
  | { type: "code"; value: string }
  | { type: "strong"; children: MarkdownInline[] }
  | { type: "em"; children: MarkdownInline[] }
  | { type: "del"; children: MarkdownInline[] }
  | { type: "link"; href: string; children: MarkdownInline[] };

export type TableAlign = "left" | "center" | "right" | null;

export interface MarkdownListItem {
  checked?: boolean;
  blocks: MarkdownBlock[];
}

export type MarkdownBlock =
  | { type: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; children: MarkdownInline[] }
  | { type: "code"; lang: string; code: string }
  | { type: "blockquote"; blocks: MarkdownBlock[] }
  | { type: "list"; ordered: boolean; start: number; items: MarkdownListItem[] }
  | { type: "table"; headers: MarkdownInline[][]; alignments: TableAlign[]; rows: MarkdownInline[][][] }
  | { type: "hr" }
  | { type: "paragraph"; children: MarkdownInline[] };

const MAX_BLOCK_DEPTH = 16;
// ASCII URL 文字のみを自動リンク対象にし、直後に空白なしで続く和文等を巻き込まない（M-3）
const AUTOLINK_RE = /https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/iy;

export function isSafeMarkdownUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return false;
  if (/^mailto:[^\s<>]+$/i.test(trimmed)) return true;
  if (!/^https?:\/\//i.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function isEscaped(text: string, index: number): boolean {
  let backslashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) backslashes++;
  return backslashes % 2 === 1;
}

function findCodeSpanClose(source: string, from: number, ticks: number): number {
  let pos = from;
  while (pos < source.length) {
    const idx = source.indexOf("`", pos);
    if (idx < 0) return -1;
    let run = 1;
    while (source[idx + run] === "`") run++;
    if (run === ticks) return idx;
    pos = idx + run;
  }
  return -1;
}

function splitTableCells(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !isEscaped(trimmed, trimmed.length - 1)) trimmed = trimmed.slice(0, -1);
  const cells: string[] = [];
  let current = "";
  let codeTicks = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (ch === "\\" && trimmed[i + 1] === "|" && codeTicks === 0) {
      current += "|";
      i++;
      continue;
    }
    if (ch === "`") {
      let run = 1;
      while (trimmed[i + run] === "`") run++;
      if (codeTicks === 0) codeTicks = run;
      else if (codeTicks === run) codeTicks = 0;
      current += "`".repeat(run);
      i += run - 1;
      continue;
    }
    if (ch === "|" && codeTicks === 0) {
      cells.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function parseTableSeparator(line: string): TableAlign[] | undefined {
  const trimmed = line.trim();
  if (!trimmed.includes("-") || !trimmed.includes("|")) return undefined;
  const cells = splitTableCells(trimmed);
  if (cells.length === 0) return undefined;
  const alignments: TableAlign[] = [];
  for (const cell of cells) {
    if (!/^:?-{1,}:?$/.test(cell)) return undefined;
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    alignments.push(left && right ? "center" : right ? "right" : left ? "left" : null);
  }
  return alignments;
}

function matchAtxHeading(line: string): { level: 1 | 2 | 3 | 4 | 5 | 6; text: string } | undefined {
  let i = 0;
  while (i < line.length && i < 3 && line[i] === " ") i++;
  const hashStart = i;
  while (i < line.length && line[i] === "#") i++;
  const level = i - hashStart;
  if (level < 1 || level > 6) return undefined;
  if (i < line.length && line[i] !== " " && line[i] !== "\t") return undefined;
  let start = i;
  while (start < line.length && (line[start] === " " || line[start] === "\t")) start++;
  let end = line.length;
  while (end > start && (line[end - 1] === " " || line[end - 1] === "\t")) end--;
  let hashEnd = end;
  while (hashEnd > start && line[hashEnd - 1] === "#") hashEnd--;
  if (hashEnd < end) {
    if (hashEnd === start) {
      end = start;
    } else if (line[hashEnd - 1] === " " || line[hashEnd - 1] === "\t") {
      end = hashEnd;
      while (end > start && (line[end - 1] === " " || line[end - 1] === "\t")) end--;
    }
  }
  return { level: level as 1 | 2 | 3 | 4 | 5 | 6, text: line.slice(start, end) };
}

function isHorizontalRule(line: string): boolean {
  const trimmed = line.trim();
  return /^(?:[-*_]\s*){3,}$/.test(trimmed) && new Set(trimmed.replace(/\s+/g, "")).size === 1;
}

function matchFenceOpen(line: string): { marker: string; length: number; lang: string } | undefined {
  const match = /^ {0,3}(`{3,}|~{3,})([^\n]*)$/.exec(line);
  if (!match) return undefined;
  const fence = match[1]!;
  const info = (match[2] ?? "").trim();
  if (fence[0] === "`" && info.includes("`")) return undefined;
  const lang = info.split(/\s+/)[0] ?? "";
  return { marker: fence[0]!, length: fence.length, lang };
}

function isFenceClose(line: string, marker: string, minLength: number): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
  return !!match && match[1]![0] === marker && match[1]!.length >= minLength;
}

function matchListItem(line: string): { indent: number; ordered: boolean; start: number; content: string } | undefined {
  const unordered = /^(\s*)[-*+]\s+(.*)$/.exec(line);
  if (unordered) {
    return { indent: unordered[1]!.length, ordered: false, start: 1, content: unordered[2]! };
  }
  const ordered = /^(\s*)(\d{1,9})[.)]\s+(.*)$/.exec(line);
  if (ordered) {
    return { indent: ordered[1]!.length, ordered: true, start: Number(ordered[2]!), content: ordered[3]! };
  }
  return undefined;
}

function isBlockStarter(lines: string[], index: number): boolean {
  const line = lines[index]!;
  if (!line.trim()) return true;
  if (matchFenceOpen(line)) return true;
  if (/^ {0,3}#{1,6}(?:\s|$)/.test(line)) return true;
  if (isHorizontalRule(line)) return true;
  if (/^ {0,3}>/.test(line)) return true;
  if (matchListItem(line)) return true;
  if (line.includes("|") && index + 1 < lines.length && parseTableSeparator(lines[index + 1]!) !== undefined) {
    return true;
  }
  return false;
}

function trimTrailingUrlPunctuation(url: string): string {
  // 単一走査 O(n) で括弧数を集計し、末尾の未対応 ')' と句読点を除去する
  let opens = 0;
  let closes = 0;
  for (let i = 0; i < url.length; i++) {
    const c = url[i];
    if (c === "(") opens++;
    else if (c === ")") closes++;
  }
  let end = url.length;
  while (end > 0) {
    const ch = url[end - 1]!;
    if (/[.,;:'"!?。、」』）】〉》〕！？]/.test(ch)) {
      end--;
      continue;
    }
    if (ch === ")" && closes > opens) {
      closes--;
      end--;
      continue;
    }
    break;
  }
  return url.slice(0, end);
}

function findMatchingClosing(text: string, start: number, marker: string): number {
  let pos = start;
  while (pos < text.length) {
    const nextMarker = text.indexOf(marker, pos);
    if (nextMarker < 0) return -1;
    const nextTick = text.indexOf("`", pos);
    if (nextTick !== -1 && nextTick < nextMarker && !isEscaped(text, nextTick)) {
      let ticks = 1;
      while (text[nextTick + ticks] === "`") ticks++;
      const codeEnd = findCodeSpanClose(text, nextTick + ticks, ticks);
      if (codeEnd !== -1) {
        pos = codeEnd + ticks;
        continue;
      }
    }
    if (isEscaped(text, nextMarker)) {
      pos = nextMarker + marker.length;
      continue;
    }
    if (marker.length === 1 && text[nextMarker + 1] === marker) {
      pos = nextMarker + 2;
      continue;
    }
    return nextMarker;
  }
  return -1;
}

function extractLinkHref(rawTarget: string): string {
  if (rawTarget.startsWith("<")) {
    const endAngle = rawTarget.indexOf(">");
    if (endAngle > 1) return rawTarget.slice(1, endAngle).trim();
  }
  return rawTarget.split(/\s+/)[0] ?? "";
}

const MAX_INLINE_NODES = 4_000;

export function parseInlineMarkdown(source: string, depth = 0, inLink = false): MarkdownInline[] {
  const out: MarkdownInline[] = [];
  let textBuf = "";
  const exhaustedMarkers = new Set<string>();
  let bracketMap: Map<number, number> | undefined;
  let parenMap: Map<number, number> | undefined;

  const flushText = () => {
    if (textBuf) {
      out.push({ type: "text", value: textBuf });
      textBuf = "";
    }
  };

  let i = 0;
  while (i < source.length) {
    if (out.length >= MAX_INLINE_NODES) {
      textBuf += source.slice(i);
      break;
    }
    const ch = source[i]!;

    // Hard/soft line breaks inside paragraph
    if (ch === "\n") {
      flushText();
      out.push({ type: "break" });
      i++;
      continue;
    }

    // Backslash escape for ASCII punctuation
    if (ch === "\\" && i + 1 < source.length && /[\\`*_{}[\]()#+\-.!|~>]/.test(source[i + 1]!)) {
      textBuf += source[i + 1]!;
      i += 2;
      continue;
    }

    // Inline code span (`...` or ``...``)
    if (ch === "`") {
      let ticks = 1;
      while (source[i + ticks] === "`") ticks++;
      const markerKey = `tick:${ticks}`;
      if (!exhaustedMarkers.has(markerKey)) {
        const close = findCodeSpanClose(source, i + ticks, ticks);
        if (close !== -1) {
          flushText();
          let code = source.slice(i + ticks, close);
          if (code.length >= 2 && code.startsWith(" ") && code.endsWith(" ") && code.trim().length > 0) {
            code = code.slice(1, -1);
          }
          out.push({ type: "code", value: code });
          i = close + ticks;
          continue;
        }
        exhaustedMarkers.add(markerKey);
      }
      textBuf += "`".repeat(ticks);
      i += ticks;
      continue;
    }

    // Markdown link [label](url) — O(1) lookup via lazy single-pass bracket/paren maps
    if (ch === "[" && !inLink && depth < 4) {
      if (!bracketMap) bracketMap = buildMatchingMap(source, "[", "]");
      const closeBracket = bracketMap.get(i) ?? -1;
      if (closeBracket !== -1 && source[closeBracket + 1] === "(") {
        if (!parenMap) parenMap = buildMatchingMap(source, "(", ")");
        const closeParen = parenMap.get(closeBracket + 1) ?? -1;
        if (closeParen !== -1) {
          const label = source.slice(i + 1, closeBracket);
          const rawTarget = source.slice(closeBracket + 2, closeParen).trim();
          const href = extractLinkHref(rawTarget);
          if (isSafeMarkdownUrl(href)) {
            flushText();
            out.push({
              type: "link",
              href,
              children: label ? parseInlineMarkdown(label, depth + 1, true) : [{ type: "text", value: href }],
            });
            i = closeParen + 1;
            continue;
          }
        }
      }
    }

    // Autolink https://... or http://...
    if (!inLink && (ch === "h" || ch === "H") && (i === 0 || !/[A-Za-z0-9]/.test(source[i - 1]!))) {
      AUTOLINK_RE.lastIndex = i;
      const match = AUTOLINK_RE.exec(source);
      if (match) {
        const cleanUrl = trimTrailingUrlPunctuation(match[0]);
        if (cleanUrl.length > 8 && isSafeMarkdownUrl(cleanUrl)) {
          flushText();
          out.push({ type: "link", href: cleanUrl, children: [{ type: "text", value: cleanUrl }] });
          i += cleanUrl.length;
          continue;
        }
      }
    }

    // Strikethrough ~~text~~
    if (ch === "~" && source[i + 1] === "~" && depth < 4 && !exhaustedMarkers.has("~~")) {
      const close = findMatchingClosing(source, i + 2, "~~");
      if (close === -1) {
        exhaustedMarkers.add("~~");
      } else if (close > i + 2) {
        flushText();
        out.push({ type: "del", children: parseInlineMarkdown(source.slice(i + 2, close), depth + 1, inLink) });
        i = close + 2;
        continue;
      }
    }

    // Bold **text** or __text__
    if ((ch === "*" && source[i + 1] === "*") || (ch === "_" && source[i + 1] === "_")) {
      const marker = ch + ch;
      const prevChar = i > 0 ? source[i - 1]! : "";
      const validUnderscoreStart = ch !== "_" || !/[A-Za-z0-9]/.test(prevChar);
      if (depth < 4 && validUnderscoreStart && !exhaustedMarkers.has(marker) && source[i + 2] && !/\s/.test(source[i + 2]!)) {
        const close = findMatchingClosing(source, i + 2, marker);
        if (close === -1) {
          exhaustedMarkers.add(marker);
        } else {
          const afterClose = source[close + 2] ?? "";
          const validUnderscoreEnd = ch !== "_" || !/[A-Za-z0-9]/.test(afterClose);
          if (close > i + 2 && !/\s/.test(source[close - 1]!) && validUnderscoreEnd) {
            flushText();
            out.push({ type: "strong", children: parseInlineMarkdown(source.slice(i + 2, close), depth + 1, inLink) });
            i = close + 2;
            continue;
          }
        }
      }
    }

    // Italic *text* or _text_
    if ((ch === "*" || ch === "_") && source[i + 1] !== ch && depth < 4 && !exhaustedMarkers.has(ch)) {
      const prevChar = i > 0 ? source[i - 1]! : "";
      const nextChar = source[i + 1] ?? "";
      const validUnderscoreStart = ch !== "_" || !/[A-Za-z0-9]/.test(prevChar);
      if (validUnderscoreStart && nextChar && !/\s/.test(nextChar)) {
        const close = findMatchingClosing(source, i + 1, ch);
        if (close === -1) {
          exhaustedMarkers.add(ch);
        } else {
          const afterClose = source[close + 1] ?? "";
          const validUnderscoreEnd = ch !== "_" || !/[A-Za-z0-9]/.test(afterClose);
          if (close > i + 1 && !/\s/.test(source[close - 1]!) && validUnderscoreEnd) {
            flushText();
            out.push({ type: "em", children: parseInlineMarkdown(source.slice(i + 1, close), depth + 1, inLink) });
            i = close + 1;
            continue;
          }
        }
      }
    }

    textBuf += ch;
    i++;
  }

  flushText();
  return out;
}

/** 単一走査 O(n) で同一行内の対応する括弧インデックスを構築する（コードスパン・エスケープ除外）。 */
function buildMatchingMap(source: string, openChar: string, closeChar: string): Map<number, number> {
  const map = new Map<number, number>();
  const stack: number[] = [];
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "\n") {
      stack.length = 0;
      continue;
    }
    if (openChar === "[" && ch === "`") {
      let ticks = 1;
      while (source[i + ticks] === "`") ticks++;
      const end = findCodeSpanClose(source, i + ticks, ticks);
      if (end !== -1) {
        i = end + ticks - 1;
        continue;
      }
      i += ticks - 1;
      continue;
    }
    if (ch === openChar) {
      stack.push(i);
    } else if (ch === closeChar && stack.length > 0) {
      const openIdx = stack.pop()!;
      map.set(openIdx, i);
    }
  }
  return map;
}

const MAX_MARKDOWN_PARSE_CHARS = 100_000;
const MAX_BLOCKS = 1_000;
const MAX_TABLE_COLS = 32;
const MAX_TABLE_CELLS = 2_000;

interface MarkdownParseBudget {
  blocks: number;
  tableCells: number;
}

export function parseMarkdown(
  source: string,
  blockDepth = 0,
  budget: MarkdownParseBudget = { blocks: 0, tableCells: 0 },
): MarkdownBlock[] {
  if (source.length > MAX_MARKDOWN_PARSE_CHARS) {
    return [{ type: "paragraph", children: [{ type: "text", value: source }] }];
  }
  const normalized = source.replace(/\r\n?/g, "\n");
  if (blockDepth >= MAX_BLOCK_DEPTH) {
    const trimmed = normalized.trim();
    if (!trimmed || budget.blocks >= MAX_BLOCKS) return [];
    budget.blocks += 1;
    return [{
      type: "paragraph",
      children: budget.blocks >= MAX_BLOCKS ? [{ type: "text", value: trimmed }] : parseInlineMarkdown(trimmed),
    }];
  }
  const lines = normalized.split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    if (budget.blocks >= MAX_BLOCKS - 1) {
      const rest = lines.slice(i).join("\n").trim();
      if (rest && budget.blocks < MAX_BLOCKS) {
        budget.blocks += 1;
        blocks.push({ type: "paragraph", children: [{ type: "text", value: rest }] });
      }
      break;
    }
    const line = lines[i]!;

    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block
    const fence = matchFenceOpen(line);
    if (fence) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !isFenceClose(lines[i]!, fence.marker, fence.length)) {
        codeLines.push(lines[i]!);
        i++;
      }
      if (i < lines.length) i++;
      budget.blocks += 1;
      blocks.push({ type: "code", lang: fence.lang, code: codeLines.join("\n") });
      continue;
    }

    // ATX Heading (linear-time parser; preserves trailing '#' like "# C#" without regex backtracking)
    const heading = matchAtxHeading(line);
    if (heading) {
      budget.blocks += 1;
      blocks.push({ type: "heading", level: heading.level, children: parseInlineMarkdown(heading.text) });
      i++;
      continue;
    }

    // Horizontal rule
    if (isHorizontalRule(line)) {
      budget.blocks += 1;
      blocks.push({ type: "hr" });
      i++;
      continue;
    }

    // Blockquote
    if (/^ {0,3}>/.test(line)) {
      if (budget.blocks >= MAX_BLOCKS - 2) {
        const rest = lines.slice(i).join("\n").trim();
        if (rest && budget.blocks < MAX_BLOCKS) {
          budget.blocks += 1;
          blocks.push({ type: "paragraph", children: [{ type: "text", value: rest }] });
        }
        break;
      }
      const quoteLines: string[] = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i]!)) {
        quoteLines.push(lines[i]!.replace(/^ {0,3}>\s?/, ""));
        i++;
      }
      budget.blocks += 1;
      blocks.push({ type: "blockquote", blocks: parseMarkdown(quoteLines.join("\n"), blockDepth + 1, budget) });
      continue;
    }

    // GFM Table（再帰全体で列数・累積セル数上限を共有し、超過時はプレーンテキストへフォールバック）
    if (line.includes("|") && i + 1 < lines.length) {
      const alignments = parseTableSeparator(lines[i + 1]!);
      if (alignments) {
        const rawHeaders = splitTableCells(line);
        const colCount = Math.max(rawHeaders.length, alignments.length);
        const tableStart = i;
        let rowEnd = i + 2;
        while (rowEnd < lines.length && lines[rowEnd]!.trim() && lines[rowEnd]!.includes("|")) {
          if (isHorizontalRule(lines[rowEnd]!)) break;
          rowEnd++;
        }
        const rowCount = rowEnd - (i + 2);
        const projectedCells = colCount * (rowCount + 1);
        if (colCount <= MAX_TABLE_COLS && budget.tableCells + projectedCells <= MAX_TABLE_CELLS) {
          budget.tableCells += projectedCells;
          budget.blocks += 1;
          const headers = Array.from({ length: colCount }, (_, idx) => parseInlineMarkdown(rawHeaders[idx] ?? ""));
          const normalizedAlign = Array.from({ length: colCount }, (_, idx) => alignments[idx] ?? null);
          const rows: MarkdownInline[][][] = [];
          for (let r = i + 2; r < rowEnd; r++) {
            const cells = splitTableCells(lines[r]!);
            rows.push(Array.from({ length: colCount }, (_, idx) => parseInlineMarkdown(cells[idx] ?? "")));
          }
          blocks.push({ type: "table", headers, alignments: normalizedAlign, rows });
          i = rowEnd;
          continue;
        }
        budget.blocks += 1;
        blocks.push({ type: "paragraph", children: [{ type: "text", value: lines.slice(tableStart, rowEnd).join("\n") }] });
        i = rowEnd;
        continue;
      }
    }

    // List (ordered or unordered, tight & loose, task-list & nested support)
    const listStart = matchListItem(line);
    if (listStart) {
      if (budget.blocks >= MAX_BLOCKS - 2) {
        const rest = lines.slice(i).join("\n").trim();
        if (rest && budget.blocks < MAX_BLOCKS) {
          budget.blocks += 1;
          blocks.push({ type: "paragraph", children: [{ type: "text", value: rest }] });
        }
        break;
      }
      const ordered = listStart.ordered;
      const start = listStart.start;
      const baseIndent = listStart.indent;
      const items: MarkdownListItem[] = [];
      budget.blocks += 1;

      while (i < lines.length) {
        if (budget.blocks >= MAX_BLOCKS - 2) break;
        const current = matchListItem(lines[i]!);
        if (!current || current.ordered !== ordered || current.indent !== baseIndent) break;

        let firstLine = current.content;
        let checked: boolean | undefined;
        const taskMatch = /^\[([ xX])\]\s+(.*)$/.exec(firstLine);
        if (taskMatch) {
          checked = taskMatch[1]!.toLowerCase() === "x";
          firstLine = taskMatch[2]!;
        }

        const itemLines = [firstLine];
        i++;
        while (i < lines.length) {
          const next = lines[i]!;
          if (!next.trim()) {
            // Check if next non-empty line is indented continuation
            let look = i + 1;
            while (look < lines.length && !lines[look]!.trim()) look++;
            if (look < lines.length && /^(\s+)/.exec(lines[look]!) && lines[look]!.search(/\S/) > baseIndent) {
              itemLines.push("");
              i++;
              continue;
            }
            break;
          }
          const sibling = matchListItem(next);
          if (sibling && sibling.indent <= baseIndent) break;
          const leadingSpaces = next.search(/\S/);
          if (leadingSpaces > baseIndent) {
            itemLines.push(next.slice(Math.min(leadingSpaces, baseIndent + 2)));
            i++;
            continue;
          }
          if (isBlockStarter(lines, i)) break;
          itemLines.push(next.trim());
          i++;
        }

        budget.blocks += 1;
        items.push({ checked, blocks: parseMarkdown(itemLines.join("\n"), blockDepth + 1, budget) });

        // Support loose lists (blank line between sibling items of the same list).
        if (i < lines.length && !lines[i]!.trim()) {
          let look = i;
          while (look < lines.length && !lines[look]!.trim()) look++;
          const nextItem = look < lines.length ? matchListItem(lines[look]!) : undefined;
          if (nextItem && nextItem.ordered === ordered && nextItem.indent === baseIndent) {
            i = look;
          }
        }
      }

      if (items.length > 0) blocks.push({ type: "list", ordered, start, items });
      continue;
    }

    // Paragraph
    const paraLines: string[] = [line];
    i++;
    while (i < lines.length && !isBlockStarter(lines, i)) {
      paraLines.push(lines[i]!);
      i++;
    }
    budget.blocks += 1;
    blocks.push({ type: "paragraph", children: parseInlineMarkdown(paraLines.join("\n")) });
  }

  return blocks;
}

const MARKDOWN_CACHE_LIMIT = 160;
const MARKDOWN_CACHE_MAX_CHARS = 65_536;
const markdownCache = new Map<string, readonly MarkdownBlock[]>();

/**
 * 確定済みメッセージ向けの LRU キャッシュ付き Markdown パース。
 * 会話の行き来やスクロール窓の再描画で同じ本文を毎回再パースしない。
 */
export function parseMarkdownCached(source: string): readonly MarkdownBlock[] {
  if (!source) return [];
  if (source.length > MARKDOWN_CACHE_MAX_CHARS) return parseMarkdown(source);
  const hit = markdownCache.get(source);
  if (hit) {
    markdownCache.delete(source);
    markdownCache.set(source, hit);
    return hit;
  }
  const parsed = parseMarkdown(source);
  markdownCache.set(source, parsed);
  if (markdownCache.size > MARKDOWN_CACHE_LIMIT) {
    const oldest = markdownCache.keys().next().value;
    if (oldest !== undefined) markdownCache.delete(oldest);
  }
  return parsed;
}
