import { t } from "../i18n/locale";

export interface ParsedDiffLine {
  kind: "hunk" | "add" | "del" | "ctx" | "meta";
  oldLine?: number;
  newLine?: number;
  text: string;
}

export interface ParsedDiffFile {
  header: string;
  path: string;
  additions: number;
  deletions: number;
  lines: ParsedDiffLine[];
}

const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

export function parseUnifiedDiff(diff: string): ParsedDiffFile[] {
  const normalized = diff.replaceAll("\r\n", "\n");
  if (!normalized.trim()) return [];
  const rawLines = normalized.split("\n");
  const files: ParsedDiffFile[] = [];
  let current: ParsedDiffFile | undefined;
  let oldNum = 0;
  let newNum = 0;
  let oldRem = 0;
  let newRem = 0;

  function createFile(header: string, path: string): ParsedDiffFile {
    const file: ParsedDiffFile = { header, path, additions: 0, deletions: 0, lines: [] };
    files.push(file);
    oldRem = 0;
    newRem = 0;
    return file;
  }

  for (const line of rawLines) {
    const inHunk = oldRem > 0 || newRem > 0;
    if (!inHunk && line.startsWith("diff --git ")) {
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      const path = match ? match[2]! : line.slice("diff --git ".length);
      current = createFile(line, path);
      continue;
    }
    if (!current) {
      if (line.startsWith("--- ") || line.startsWith("+++ ") || HUNK_RE.test(line)) {
        current = createFile("diff", "diff");
      } else {
        continue;
      }
    }
    if (!inHunk) {
      if (line.startsWith("+++ b/")) {
        current.path = line.slice("+++ b/".length);
        current.lines.push({ kind: "meta", text: line });
        continue;
      }
      if (line.startsWith("--- ") || line.startsWith("+++ ") || line.startsWith("index ")
        || line.startsWith("new file mode") || line.startsWith("deleted file mode")
        || line.startsWith("rename from ") || line.startsWith("rename to ") || line.startsWith("Binary files ")) {
        current.lines.push({ kind: "meta", text: line });
        continue;
      }
      const hunk = HUNK_RE.exec(line);
      if (hunk) {
        oldNum = Number.parseInt(hunk[1]!, 10);
        oldRem = hunk[2] !== undefined ? Number.parseInt(hunk[2], 10) : 1;
        newNum = Number.parseInt(hunk[3]!, 10);
        newRem = hunk[4] !== undefined ? Number.parseInt(hunk[4], 10) : 1;
        current.lines.push({ kind: "hunk", text: line });
        continue;
      }
    }
    if (line.startsWith("+")) {
      current.additions++;
      if (newRem > 0) newRem--;
      current.lines.push({ kind: "add", newLine: newNum++, text: line.slice(1) });
    } else if (line.startsWith("-")) {
      current.deletions++;
      if (oldRem > 0) oldRem--;
      current.lines.push({ kind: "del", oldLine: oldNum++, text: line.slice(1) });
    } else if (line.startsWith("\\ ")) {
      current.lines.push({ kind: "meta", text: line });
    } else if (line.startsWith(" ")) {
      if (oldRem > 0) oldRem--;
      if (newRem > 0) newRem--;
      current.lines.push({ kind: "ctx", oldLine: oldNum++, newLine: newNum++, text: line.slice(1) });
    }
  }
  return files;
}

export function buildAiCommitPrompt(files: readonly string[], note: string): string {
  const lines = [
    t(
      "以下の変更内容を確認して、適切な日本語のコミットメッセージで git commit してください（push はしないでください）。",
      "Please review the following changes and run git commit with an appropriate English commit message (do not push).",
    ),
  ];
  if (files.length) {
    lines.push("", t("対象ファイル:", "Target files:"), ...files.map(file => `- ${file}`));
  }
  if (note.trim()) {
    lines.push("", t(`補足: ${note.trim()}`, `Note: ${note.trim()}`));
  }
  return lines.join("\n");
}
