import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { For, Show } from "@solidjs/web";
import {
  commandsLaunchedBy,
  failedRows,
  finishedRows,
  formatDuration,
  formatElapsed,
  isBackgroundCommand,
  isCodexExec,
  isOneShotSubagent,
  isSwarmWorker,
  nodeCommandLine,
  nodeDurationMs,
  nodeKindBadge,
  nodeStartMs,
  nodeStatusLabel,
  nodeSubtitle,
  nodeTitle,
  quoteCommandForComposer,
  runningRows,
  titleIsCommand,
  treeParentNode,
  type WorkflowTab,
  type WorkflowTaskFilter,
} from "../domain/workflowProgress";
import { formatLocaleTime, t } from "../i18n/locale";
import type { SubagentNode } from "../protocol/messages";
import type { WorkflowProgressStore } from "../stores/workflowProgressStore";
import { ApiIcon } from "./ApiIcon";
import { MarkdownContent } from "./MarkdownContent";
import { Sheet } from "./Sheet";
import { SignalSpinner, UiIcon } from "./UiIcon";
import "./workflowProgress.css";

export interface WorkflowProgressSheetProps {
  workflow: WorkflowProgressStore;
  sessionAgent: "claude" | "codex" | "agy";
  connected: boolean;
  onClose: () => void;
  onQuoteToComposer: (text: string) => void;
  onOpenUrl?: (url: string) => void;
}

function NodeGlyph(props: { node: SubagentNode; size?: number }) {
  const size = () => props.size ?? 16;
  return (
    <span class="wf-badge" data-status={props.node.status} data-kind={nodeKindBadge(props.node).key} aria-hidden="true">
      <Show when={isBackgroundCommand(props.node)} fallback={
        <Show when={props.node.agentType === "fork"} fallback={
          <Show when={isSwarmWorker(props.node)} fallback={
            <Show when={isCodexExec(props.node)} fallback={<ApiIcon name="sparkles" size={size()} />}>
              <ApiIcon name="cpu" size={size()} />
            </Show>
          }>
            <ApiIcon name="bolt" size={size()} />
          </Show>
        }>
          <UiIcon name="branch" size={size()} />
        </Show>
      }>
        <ApiIcon name="terminal-2" size={size()} />
      </Show>
      <Show when={props.node.status === "completed"}>
        <span class="wf-badge-corner" data-tone="ok"><ApiIcon name="check" size={9} /></span>
      </Show>
      <Show when={props.node.status === "error"}>
        <span class="wf-badge-corner" data-tone="err">!</span>
      </Show>
    </span>
  );
}

export function WorkflowProgressSheet(props: WorkflowProgressSheetProps) {
  const [tab, setTab] = createSignal<WorkflowTab>(props.workflow.runningTaskCount() > 0 ? "running" : "finished");
  const [filter, setFilter] = createSignal<WorkflowTaskFilter>("all");
  const [selectedNodeId, setSelectedNodeId] = createSignal<string>();
  const [confirmStopAll, setConfirmStopAll] = createSignal(false);
  const [confirmStopNodeId, setConfirmStopNodeId] = createSignal<string>();
  const [actionError, setActionError] = createSignal<string>();
  const [actionNotice, setActionNotice] = createSignal<string>();
  const [copiedCmd, setCopiedCmd] = createSignal(false);
  const [nowMs, setNowMs] = createSignal(Date.now());
  const drafts = new Map<string, string>();
  const [draft, setDraft] = createSignal("");
  let copyTimer: number | undefined;

  const isRunning = () => props.workflow.runningTaskCount() > 0;
  createEffect(isRunning, (running) => {
    if (!running) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  });

  onCleanup(() => {
    if (copyTimer !== undefined) window.clearTimeout(copyTimer);
  });

  const allNodes = () => props.workflow.allNodes();
  const nodesMap = () => props.workflow.nodesMap();
  const selectedNode = createMemo(() => {
    const id = selectedNodeId();
    return id ? nodesMap()[id] : undefined;
  });

  const rows = createMemo(() => {
    const nodes = allNodes();
    const currentFilter = props.workflow.hasAgents() && props.workflow.hasCommands() ? filter() : "all";
    if (tab() === "running") return runningRows(nodes, currentFilter);
    if (tab() === "failed") return failedRows(nodes, currentFilter);
    return finishedRows(nodes, currentFilter);
  });

  const transcript = createMemo(() => {
    const id = selectedNodeId();
    return id ? props.workflow.transcripts()[id] : undefined;
  });

  const parentNode = createMemo(() => {
    const node = selectedNode();
    return node ? treeParentNode(node, allNodes()) : undefined;
  });

  const childCommands = createMemo(() => {
    const node = selectedNode();
    return node && !isBackgroundCommand(node) ? commandsLaunchedBy(node.nodeId, allNodes()) : [];
  });

  const canMessageSelected = createMemo(() => {
    const node = selectedNode();
    if (!node || isBackgroundCommand(node) || isCodexExec(node)) return false;
    return !isOneShotSubagent(node, props.sessionAgent);
  });

  const canStopNode = (node: SubagentNode) => {
    if (node.status !== "running") return false;
    if (isCodexExec(node)) return false;
    return true;
  };

  function openNode(nodeId: string): void {
    const prevId = selectedNodeId();
    if (prevId) drafts.set(prevId, draft());
    setSelectedNodeId(nodeId);
    setDraft(drafts.get(nodeId) ?? "");
    setActionError(undefined);
    setActionNotice(undefined);
    setConfirmStopNodeId(undefined);
    setCopiedCmd(false);
    void props.workflow.loadTranscript(nodeId);
  }

  function backToList(): void {
    const prevId = selectedNodeId();
    if (prevId) drafts.set(prevId, draft());
    setSelectedNodeId(undefined);
    setActionError(undefined);
    setActionNotice(undefined);
    setConfirmStopNodeId(undefined);
  }

  async function executeStopNode(node: SubagentNode): Promise<void> {
    setActionError(undefined);
    setActionNotice(undefined);
    setConfirmStopNodeId(undefined);
    const result = isBackgroundCommand(node)
      ? await props.workflow.stopCommand(node.nodeId)
      : await props.workflow.stopAgent(node);
    if (!result.ok) {
      setActionError(result.error || t("停止できませんでした。", "Could not stop task."));
    } else {
      setActionNotice(isBackgroundCommand(node)
        ? t("コマンドを停止しました。", "Command stopped.")
        : props.sessionAgent === "codex"
          ? t("停止を指示しました。", "Stop requested.")
          : t("会話本体へ停止を依頼しました。", "Asked main conversation to stop agent."));
    }
  }

  async function executeStopAll(): Promise<void> {
    setConfirmStopAll(false);
    setActionError(undefined);
    setActionNotice(undefined);
    const result = await props.workflow.stopAllAgents();
    if (!result.ok) {
      setActionError(result.error || t("すべて停止できませんでした。", "Could not stop all agents."));
    } else {
      setActionNotice(t("実行中のエージェントへ停止を指示しました。", "Requested stop for running agents."));
    }
  }

  async function submitMessage(node: SubagentNode): Promise<void> {
    const text = draft().trim();
    if (!text || !props.connected || props.workflow.sendingNodeId()) return;
    setActionError(undefined);
    setActionNotice(undefined);
    const result = await props.workflow.messageAgent(node, text);
    if (result.ok) {
      drafts.delete(node.nodeId);
      if (selectedNodeId() === node.nodeId) {
        setDraft("");
        setActionNotice(props.sessionAgent === "codex"
          ? t("エージェントへ送信しました。", "Sent to agent.")
          : t("会話本体経由でエージェントへ依頼しました。", "Sent via main conversation."));
      }
    } else if (selectedNodeId() === node.nodeId) {
      setActionError(result.error || t("送信できませんでした。", "Could not send message."));
    }
  }

  function copyCommandText(command: string): void {
    const done = () => {
      setCopiedCmd(true);
      if (copyTimer !== undefined) window.clearTimeout(copyTimer);
      copyTimer = window.setTimeout(() => setCopiedCmd(false), 1600);
    };
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(command).then(done).catch(() => {});
      return;
    }
    try {
      const area = document.createElement("textarea");
      area.value = command;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      if (document.execCommand("copy")) done();
      document.body.removeChild(area);
    } catch { /* ignore */ }
  }

  const commandOutputText = createMemo(() => {
    const state = transcript();
    if (!state) return "";
    return state.entries.map(entry => entry.text).filter(Boolean).join("\n");
  });

  const ownerLabelOf = (node: SubagentNode): string | undefined => {
    if (!isBackgroundCommand(node) || !node.parentNodeId) return undefined;
    const owner = nodesMap()[node.parentNodeId];
    return owner ? nodeTitle(owner) : undefined;
  };

  return (
    <Sheet
      class="wf-sheet"
      title={selectedNode() ? nodeTitle(selectedNode()!) : t("バックグラウンドタスク", "Background Tasks")}
      swipeToDismiss
      swipeDownToDismiss="header"
      onClose={props.onClose}
      header={(dismiss) => (
        <>
          <Show when={selectedNode()} fallback={
            <h2>{t("バックグラウンドタスク", "Background Tasks")}</h2>
          }>
            {node => (
              <div class="wf-detail-header">
                <button type="button" class="icon-button wf-back-btn" aria-label={t("一覧へ戻る", "Back to list")} onClick={backToList}>
                  <ApiIcon name="arrow-left" size={18} />
                </button>
                <div class="wf-detail-header-copy">
                  <h2>{nodeTitle(node())}</h2>
                  <small>{nodeSubtitle(node())}</small>
                </div>
              </div>
            )}
          </Show>
          <div class="sheet-actions">
            <Show when={!selectedNode() && props.workflow.controllableRunningCount() > 0}>
              <button
                type="button"
                class="action-button wf-stop-all-btn"
                disabled={!props.connected || props.workflow.stoppingAll()}
                onClick={() => {
                  setActionError(undefined);
                  setConfirmStopAll(true);
                }}
              >
                <ApiIcon name={props.workflow.stoppingAll() ? "loader-2" : "player-stop"} size={14}
                  class={props.workflow.stoppingAll() ? "api-agent-progress-icon" : undefined} />
                <span>{t("すべて停止", "Stop All")}</span>
              </button>
            </Show>
            <Show when={selectedNode()}>
              {node => (
                <button
                  type="button"
                  class="icon-button"
                  aria-label={t("出力を更新", "Refresh output")}
                  title={t("出力を更新", "Refresh output")}
                  disabled={transcript()?.loading}
                  onClick={() => void props.workflow.loadTranscript(node().nodeId)}
                >
                  <ApiIcon name="refresh" size={17} />
                </button>
              )}
            </Show>
            <button type="button" class="icon-button" aria-label={t("閉じる", "Close")} autofocus onClick={() => dismiss()}>×</button>
          </div>
        </>
      )}
    >
      <div class="wf-body">
        <Show when={actionError()}>{err => <p class="error-message wf-banner" role="alert">{err()}</p>}</Show>
        <Show when={actionNotice()}>{msg => <p class="wf-notice" role="status">{msg()}</p>}</Show>

        <Show when={confirmStopAll()}>
          <div class="wf-confirm-box" role="alertdialog" aria-label={t("すべて停止の確認", "Confirm stop all")}>
            <p>{t(`実行中のエージェント（${props.workflow.controllableRunningCount()}件）をすべて停止しますか？`, `Stop all ${props.workflow.controllableRunningCount()} running agents?`)}</p>
            <div class="wf-confirm-actions">
              <button type="button" class="action-button" onClick={() => setConfirmStopAll(false)}>{t("キャンセル", "Cancel")}</button>
              <button type="button" class="action-button wf-btn-danger" disabled={!props.connected || props.workflow.stoppingAll()} onClick={() => void executeStopAll()}>
                {t("すべて停止", "Stop All")}
              </button>
            </div>
          </div>
        </Show>

        <Show when={selectedNode()} fallback={
          <div class="wf-list-view">
            <header class="wf-hero">
              <div class="wf-hero-kanji" aria-hidden="true">群</div>
              <svg class="wf-hero-traces" viewBox="0 0 320 64" preserveAspectRatio="none" aria-hidden="true">
                <path class="wf-trace-a" d="M120 18H210L226 10H320" fill="none" stroke-width="1.5" vector-effect="non-scaling-stroke" />
                <path class="wf-trace-b" d="M148 34H238L252 26H320" fill="none" stroke-width="1.5" vector-effect="non-scaling-stroke" />
                <path class="wf-trace-c" d="M170 50H264L276 42H320" fill="none" stroke-width="1.5" vector-effect="non-scaling-stroke" />
              </svg>
              <div class="wf-hero-overlay">
                <span class="mono wf-hero-kicker">TAILII // SWARM DECK</span>
                <div class="wf-hero-stats mono">
                  <span class="wf-hero-stat" data-tone="run">RUN {props.workflow.runningTaskCount()}</span>
                  <span class="wf-hero-stat" data-tone="ok">DONE {props.workflow.finishedTaskCount()}</span>
                  <Show when={props.workflow.failedTaskCount() > 0}>
                    <span class="wf-hero-stat" data-tone="err">ERR {props.workflow.failedTaskCount()}</span>
                  </Show>
                </div>
              </div>
            </header>
            <div class="wf-tabs" role="group" aria-label={t("状態で絞り込み", "Filter by status")}>
              <button type="button" aria-pressed={tab() === "running" ? "true" : "false"}
                onClick={() => setTab("running")}>
                <span>{t("実行中", "Running")}</span>
                <span class="wf-tab-count mono">{props.workflow.runningTaskCount()}</span>
              </button>
              <button type="button" aria-pressed={tab() === "finished" ? "true" : "false"}
                onClick={() => setTab("finished")}>
                <span>{t("完了", "Done")}</span>
                <span class="wf-tab-count mono">{props.workflow.finishedTaskCount()}</span>
              </button>
              <Show when={props.workflow.failedTaskCount() > 0 || tab() === "failed"}>
                <button type="button" data-tone="err" aria-pressed={tab() === "failed" ? "true" : "false"}
                  onClick={() => setTab("failed")}>
                  <span>{t("失敗", "Failed")}</span>
                  <span class="wf-tab-count mono">{props.workflow.failedTaskCount()}</span>
                </button>
              </Show>
            </div>

            <Show when={props.workflow.hasAgents() && props.workflow.hasCommands()}>
              <div class="wf-kind-filter" role="group" aria-label={t("種類で絞り込み", "Filter by kind")}>
                <button type="button" aria-pressed={filter() === "all" ? "true" : "false"} onClick={() => setFilter("all")}>
                  {t("すべて", "All")}
                </button>
                <button type="button" aria-pressed={filter() === "agents" ? "true" : "false"} onClick={() => setFilter("agents")}>
                  {t("エージェント / Swarm", "Agents / Swarm")}
                </button>
                <button type="button" aria-pressed={filter() === "commands" ? "true" : "false"} onClick={() => setFilter("commands")}>
                  {t("コマンド", "Commands")}
                </button>
              </div>
            </Show>

            <Show when={rows().length > 0} fallback={
              <p class="empty-state wf-empty">
                {tab() === "running"
                  ? t("現在実行中のバックグラウンドタスクはありません。", "No background tasks currently running.")
                  : tab() === "failed"
                    ? t("失敗したタスクはありません。", "No failed tasks.")
                    : t("完了したタスクはありません。", "No completed tasks yet.")}
              </p>
            }>
              <ul class="wf-list">
                <For each={rows()} keyed={row => row.node.nodeId}>{row => {
                  const node = () => row().node;
                  const kind = () => nodeKindBadge(node());
                  const cmdLine = () => nodeCommandLine(node());
                  const owner = () => ownerLabelOf(node());
                  const duration = () => nodeDurationMs(node());
                  const isStopping = () => Boolean(props.workflow.stoppingIds()[node().nodeId]);
                  const confirming = () => confirmStopNodeId() === node().nodeId;
                  return (
                    <li class="wf-row-item" style={{ "--wf-indent": `${Math.min(row().indent, 4) * 16}px` }}>
                      <div class="wf-row-shell">
                        <button type="button" class="wf-row" onClick={() => openNode(node().nodeId)}>
                          <NodeGlyph node={node()} />
                          <span class="wf-row-copy">
                            <span class="wf-row-title-line">
                              <span class="wf-kind-chip mono" data-kind={kind().key}>{kind().label}</span>
                              <span class={`wf-row-title${titleIsCommand(node()) ? " mono" : ""}`}>{nodeTitle(node())}</span>
                            </span>
                            <Show when={cmdLine()}>
                              {line => <span class="wf-row-cmd mono">$ {line()}</span>}
                            </Show>
                            <Show when={!isBackgroundCommand(node())} fallback={
                              <Show when={owner()}>
                                {ownerName => (
                                  <span class="wf-row-sub">
                                    <ApiIcon name="sparkles" size={11} />
                                    <span>{t(`起動元: ${ownerName()}`, `Launched by ${ownerName()}`)}</span>
                                  </span>
                                )}
                              </Show>
                            }>
                              <span class="wf-row-sub">{nodeSubtitle(node())}</span>
                            </Show>
                            <Show when={node().status === "running" && node().currentActivity}>
                              {activity => <span class="wf-row-activity">{activity()}</span>}
                            </Show>
                          </span>
                          <span class="wf-row-meta">
                            <Show when={!isStopping()} fallback={<SignalSpinner size={15} />}>
                              <Show when={node().status === "running"} fallback={
                                <>
                                  <time class="mono wf-row-time">
                                    {formatLocaleTime(new Date(node().ts), { hour: "2-digit", minute: "2-digit", hour12: false })}
                                  </time>
                                  <Show when={duration() !== undefined}>
                                    <span class="wf-row-dur mono">{formatDuration(duration()!)}</span>
                                  </Show>
                                  <Show when={node().exitCode !== undefined && node().exitCode !== 0}>
                                    <span class="wf-exit-tag mono">exit {node().exitCode}</span>
                                  </Show>
                                </>
                              }>
                                <span class="wf-row-elapsed mono">{formatElapsed(nowMs() - nodeStartMs(node()))}</span>
                              </Show>
                            </Show>
                          </span>
                        </button>
                        <Show when={canStopNode(node())}>
                          <button
                            type="button"
                            class="icon-button wf-row-stop"
                            aria-label={t(`${nodeTitle(node())} を停止`, `Stop ${nodeTitle(node())}`)}
                            title={t("停止", "Stop")}
                            disabled={!props.connected || isStopping()}
                            onClick={() => setConfirmStopNodeId(confirming() ? undefined : node().nodeId)}
                          >
                            <ApiIcon name="player-stop" size={16} />
                          </button>
                        </Show>
                      </div>
                      <Show when={confirming()}>
                        <div class="wf-confirm-inline">
                          <span>
                            {isBackgroundCommand(node())
                              ? t("このバックグラウンドコマンドを停止しますか？", "Stop this background command?")
                              : props.sessionAgent === "codex"
                                ? t("このエージェントを停止しますか？", "Stop this agent?")
                                : t("会話本体にこのエージェントの停止を依頼しますか？", "Ask main conversation to stop this agent?")}
                          </span>
                          <div class="wf-confirm-actions">
                            <button type="button" class="action-button" onClick={() => setConfirmStopNodeId(undefined)}>{t("キャンセル", "Cancel")}</button>
                            <button type="button" class="action-button wf-btn-danger" disabled={!props.connected || isStopping()} onClick={() => void executeStopNode(node())}>
                              {t("停止する", "Stop")}
                            </button>
                          </div>
                        </div>
                      </Show>
                    </li>
                  );
                }}</For>
              </ul>
            </Show>
          </div>
        }>
          {node => {
            const isCmd = () => isBackgroundCommand(node());
            const isStopping = () => Boolean(props.workflow.stoppingIds()[node().nodeId]);
            const duration = () => nodeDurationMs(node());
            const state = () => transcript();
            const entries = () => state()?.entries ?? [];
            const omitted = () => state()?.omitted ?? 0;
            return (
              <div class="wf-detail-view">
                <section class="wf-detail-card">
                  <div class="wf-detail-card-top">
                    <NodeGlyph node={node()} size={18} />
                    <div class="wf-detail-card-meta">
                      <div class="wf-detail-badges">
                        <span class="wf-status-pill" data-status={node().status}>{nodeStatusLabel(node())}</span>
                        <span class="wf-kind-chip mono" data-kind={nodeKindBadge(node()).key}>{nodeKindBadge(node()).label}</span>
                        <Show when={node().exitCode !== undefined && node().exitCode !== 0}>
                          <span class="wf-exit-tag mono">exit {node().exitCode}</span>
                        </Show>
                      </div>
                      <div class="wf-detail-timing mono">
                        <Show when={node().status === "running"} fallback={
                          <>
                            <span>{formatLocaleTime(new Date(node().ts), { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })}</span>
                            <Show when={duration() !== undefined}><span>· {formatDuration(duration()!)}</span></Show>
                          </>
                        }>
                          <span>{t("経過", "Elapsed")} {formatElapsed(nowMs() - nodeStartMs(node()))}</span>
                        </Show>
                      </div>
                    </div>
                  </div>
                  <Show when={node().status === "running" && node().currentActivity}>
                    {activity => <p class="wf-detail-activity">{activity()}</p>}
                  </Show>
                  <Show when={parentNode()}>
                    {parent => (
                      <button type="button" class="wf-parent-link" onClick={() => openNode(parent().nodeId)}>
                        <ApiIcon name="sparkles" size={13} />
                        <span>{t("親エージェント:", "Parent:")} {nodeTitle(parent())}</span>
                        <ApiIcon name="chevron-right" size={13} />
                      </button>
                    )}
                  </Show>
                  <div class="wf-detail-actions">
                    <Show when={isCmd()}>
                      <button
                        type="button"
                        class="action-button"
                        disabled={state()?.loading && entries().length === 0}
                        onClick={() => {
                          const quote = quoteCommandForComposer(node(), commandOutputText(), omitted() > 0);
                          props.onQuoteToComposer(quote);
                          props.onClose();
                        }}
                      >
                        <ApiIcon name="messages" size={15} />
                        <span>{t("チャットに引用", "Quote to Chat")}</span>
                      </button>
                    </Show>
                    <Show when={canStopNode(node())}>
                      <Show when={confirmStopNodeId() === node().nodeId} fallback={
                        <button
                          type="button"
                          class="action-button wf-btn-danger"
                          disabled={!props.connected || isStopping()}
                          onClick={() => setConfirmStopNodeId(node().nodeId)}
                        >
                          <ApiIcon name={isStopping() ? "loader-2" : "player-stop"} size={15}
                            class={isStopping() ? "api-agent-progress-icon" : undefined} />
                          <span>{t("停止する", "Stop")}</span>
                        </button>
                      }>
                        <button type="button" class="action-button" onClick={() => setConfirmStopNodeId(undefined)}>
                          {t("キャンセル", "Cancel")}
                        </button>
                        <button type="button" class="action-button wf-btn-danger" disabled={!props.connected || isStopping()} onClick={() => void executeStopNode(node())}>
                          {t("本当に停止", "Confirm Stop")}
                        </button>
                      </Show>
                    </Show>
                  </div>
                </section>

                <Show when={isCmd() && node().command}>
                  {cmd => (
                    <section class="wf-section">
                      <div class="wf-section-head">
                        <h4>{t("コマンド", "Command")}</h4>
                        <button type="button" class="wf-copy-btn" onClick={() => copyCommandText(cmd())}>
                          <ApiIcon name={copiedCmd() ? "circle-check" : "copy"} size={13} />
                          <span>{copiedCmd() ? t("コピー済み", "Copied") : t("コピー", "Copy")}</span>
                        </button>
                      </div>
                      <pre class="wf-cmd-full mono"><code>$ {cmd()}</code></pre>
                    </section>
                  )}
                </Show>

                <Show when={childCommands().length > 0}>
                  <section class="wf-section">
                    <h4>{t("起動したバックグラウンドコマンド", "Launched Background Commands")}</h4>
                    <ul class="wf-child-cmds">
                      <For each={childCommands()}>{cmd => (
                        <li>
                          <button type="button" class="wf-child-cmd-btn" onClick={() => openNode(cmd.nodeId)}>
                            <NodeGlyph node={cmd} size={14} />
                            <span class="wf-child-cmd-copy">
                              <strong>{nodeTitle(cmd)}</strong>
                              <Show when={cmd.command}><small class="mono">$ {cmd.command}</small></Show>
                            </span>
                            <ApiIcon name="chevron-right" size={14} />
                          </button>
                        </li>
                      )}</For>
                    </ul>
                  </section>
                </Show>

                <section class="wf-section wf-transcript-section">
                  <div class="wf-section-head">
                    <h4>{isCmd() ? t("出力", "Output") : t("アクティビティ / 発言ログ", "Activity & Transcript")}</h4>
                    <Show when={omitted() > 0}>
                      <button
                        type="button"
                        class="wf-copy-btn"
                        disabled={state()?.loading}
                        onClick={() => void props.workflow.loadTranscript(node().nodeId, omitted())}
                      >
                        <span>{t(`以前を読み込む (${omitted()})`, `Load earlier (${omitted()})`)}</span>
                      </button>
                    </Show>
                  </div>

                  <Show when={state()?.error}>{err => <p class="error-message" role="alert">{err()}</p>}</Show>
                  <Show when={state()?.loading && entries().length === 0}>
                    <div class="wf-loading"><SignalSpinner size={20} /></div>
                  </Show>
                  <Show when={!state()?.loading && entries().length === 0}>
                    <p class="empty-state wf-empty">
                      {isCmd() ? t("出力はまだありません。", "No output yet.") : t("ログはまだありません。", "No transcript entries yet.")}
                    </p>
                  </Show>
                  <Show when={entries().length > 0}>
                    <Show when={!isCmd()} fallback={
                      <pre class="wf-output-pre mono"><code>{commandOutputText()}</code></pre>
                    }>
                      <ol class="wf-transcript-list">
                        <For each={entries()}>{entry => (
                          <li class="wf-entry" data-role={entry.role} data-kind={entry.kind}>
                            <Show when={entry.role === "tool"} fallback={
                              <>
                                <div class="wf-entry-head mono">
                                  <span>{entry.role === "user" ? t("指示", "Prompt") : nodeTitle(node())}</span>
                                  <Show when={entry.ts}>
                                    {ts => <time>{formatLocaleTime(new Date(ts()), { hour: "2-digit", minute: "2-digit", hour12: false })}</time>}
                                  </Show>
                                </div>
                                <MarkdownContent text={entry.text} onOpenUrl={props.onOpenUrl} />
                              </>
                            }>
                              <details class="wf-entry-tool">
                                <summary class="mono">
                                  <span class="wf-entry-tool-tag">{entry.kind === "tool_result" ? "RESULT" : "TOOL"}</span>
                                  <span>{entry.text.split("\n")[0]}</span>
                                </summary>
                                <pre class="mono">{entry.text}</pre>
                              </details>
                            </Show>
                          </li>
                        )}</For>
                      </ol>
                    </Show>
                  </Show>
                </section>

                <Show when={canMessageSelected()}>
                  <form class="wf-composer" onSubmit={(event) => { event.preventDefault(); void submitMessage(node()); }}>
                    <textarea
                      rows={2}
                      value={draft()}
                      disabled={!props.connected || Boolean(props.workflow.sendingNodeId())}
                      aria-label={isSwarmWorker(node())
                        ? t(`${nodeTitle(node())} へ追加の指示`, `Instructions for ${nodeTitle(node())}`)
                        : t("エージェントへ追加の指示", "Follow-up instructions for agent")}
                      placeholder={isSwarmWorker(node())
                        ? t(`${nodeTitle(node())} へ追加の指示を送る…`, `Send instructions to ${nodeTitle(node())}…`)
                        : t("このエージェントへ追加の指示を送る…", "Send follow-up instructions to this agent…")}
                      onInput={event => setDraft(event.currentTarget.value)}
                      onKeyDown={event => {
                        if (event.key === "Enter" && !event.isComposing && event.keyCode !== 229 && (event.metaKey || event.ctrlKey)) {
                          event.preventDefault();
                          void submitMessage(node());
                        }
                      }}
                    />
                    <button
                      type="submit"
                      class="action-button action-primary wf-send-btn"
                      disabled={!props.connected || !draft().trim() || Boolean(props.workflow.sendingNodeId())}
                      aria-label={t("送信", "Send")}
                    >
                      <ApiIcon name={props.workflow.sendingNodeId() === node().nodeId ? "loader-2" : "send"} size={17}
                        class={props.workflow.sendingNodeId() === node().nodeId ? "api-agent-progress-icon" : undefined} />
                    </button>
                  </form>
                </Show>
              </div>
            );
          }}
        </Show>
      </div>
    </Sheet>
  );
}
