import { createEffect, createSignal } from "solid-js";
import { Show } from "@solidjs/web";
import {
  commandPreview,
  formatElapsed,
  isBackgroundCommand,
  isCodexExec,
  isSwarmWorker,
  nodeTitle,
} from "../domain/workflowProgress";
import { t } from "../i18n/locale";
import type { WorkflowProgressStore } from "../stores/workflowProgressStore";
import { ApiIcon } from "./ApiIcon";
import "./workflowProgress.css";

export interface WorkflowProgressBarProps {
  workflow: WorkflowProgressStore;
  onOpen: () => void;
}

export function WorkflowProgressBar(props: WorkflowProgressBarProps) {
  const [nowMs, setNowMs] = createSignal(Date.now());
  const isRunning = () => props.workflow.runningTaskCount() > 0;
  const failureCount = () => props.workflow.failedTaskCount();

  createEffect(isRunning, (running) => {
    if (!running) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  });

  const elapsed = () => {
    const start = props.workflow.earliestStartMs();
    if (!isRunning() || start === undefined) return undefined;
    return formatElapsed(nowMs() - start);
  };

  const focusText = () => {
    const focus = props.workflow.focusRunning();
    if (!focus) return undefined;
    if (isBackgroundCommand(focus)) {
      return { mono: true, text: focus.command ? `$ ${commandPreview(focus.command)}` : nodeTitle(focus) };
    }
    const prefix = isCodexExec(focus) ? "Codex" : isSwarmWorker(focus) ? "Swarm" : undefined;
    const activity = focus.currentActivity?.trim() || undefined;
    return {
      mono: false,
      text: [prefix, nodeTitle(focus), activity].filter(Boolean).join(" · "),
    };
  };

  const breakdownTags = () => {
    const tags: Array<{ kind: "swarm" | "agent" | "command"; label: string }> = [];
    const swarms = props.workflow.runningSwarmCount();
    const agents = props.workflow.runningAgentCount();
    const cmds = props.workflow.runningCommandCount();
    if (swarms > 0) tags.push({ kind: "swarm", label: `Swarm ${swarms}` });
    if (agents > 0) tags.push({ kind: "agent", label: t(`子 ${agents}`, `Sub ${agents}`) });
    if (cmds > 0) tags.push({ kind: "command", label: `Cmd ${cmds}` });
    return tags;
  };

  return (
    <Show when={props.workflow.hasNodes()}>
      <div class="wf-pill-wrap">
        <button
          type="button"
          class="wf-pill"
          data-state={isRunning() ? "running" : failureCount() > 0 ? "error" : "completed"}
          aria-label={t("バックグラウンドタスク・サブエージェント・Swarm の一覧を開く", "Open background tasks, subagents, and swarm list")}
          onClick={() => props.onOpen()}
        >
          <span class="wf-pill-lead" aria-hidden="true">
            <Show when={isRunning()} fallback={
              <Show when={failureCount() > 0} fallback={<ApiIcon name="circle-check" size={15} />}>
                <ApiIcon name="alert-triangle" size={15} />
              </Show>
            }>
              <span class="wf-eq-bars"><i /><i /><i /></span>
            </Show>
          </span>
          <span class="wf-pill-copy">
            <span class="wf-pill-head">
              <Show when={isRunning()} fallback={
                <span class="wf-pill-summary">
                  <strong>{t(`完了 ${props.workflow.finishedTaskCount()}`, `Done ${props.workflow.finishedTaskCount()}`)}</strong>
                  <Show when={failureCount() > 0}>
                    <span class="wf-pill-fail">{t(`失敗 ${failureCount()}`, `Failed ${failureCount()}`)}</span>
                  </Show>
                </span>
              }>
                <span class="wf-pill-summary">
                  <strong>{t(`実行中 ${props.workflow.runningTaskCount()}`, `Running ${props.workflow.runningTaskCount()}`)}</strong>
                  {breakdownTags().map(tag => (
                    <span class="wf-pill-tag mono" data-kind={tag.kind}>{tag.label}</span>
                  ))}
                </span>
              </Show>
              <Show when={elapsed()}>
                {time => <span class="wf-pill-elapsed mono">{time()}</span>}
              </Show>
            </span>
            <Show when={isRunning() && focusText()}>
              {focus => (
                <span class={`wf-pill-focus${focus().mono ? " mono" : ""}`}>{focus().text}</span>
              )}
            </Show>
          </span>
          <ApiIcon name="chevron-right" size={15} class="wf-pill-chevron" />
        </button>
      </div>
    </Show>
  );
}
