import { t } from "../i18n/locale";
import type { ChatTool } from "../protocol/messages";
import type { ChatRow } from "./chatTimeline";

export type ChatDisplayRow =
  | Exclude<ChatRow, { kind: "tool" }>
  | { kind: "tool"; id: string; rowKey: string; tool: ChatTool }
  | { kind: "toolGroup"; id: string; rowKey: string; rowKeys: string[]; tools: ChatTool[] };

const EDIT_TOOLS = new Set(["Edit", "MultiEdit", "Write", "NotebookEdit", "edit_file", "write_file", "apply_patch"]);
const READ_TOOLS = new Set(["Read", "Grep", "Glob", "LS", "read_file", "list_dir", "grep_search", "find_by_name"]);
const COMMAND_TOOLS = new Set(["Bash", "run_command", "Shell", "exec_command"]);
const TODO_TOOLS = new Set(["TodoWrite", "update_steps", "TaskCreate", "TaskUpdate"]);

export interface ToolGroupSummary {
  text: string;
  count: number;
  addedLines: number;
  removedLines: number;
}

/**
 * 連続するツール実行行を 1 つのグループへまとめる（iPhone `ToolActivityGroupRow` 相当）。
 * 1 件だけのツール行はそのまま単体行として返す。
 */
export function groupChatDisplayRows(rows: readonly ChatRow[]): ChatDisplayRow[] {
  const result: ChatDisplayRow[] = [];
  let pendingTools: Extract<ChatRow, { kind: "tool" }>[] = [];

  const flushTools = () => {
    if (pendingTools.length === 0) return;
    if (pendingTools.length === 1) {
      const only = pendingTools[0]!;
      result.push({ kind: "tool", id: only.id, rowKey: `tool:${only.id}`, tool: only.tool });
    } else {
      const first = pendingTools[0]!;
      const last = pendingTools[pendingTools.length - 1]!;
      result.push({
        kind: "toolGroup",
        id: `${first.id}..${last.id}`,
        rowKey: `tool:${first.id}`,
        rowKeys: pendingTools.map(item => `tool:${item.id}`),
        tools: pendingTools.map(item => item.tool),
      });
    }
    pendingTools = [];
  };

  for (const row of rows) {
    if (row.kind === "tool") {
      pendingTools.push(row);
    } else {
      flushTools();
      result.push(row);
    }
  }
  flushTools();
  return result;
}

/** ツールグループ内の種別ごとの件数と増減行数を要約する（iPhone `ToolActivitySummary` 準拠）。 */
export function summarizeToolGroup(tools: readonly ChatTool[]): ToolGroupSummary {
  let commands = 0;
  let edits = 0;
  let reads = 0;
  let todos = 0;
  let deliveries = 0;
  let mcp = 0;
  let others = 0;
  let addedLines = 0;
  let removedLines = 0;

  for (const tool of tools) {
    addedLines += tool.addedLines ?? 0;
    removedLines += tool.removedLines ?? 0;
    if (tool.files?.length) {
      deliveries += 1;
    } else if (COMMAND_TOOLS.has(tool.name) || (tool.command && !EDIT_TOOLS.has(tool.name) && !READ_TOOLS.has(tool.name))) {
      commands += 1;
    } else if (EDIT_TOOLS.has(tool.name) || tool.diff) {
      edits += 1;
    } else if (TODO_TOOLS.has(tool.name)) {
      todos += 1;
    } else if (READ_TOOLS.has(tool.name)) {
      reads += 1;
    } else if (tool.name === "MCP" || tool.name.startsWith("mcp_")) {
      mcp += 1;
    } else {
      others += 1;
    }
  }

  const parts: string[] = [];
  if (commands > 0) parts.push(t(`${commands}件のコマンドを実行`, `Ran ${commands} ${commands === 1 ? "command" : "commands"}`));
  if (edits > 0) parts.push(t(`${edits}件のファイルを変更`, `Edited ${edits} ${edits === 1 ? "file" : "files"}`));
  if (todos > 0) parts.push(t("Todoを更新", "Updated todo"));
  if (reads > 0) parts.push(t(`${reads}件を読み取り`, `Read ${reads} ${reads === 1 ? "item" : "items"}`));
  if (deliveries > 0) parts.push(t(`${deliveries}件のファイルを送信`, `Sent ${deliveries} ${deliveries === 1 ? "file" : "files"}`));
  if (mcp > 0) parts.push(t(`${mcp}件のMCP操作`, `${mcp} MCP ${mcp === 1 ? "action" : "actions"}`));
  if (others > 0) parts.push(t(`${others}件のツールを実行`, `Ran ${others} ${others === 1 ? "tool" : "tools"}`));

  return {
    text: parts.length > 0 ? parts.join(t("・", " · ")) : t(`${tools.length}件のツールを実行`, `Ran ${tools.length} tools`),
    count: tools.length,
    addedLines,
    removedLines,
  };
}
