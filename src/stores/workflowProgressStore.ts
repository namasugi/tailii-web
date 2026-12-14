import { createSignal } from "solid-js";
import {
  buildAgentMessagePrompt,
  buildAgentStopPrompt,
  commandStopError,
  earliestRunningStartMs,
  focusRunningNode,
  isAgentNode,
  isBackgroundCommand,
  isCodexExec,
  isSwarmWorker,
  subagentControlError,
} from "../domain/workflowProgress";
import { t } from "../i18n/locale";
import type { ControlMessage, SubagentNode, SubagentTranscriptEntry } from "../protocol/messages";
import type { WsClient } from "../protocol/wsClient";

export interface WorkflowTranscriptState {
  loading: boolean;
  entries: SubagentTranscriptEntry[];
  omitted: number;
  error?: string;
}

export interface WorkflowStoreDeps {
  socket: () => WsClient | undefined;
  version: () => number;
  isDemo: () => boolean;
  sessionAgent: () => "claude" | "codex" | "agy" | undefined;
  sessionName?: () => string | undefined;
  sendToConversation: (text: string) => Promise<boolean>;
}

export function createWorkflowProgressStore(deps: WorkflowStoreDeps) {
  const [nodesMap, setNodesMap] = createSignal<Record<string, SubagentNode>>({});
  const [stoppingIds, setStoppingIds] = createSignal<Record<string, boolean>>({});
  const [stoppingAll, setStoppingAll] = createSignal(false);
  const [sendingNodeId, setSendingNodeId] = createSignal<string>();
  const [transcripts, setTranscripts] = createSignal<Record<string, WorkflowTranscriptState>>({});
  const demoTranscripts = new Map<string, SubagentTranscriptEntry[]>();
  let epoch = 0;

  const allNodes = () => Object.values(nodesMap());
  const agentNodes = () => allNodes().filter(isAgentNode);
  const commandNodes = () => allNodes().filter(isBackgroundCommand);
  const runningTaskCount = () => allNodes().filter(n => n.status === "running").length;
  const finishedTaskCount = () => allNodes().filter(n => n.status !== "running").length;
  const failedTaskCount = () => allNodes().filter(n => n.status === "error").length;
  const runningAgentCount = () => agentNodes().filter(n => n.status === "running" && !isSwarmWorker(n)).length;
  const runningSwarmCount = () => agentNodes().filter(n => n.status === "running" && isSwarmWorker(n)).length;
  const runningCommandCount = () => commandNodes().filter(n => n.status === "running").length;
  const controllableRunningCount = () => agentNodes().filter(n => n.status === "running" && !isCodexExec(n)).length;
  const hasNodes = () => allNodes().length > 0;
  const hasAgents = () => agentNodes().length > 0;
  const hasCommands = () => commandNodes().length > 0;
  const focusRunning = () => focusRunningNode(allNodes());
  const earliestStartMs = () => earliestRunningStartMs(allNodes());

  function reset(): void {
    epoch += 1;
    setNodesMap({});
    setStoppingIds({});
    setStoppingAll(false);
    setSendingNodeId(undefined);
    setTranscripts({});
    demoTranscripts.clear();
    transcriptSeq.clear();
  }

  function upsertNode(node: SubagentNode): void {
    setNodesMap(prev => {
      const existing = prev[node.nodeId];
      if (existing && JSON.stringify(existing) === JSON.stringify(node)) return prev;
      return { ...prev, [node.nodeId]: node };
    });
  }

  function ingest(event: ControlMessage): boolean {
    if (event.type !== "subagent_node") return false;
    const { type: _type, v: _v, ...node } = event;
    upsertNode(node);
    return true;
  }

  function seedDemo(nodes: readonly SubagentNode[], logs: Record<string, SubagentTranscriptEntry[]>): void {
    reset();
    const map: Record<string, SubagentNode> = {};
    for (const node of nodes) map[node.nodeId] = node;
    setNodesMap(map);
    for (const [id, entries] of Object.entries(logs)) {
      demoTranscripts.set(id, [...entries]);
    }
  }

  function settleNotRunning(nodeIds?: string[]): void {
    const nowMs = Date.now();
    setNodesMap(prev => {
      const targets = nodeIds ?? Object.values(prev)
        .filter(n => n.status === "running" && !isBackgroundCommand(n) && !isCodexExec(n))
        .map(n => n.nodeId);
      let changed = false;
      const next = { ...prev };
      for (const id of targets) {
        const node = next[id];
        if (!node || node.status !== "running") continue;
        next[id] = {
          ...node,
          status: "completed",
          currentActivity: null,
          ts: Math.max(node.ts, nowMs),
          startTs: node.startTs ?? node.ts,
        };
        changed = true;
      }
      return changed ? next : prev;
    });
  }

  const transcriptSeq = new Map<string, number>();

  async function loadTranscript(nodeId: string, before?: number): Promise<void> {
    const curEpoch = epoch;
    const seq = (transcriptSeq.get(nodeId) ?? 0) + 1;
    transcriptSeq.set(nodeId, seq);
    const existing = transcripts()[nodeId];
    setTranscripts(prev => ({
      ...prev,
      [nodeId]: {
        loading: true,
        entries: existing?.entries ?? [],
        omitted: existing?.omitted ?? 0,
      },
    }));

    if (deps.isDemo()) {
      const entries = demoTranscripts.get(nodeId) ?? [];
      setTranscripts(prev => ({
        ...prev,
        [nodeId]: { loading: false, entries: [...entries], omitted: 0 },
      }));
      return;
    }

    const client = deps.socket();
    if (!client) {
      setTranscripts(prev => ({
        ...prev,
        [nodeId]: {
          loading: false,
          entries: existing?.entries ?? [],
          omitted: existing?.omitted ?? 0,
          error: t("ホストに接続していません。", "Not connected to host."),
        },
      }));
      return;
    }

    try {
      const session = deps.sessionName?.();
      const reply = await client.request(
        {
          type: "subagent_transcript_request",
          v: deps.version(),
          id: client.makeId(),
          nodeId,
          ...(before !== undefined ? { before } : {}),
          ...(session ? { session } : {}),
        },
        10_000,
        { accept: msg => msg.type === "subagent_transcript_response" && msg.nodeId === nodeId },
      );
      if (curEpoch !== epoch || transcriptSeq.get(nodeId) !== seq) return;
      if (reply.type !== "subagent_transcript_response") return;
      setTranscripts(prev => {
        const current = prev[nodeId];
        const merged = before !== undefined && current
          ? [...reply.entries, ...current.entries]
          : reply.entries;
        return {
          ...prev,
          [nodeId]: {
            loading: false,
            entries: merged,
            omitted: reply.omitted,
          },
        };
      });
    } catch (error) {
      if (curEpoch !== epoch || transcriptSeq.get(nodeId) !== seq) return;
      setTranscripts(prev => ({
        ...prev,
        [nodeId]: {
          loading: false,
          entries: prev[nodeId]?.entries ?? [],
          omitted: prev[nodeId]?.omitted ?? 0,
          error: error instanceof Error ? error.message : String(error),
        },
      }));
    }
  }

  async function stopCommand(nodeId: string): Promise<{ ok: boolean; error?: string }> {
    const curEpoch = epoch;
    if (stoppingIds()[nodeId]) return { ok: false };
    setStoppingIds(prev => ({ ...prev, [nodeId]: true }));
    try {
      if (deps.isDemo()) {
        settleNotRunning([nodeId]);
        return { ok: true };
      }
      const client = deps.socket();
      if (!client) return { ok: false, error: t("ホストに接続していません。", "Not connected to host.") };
      const session = deps.sessionName?.();
      const reply = await client.request(
        { type: "background_command_stop_request", v: deps.version(), id: client.makeId(), nodeId, ...(session ? { session } : {}) },
        22_000,
        { accept: msg => msg.type === "background_command_stop_response" && msg.nodeId === nodeId },
      );
      if (curEpoch !== epoch) return { ok: false, error: t("会話が切り替わりました。", "Conversation changed.") };
      if (reply.type !== "background_command_stop_response") {
        return { ok: false, error: commandStopError(undefined) };
      }
      if (reply.status === "stopped" || reply.status === "not_running") {
        settleNotRunning([nodeId]);
        return { ok: true };
      }
      return { ok: false, error: commandStopError(reply.status, reply.error) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      if (curEpoch === epoch) {
        setStoppingIds(prev => {
          const next = { ...prev };
          delete next[nodeId];
          return next;
        });
      }
    }
  }

  async function stopAllAgents(): Promise<{ ok: boolean; error?: string }> {
    const curEpoch = epoch;
    if (stoppingAll()) return { ok: false };
    setStoppingAll(true);
    try {
      if (deps.isDemo()) {
        settleNotRunning();
        return { ok: true };
      }
      const client = deps.socket();
      if (!client) return { ok: false, error: t("ホストに接続していません。", "Not connected to host.") };
      const session = deps.sessionName?.();
      const reply = await client.request(
        { type: "subagent_control_request", v: deps.version(), id: client.makeId(), action: "stop_all", ...(session ? { session } : {}) },
        18_000,
        { accept: msg => msg.type === "subagent_control_response" },
      );
      if (curEpoch !== epoch) return { ok: false, error: t("会話が切り替わりました。", "Conversation changed.") };
      if (reply.type !== "subagent_control_response") {
        return { ok: false, error: subagentControlError(undefined, undefined, true) };
      }
      const err = subagentControlError(reply.status, reply.error, true);
      if (!err) {
        if (reply.status === "not_running") settleNotRunning();
        return { ok: true };
      }
      return { ok: false, error: err };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      if (curEpoch === epoch) setStoppingAll(false);
    }
  }

  async function stopAgent(node: SubagentNode): Promise<{ ok: boolean; error?: string }> {
    const curEpoch = epoch;
    if (stoppingIds()[node.nodeId]) return { ok: false };
    setStoppingIds(prev => ({ ...prev, [node.nodeId]: true }));
    try {
      if (deps.isDemo()) {
        settleNotRunning([node.nodeId]);
        return { ok: true };
      }
      const agent = deps.sessionAgent() ?? "claude";
      if (agent === "codex") {
        const client = deps.socket();
        if (!client) return { ok: false, error: t("ホストに接続していません。", "Not connected to host.") };
        const session = deps.sessionName?.();
        const reply = await client.request(
          { type: "subagent_control_request", v: deps.version(), id: client.makeId(), action: "stop", nodeId: node.nodeId, ...(session ? { session } : {}) },
          18_000,
          { accept: msg => msg.type === "subagent_control_response" },
        );
        if (curEpoch !== epoch) return { ok: false, error: t("会話が切り替わりました。", "Conversation changed.") };
        if (reply.type !== "subagent_control_response") return { ok: false, error: subagentControlError(undefined) };
        if (reply.status === "not_running") settleNotRunning([node.nodeId]);
        const err = subagentControlError(reply.status, reply.error);
        return err ? { ok: false, error: err } : { ok: true };
      }
      // Claude / Agy は会話本体へ停止依頼を送る（iOS WorkflowProgressModel と同じ経路）
      const sent = await deps.sendToConversation(buildAgentStopPrompt(agent, node));
      return sent ? { ok: true } : { ok: false, error: t("停止依頼を送信できませんでした。", "Could not send stop request.") };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      if (curEpoch === epoch) {
        setStoppingIds(prev => {
          const next = { ...prev };
          delete next[node.nodeId];
          return next;
        });
      }
    }
  }

  async function messageAgent(node: SubagentNode, text: string): Promise<{ ok: boolean; error?: string }> {
    const trimmed = text.trim();
    if (!trimmed || sendingNodeId()) return { ok: false };
    const curEpoch = epoch;
    setSendingNodeId(node.nodeId);
    try {
      if (deps.isDemo()) {
        const list = demoTranscripts.get(node.nodeId) ?? [];
        const updated: SubagentTranscriptEntry[] = [
          ...list,
          { role: "user", text: trimmed, ts: Date.now() },
          { role: "assistant", text: t("了解しました。ご指示の内容を反映して進めます。", "Got it. Applying your instructions now."), ts: Date.now() + 200 },
        ];
        demoTranscripts.set(node.nodeId, updated);
        setTranscripts(prev => ({
          ...prev,
          [node.nodeId]: { loading: false, entries: updated, omitted: 0 },
        }));
        return { ok: true };
      }
      const agent = deps.sessionAgent() ?? "claude";
      if (agent === "codex") {
        const client = deps.socket();
        if (!client) return { ok: false, error: t("ホストに接続していません。", "Not connected to host.") };
        const session = deps.sessionName?.();
        const reply = await client.request(
          { type: "subagent_control_request", v: deps.version(), id: client.makeId(), action: "message", nodeId: node.nodeId, text: trimmed, ...(session ? { session } : {}) },
          18_000,
          { accept: msg => msg.type === "subagent_control_response" },
        );
        if (curEpoch !== epoch) return { ok: false, error: t("会話が切り替わりました。", "Conversation changed.") };
        if (reply.type !== "subagent_control_response") return { ok: false, error: subagentControlError(undefined) };
        const err = subagentControlError(reply.status, reply.error);
        return err ? { ok: false, error: err } : { ok: true };
      }
      const sent = await deps.sendToConversation(buildAgentMessagePrompt(agent, node, trimmed));
      return sent ? { ok: true } : { ok: false, error: t("指示を送信できませんでした。", "Could not send message.") };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      if (curEpoch === epoch) setSendingNodeId(undefined);
    }
  }

  return {
    nodesMap,
    allNodes,
    agentNodes,
    commandNodes,
    runningTaskCount,
    finishedTaskCount,
    failedTaskCount,
    runningAgentCount,
    runningSwarmCount,
    runningCommandCount,
    controllableRunningCount,
    hasNodes,
    hasAgents,
    hasCommands,
    focusRunning,
    earliestStartMs,
    stoppingIds,
    stoppingAll,
    sendingNodeId,
    transcripts,
    reset,
    ingest,
    seedDemo,
    settleNotRunning,
    loadTranscript,
    stopCommand,
    stopAllAgents,
    stopAgent,
    messageAgent,
  };
}

export type WorkflowProgressStore = ReturnType<typeof createWorkflowProgressStore>;
