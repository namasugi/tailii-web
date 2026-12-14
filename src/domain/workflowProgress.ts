import { locale, t } from "../i18n/locale";
import type {
  BackgroundCommandStopStatus,
  SubagentControlStatus,
  SubagentNode,
} from "../protocol/messages";

export type WorkflowTaskFilter = "all" | "agents" | "commands";
export type WorkflowTab = "running" | "finished" | "failed";

export interface WorkflowFlatRow {
  node: SubagentNode;
  indent: number;
}

export function isBackgroundCommand(node: SubagentNode): boolean {
  return node.kind === "command";
}

export function isCodexExec(node: SubagentNode): boolean {
  return node.kind === "codex_exec";
}

export function isSwarmWorker(node: SubagentNode): boolean {
  return node.kind === undefined && node.agentType === "swarm";
}

export function isAgentNode(node: SubagentNode): boolean {
  return !isBackgroundCommand(node);
}

export function nodeStartMs(node: SubagentNode): number {
  return node.startTs ?? node.ts;
}

export function nodeDurationMs(node: SubagentNode): number | undefined {
  if (node.status === "running" || node.startTs === undefined) return undefined;
  const diff = node.ts - node.startTs;
  return diff >= 0 ? diff : undefined;
}

export function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

export function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  if (totalSeconds < 60) return locale() === "en" ? `${totalSeconds}s` : `${totalSeconds}秒`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) {
    if (seconds === 0) return locale() === "en" ? `${minutes}m` : `${minutes}分`;
    return locale() === "en" ? `${minutes}m ${seconds}s` : `${minutes}分${seconds}秒`;
  }
  const hours = Math.floor(minutes / 60);
  const remMin = minutes % 60;
  return locale() === "en"
    ? (remMin ? `${hours}h ${remMin}m` : `${hours}h`)
    : (remMin ? `${hours}時間${remMin}分` : `${hours}時間`);
}

function collapseWhitespace(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

/** 先頭の `cd … && ` を外した 1 行のコマンドプレビュー（iOS BackgroundTaskText 相当）。 */
export function commandPreview(command: string): string {
  const collapsed = collapseWhitespace(command);
  const stripped = collapsed.replace(/^cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*&&\s*/i, "");
  return stripped || collapsed;
}

export function nodeTitle(node: SubagentNode): string {
  const label = node.label.trim();
  if (label) return label;
  if (node.command) return commandPreview(node.command);
  return node.agentType || node.nodeId;
}

export function nodeCommandLine(node: SubagentNode): string | undefined {
  if (!node.command) return undefined;
  const preview = commandPreview(node.command);
  if (!preview) return undefined;
  // 見出しがすでにコマンドそのものなら重複表示しない
  if (collapseWhitespace(node.label) === collapseWhitespace(node.command) || collapseWhitespace(node.label) === preview) {
    return undefined;
  }
  return preview;
}

export function titleIsCommand(node: SubagentNode): boolean {
  return Boolean(node.command) && nodeCommandLine(node) === undefined;
}

function formatModelSlug(model?: string | null): string | undefined {
  const slug = model?.trim();
  if (!slug) return undefined;
  const claudeMatch = /^claude-(opus|sonnet|haiku)-(\d+)(?:-(\d+))?/i.exec(slug);
  if (claudeMatch) {
    const family = claudeMatch[1]![0]!.toUpperCase() + claudeMatch[1]!.slice(1).toLowerCase();
    return claudeMatch[3] ? `${family} ${claudeMatch[2]}.${claudeMatch[3]}` : `${family} ${claudeMatch[2]}`;
  }
  return slug;
}

function formatEffort(effort?: string | null): string | undefined {
  const raw = effort?.trim();
  if (!raw) return undefined;
  const map: Record<string, [string, string]> = {
    minimal: ["最小", "Minimal"],
    low: ["低", "Low"],
    medium: ["中", "Medium"],
    high: ["高", "High"],
    xhigh: ["特高", "XHigh"],
    max: ["最大", "Max"],
  };
  const label = map[raw.toLowerCase()];
  return label ? t(label[0], label[1]) : raw;
}

export function nodeKindBadge(node: SubagentNode): { key: "swarm" | "command" | "codex" | "fork" | "agent"; label: string } {
  if (isBackgroundCommand(node)) return { key: "command", label: t("コマンド", "Command") };
  if (isCodexExec(node)) return { key: "codex", label: "Codex" };
  if (isSwarmWorker(node)) return { key: "swarm", label: "Swarm" };
  if (node.agentType === "fork") return { key: "fork", label: t("分岐", "Fork") };
  return { key: "agent", label: t("サブエージェント", "Subagent") };
}

export function nodeSubtitle(node: SubagentNode): string {
  if (isBackgroundCommand(node)) return t("バックグラウンドコマンド", "Background Command");
  const kind = node.agentType === "fork"
    ? t("分岐（会話を継承）", "Fork (inherits conversation)")
    : isSwarmWorker(node)
      ? t("Swarm ワーカー", "Swarm Worker")
      : isCodexExec(node)
        ? "Codex"
        : node.agentType;
  const model = formatModelSlug(node.model);
  const effort = formatEffort(node.effort);
  const parts: string[] = [];
  if (model) {
    if (node.agentType === model || node.agentType === node.model) parts.push(model);
    else parts.push(kind, model);
  } else if (kind) {
    parts.push(kind);
  }
  if (effort) parts.push(effort);
  return parts.join(" · ");
}

export function nodeStatusLabel(node: SubagentNode): string {
  if (node.status === "running") return t("実行中", "Running");
  if (node.status === "completed") return t("完了", "Done");
  return isBackgroundCommand(node) || isCodexExec(node) ? t("失敗", "Failed") : t("エラー", "Error");
}

function normalizedParent(value: string | null | undefined): string | null {
  return !value || value === "root" ? null : value;
}

export function buildParentMap(nodes: readonly SubagentNode[]): Map<string, string | null> {
  const map = new Map<string, string | null>();
  for (const node of nodes) {
    map.set(node.nodeId, normalizedParent(node.parentNodeId));
  }
  return map;
}

/** 親が無い / root / 自分自身 / 未着 / 循環する親は最上位 (null) として扱う（iOS WorkflowProgressModel 準拠）。 */
export function effectiveParent(node: SubagentNode, parents: Map<string, string | null>): string | null {
  const parent = normalizedParent(node.parentNodeId);
  if (!parent || parent === node.nodeId || !parents.has(parent)) return null;
  let cursor: string | null = parent;
  let steps = 0;
  while (cursor && steps <= parents.size) {
    if (cursor === node.nodeId) return null;
    cursor = parents.get(cursor) ?? null;
    steps += 1;
  }
  return parent;
}

export function sortAgentNodes(nodes: readonly SubagentNode[]): SubagentNode[] {
  return [...nodes].sort((a, b) => {
    if (a.depth !== b.depth) return a.depth - b.depth;
    if (a.ts !== b.ts) return a.ts - b.ts;
    return a.nodeId.localeCompare(b.nodeId);
  });
}

export function sortBackgroundCommands(nodes: readonly SubagentNode[]): SubagentNode[] {
  return [...nodes].sort((a, b) => {
    const aRun = a.status === "running" ? 1 : 0;
    const bRun = b.status === "running" ? 1 : 0;
    if (aRun !== bRun) return bRun - aRun;
    if (a.ts !== b.ts) return b.ts - a.ts;
    return a.nodeId.localeCompare(b.nodeId);
  });
}

export function flatRows(nodes: readonly SubagentNode[]): WorkflowFlatRow[] {
  const sorted = sortAgentNodes(nodes);
  const parents = buildParentMap(sorted);
  const out: WorkflowFlatRow[] = [];

  function append(parentId: string | null, indent: number): void {
    const children = sorted.filter(node => effectiveParent(node, parents) === parentId);
    for (const child of children) {
      out.push({ node: child, indent });
      append(child.nodeId, indent + 1);
    }
  }
  append(null, 0);
  return out;
}

function collectRootSubtrees(agentNodes: readonly SubagentNode[]): SubagentNode[][] {
  const sorted = sortAgentNodes(agentNodes);
  const parents = buildParentMap(sorted);
  const roots = sorted.filter(node => effectiveParent(node, parents) === null);
  return roots.map(root => {
    const subtree: SubagentNode[] = [root];
    const queue: string[] = [root.nodeId];
    while (queue.length > 0) {
      const parentId = queue.pop()!;
      const children = sorted.filter(node => effectiveParent(node, parents) === parentId);
      for (const child of children) {
        subtree.push(child);
        queue.push(child.nodeId);
      }
    }
    return subtree;
  });
}

export function filterIncludesAgents(filter: WorkflowTaskFilter): boolean {
  return filter === "all" || filter === "agents";
}

export function filterIncludesCommands(filter: WorkflowTaskFilter): boolean {
  return filter === "all" || filter === "commands";
}

export function runningRows(nodes: readonly SubagentNode[], filter: WorkflowTaskFilter): WorkflowFlatRow[] {
  const agents = filterIncludesAgents(filter)
    ? collectRootSubtrees(nodes.filter(isAgentNode))
      .filter(subtree => subtree.some(n => n.status === "running"))
      .flatMap(subtree => flatRows(subtree))
    : [];
  const commands = filterIncludesCommands(filter)
    ? sortBackgroundCommands(nodes.filter(n => isBackgroundCommand(n) && n.status === "running"))
      .map(node => ({ node, indent: 0 }))
    : [];
  return [...agents, ...commands];
}

export function finishedRows(nodes: readonly SubagentNode[], filter: WorkflowTaskFilter): WorkflowFlatRow[] {
  const groups: Array<{ ts: number; order: number; rows: WorkflowFlatRow[] }> = [];
  if (filterIncludesAgents(filter)) {
    const subtrees = collectRootSubtrees(nodes.filter(isAgentNode));
    subtrees.forEach((subtree, order) => {
      if (subtree.some(n => n.status === "running")) return;
      const maxTs = Math.max(...subtree.map(n => n.ts));
      groups.push({ ts: maxTs, order, rows: flatRows(subtree) });
    });
  }
  if (filterIncludesCommands(filter)) {
    const base = groups.length;
    const doneCommands = sortBackgroundCommands(nodes.filter(n => isBackgroundCommand(n) && n.status !== "running"));
    doneCommands.forEach((node, offset) => {
      groups.push({ ts: node.ts, order: base + offset, rows: [{ node, indent: 0 }] });
    });
  }
  groups.sort((a, b) => (a.ts === b.ts ? a.order - b.order : b.ts - a.ts));
  return groups.flatMap(g => g.rows);
}

export function failedRows(nodes: readonly SubagentNode[], filter: WorkflowTaskFilter): WorkflowFlatRow[] {
  return nodes
    .filter(n => n.status === "error" && (isBackgroundCommand(n) ? filterIncludesCommands(filter) : filterIncludesAgents(filter)))
    .sort((a, b) => (a.ts === b.ts ? a.nodeId.localeCompare(b.nodeId) : b.ts - a.ts))
    .map(node => ({ node, indent: 0 }));
}

export function focusRunningNode(nodes: readonly SubagentNode[]): SubagentNode | undefined {
  let best: SubagentNode | undefined;
  for (const node of nodes) {
    if (node.status !== "running") continue;
    if (!best) {
      best = node;
      continue;
    }
    const left = nodeStartMs(best);
    const right = nodeStartMs(node);
    if (right > left || (right === left && node.nodeId < best.nodeId)) {
      best = node;
    }
  }
  return best;
}

export function earliestRunningStartMs(nodes: readonly SubagentNode[]): number | undefined {
  let earliest: number | undefined;
  for (const node of nodes) {
    if (node.status !== "running") continue;
    const start = nodeStartMs(node);
    if (earliest === undefined || start < earliest) earliest = start;
  }
  return earliest;
}

export function treeParentNode(node: SubagentNode, allNodes: readonly SubagentNode[]): SubagentNode | undefined {
  const agents = allNodes.filter(isAgentNode);
  const parents = buildParentMap(agents);
  const parentId = effectiveParent(node, parents);
  return parentId ? agents.find(n => n.nodeId === parentId) : undefined;
}

export function commandsLaunchedBy(parentNodeId: string, allNodes: readonly SubagentNode[]): SubagentNode[] {
  return sortBackgroundCommands(allNodes.filter(n => isBackgroundCommand(n) && n.parentNodeId === parentNodeId));
}

export function isOneShotSubagent(node: SubagentNode, sessionAgent: "claude" | "codex" | "agy"): boolean {
  return sessionAgent === "claude" && (node.agentType === "Explore" || node.agentType === "Plan");
}

export function buildAgentMessagePrompt(sessionAgent: "claude" | "codex" | "agy", node: SubagentNode, text: string): string {
  const label = nodeTitle(node);
  if (sessionAgent === "agy") {
    return t(
      `バックグラウンドのエージェント「${label}」（会話 ID: ${node.nodeId}）に、次の内容を伝えてください。伝えたら、ほかの作業は増やさないでください。\n\n${text}`,
      `Send the following message to background agent "${label}" (conversation ID: ${node.nodeId}). Do not start any additional work afterward.\n\n${text}`,
    );
  }
  return t(
    `バックグラウンドのエージェント「${label}」（ID: ${node.nodeId}）に、SendMessage で次の内容を伝えてください。伝えたら、ほかの作業は増やさないでください。\n\n${text}`,
    `Use SendMessage to send the following message to background agent "${label}" (ID: ${node.nodeId}). Do not start any additional work afterward.\n\n${text}`,
  );
}

export function buildAgentStopPrompt(sessionAgent: "claude" | "codex" | "agy", node: SubagentNode): string {
  const label = nodeTitle(node);
  if (sessionAgent === "agy") {
    return t(
      `バックグラウンドのエージェント「${label}」（会話 ID: ${node.nodeId}）を停止してください。停止したら、ほかの作業は増やさないでください。`,
      `Stop background agent "${label}" (conversation ID: ${node.nodeId}). Do not start any additional work afterward.`,
    );
  }
  return t(
    `バックグラウンドのエージェント「${label}」（ID: ${node.nodeId}）を TaskStop で停止してください。停止したら、ほかの作業は増やさないでください。`,
    `Use TaskStop to stop background agent "${label}" (ID: ${node.nodeId}). Do not start any additional work afterward.`,
  );
}

export function quoteCommandForComposer(
  node: SubagentNode,
  output: string,
  hostOmitted = false,
  maxLines = 80,
  maxChars = 6000,
): string {
  const state = node.status === "running"
    ? t("実行中", "running")
    : node.status === "completed"
      ? (node.exitCode !== undefined ? t(`完了・exit ${node.exitCode}`, `done, exit ${node.exitCode}`) : t("完了", "done"))
      : (node.exitCode !== undefined ? t(`失敗・exit ${node.exitCode}`, `failed, exit ${node.exitCode}`) : t("失敗", "failed"));
  const lines = [t(`バックグラウンドコマンドの出力です（${state}）。`, `Background command output (${state}).`)];
  lines.push("");
  lines.push(node.command ? `$ ${node.command}` : nodeTitle(node));

  const rawLines = output.replace(/\r\n?/g, "\n").split("\n");
  let truncated = rawLines.length > maxLines;
  let tailText = (truncated ? rawLines.slice(-maxLines) : rawLines).join("\n");
  if (tailText.length > maxChars) {
    tailText = tailText.slice(-maxChars);
    truncated = true;
  }
  let longestTicks = 0;
  let run = 0;
  for (const ch of tailText) {
    run = ch === "`" ? run + 1 : 0;
    if (run > longestTicks) longestTicks = run;
  }
  const fence = "`".repeat(Math.max(3, longestTicks + 1));
  lines.push("");
  lines.push(fence);
  if (truncated || hostOmitted) lines.push(t("…（前略）", "... (truncated)"));
  lines.push(tailText.trim() ? tailText : t("（出力なし）", "(no output)"));
  lines.push(fence);
  return lines.join("\n");
}

export function subagentControlError(status: SubagentControlStatus | undefined, error?: string, allowNotRunning = false): string | undefined {
  if (!status) {
    return t(
      "ホストから応答がありませんでした。接続を確認し、ホストが古い場合は更新してから再度お試しください。",
      "No response from host. Check connection or update tailii-host.",
    );
  }
  if (status === "ok") return undefined;
  if (status === "not_running") {
    return allowNotRunning ? undefined : t("このエージェントはもう動いていませんでした。", "This agent is no longer running.");
  }
  if (status === "unsupported") {
    return t("この会話ではこの操作に対応していません。", "This operation is not supported for this session.");
  }
  return error || t("操作できませんでした。", "Operation failed.");
}

export function commandStopError(status: BackgroundCommandStopStatus | undefined, error?: string): string | undefined {
  if (!status) return t("ホストから応答がありませんでした。", "No response from host.");
  if (status === "stopped" || status === "not_running") return undefined;
  if (status === "not_found") return t("対象のバックグラウンドコマンドが見つかりませんでした。", "Background command not found.");
  return error || t("コマンドを停止できませんでした。", "Could not stop command.");
}
