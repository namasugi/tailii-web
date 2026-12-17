import { apiAgentOutcome, apiAgentProgressDisplay } from "../domain/apiAgent";
import type { SessionRecovery } from "../domain/sessionFilters";
import { t } from "../i18n/locale";
import type { ApiAgentStatus } from "../protocol/apiAgentWire";
import type { AppStore } from "../stores/appStore";
import type { ChatLiveActivity } from "../stores/chatStore";
import type { ApiIconName } from "./ApiIcon";
import { recoveryLabels } from "./sessionRecovery";

export type LiveWaiting = "approval" | "question";

export interface LiveContext {
  ready: boolean;
  fresh: boolean;
  link: ReturnType<AppStore["chat"]["link"]>;
  switchingRoute: boolean;
  recovery?: SessionRecovery;
  waiting?: LiveWaiting;
}

export interface LiveState {
  label: string;
  icon: ApiIconName;
  tone: "working" | "waiting" | "stopping" | "done" | "idle" | "issue" | "stale";
  toolName?: string;
  waitingKind?: LiveWaiting;
}

function waitingState(kind: LiveWaiting): LiveState {
  return kind === "approval"
    ? { label: t("承認待ち", "Approval needed"), icon: "shield", tone: "waiting", waitingKind: "approval" }
    : { label: t("回答待ち", "Needs answer"), icon: "message-question", tone: "waiting", waitingKind: "question" };
}

const sdkWorkingIcons = { starting: "terminal-2", thinking: "brain", responding: "messages", tool: "code" } as const;

export function hasFreshLiveState(context: LiveContext): boolean {
  return context.ready && !context.recovery && context.fresh;
}

function unavailableState(context: LiveContext): LiveState {
  if (context.link === "stopped") return { label: t("停止中", "Stopped"), icon: "player-stop", tone: "stale" };
  if (context.link === "failed") return { label: t("接続エラー", "Connection error"), icon: "plug-connected-x", tone: "stale" };
  if (context.switchingRoute) return { label: t("切替中", "Switching"), icon: "arrows-exchange", tone: "stale" };
  if (context.recovery && context.recovery !== "stale") {
    return { label: recoveryLabels[context.recovery], icon: "refresh", tone: "stale" };
  }
  if (context.ready || context.link === "connecting") return { label: t("同期中", "Syncing"), icon: "clock", tone: "stale" };
  return { label: t("接続待ち", "Waiting to connect"), icon: "plug-connected-x", tone: "stale" };
}

export function terminalLiveState(context: LiveContext, terminal: {
  active?: boolean; busy: boolean; title?: string; error?: string;
}): LiveState {
  if (!context.ready || context.recovery) return unavailableState(context);
  if (context.waiting) return waitingState(context.waiting);
  if (terminal.active === undefined ? terminal.busy : context.fresh && terminal.active) {
    return { label: terminal.title ?? t("作業中", "Working"), icon: "terminal-2", tone: "working" };
  }
  if (!context.fresh) return unavailableState(context);
  if (terminal.error) return { label: t("エラー", "Error"), icon: "alert-triangle", tone: "issue" };
  return { label: t("端末", "Terminal"), icon: "terminal-2", tone: "idle" };
}

export function formatLiveElapsed(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1_000));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${min}m ${rem}s`;
}

export function activityLiveDisplay(
  context: LiveContext,
  activity: ChatLiveActivity | undefined,
  opts: { busy: boolean; runningTaskLabel?: string; runningTaskCount?: number; nowMs: number; error?: string },
): { state: LiveState; detail?: string; metrics?: string } {
  if (!context.ready || context.recovery) return { state: unavailableState(context) };
  if (context.waiting) return { state: waitingState(context.waiting) };
  const working = Boolean(activity?.active || opts.busy);
  if (working) {
    const phase = activity?.phase ?? "thinking";
    const state: LiveState = phase === "responding"
      ? { label: t("応答中", "Responding"), icon: "messages", tone: "working" }
      : phase === "tool"
        ? { label: t("ツール実行中", "Running tool"), icon: "code", tone: "working" }
        : { label: t("思考中", "Thinking"), icon: "brain", tone: "working" };

    const detail = opts.runningTaskLabel
      ? (opts.runningTaskCount && opts.runningTaskCount > 1
        ? t(`${opts.runningTaskLabel} ほか${opts.runningTaskCount - 1}件`, `${opts.runningTaskLabel} +${opts.runningTaskCount - 1}`)
        : opts.runningTaskLabel)
      : activity?.lastToolLabel;

    const metricParts: string[] = [];
    if (activity?.startedAt !== undefined) {
      metricParts.push(formatLiveElapsed(opts.nowMs - activity.startedAt));
    }
    if (activity && activity.toolCount > 0) {
      metricParts.push(t(`ツール ${activity.toolCount}件`, `${activity.toolCount} ${activity.toolCount === 1 ? "tool" : "tools"}`));
    }
    if (activity?.lastEventAt !== undefined) {
      const idleSec = Math.max(0, Math.floor((opts.nowMs - activity.lastEventAt) / 1_000));
      if (idleSec >= 5) {
        metricParts.push(t(`最終更新 ${formatLiveElapsed(idleSec * 1_000)}前`, `last update ${formatLiveElapsed(idleSec * 1_000)} ago`));
      } else if (activity.toolCount > 0 || phase !== "thinking") {
        metricParts.push(t("進行中", "active"));
      }
    }
    return { state, detail, metrics: metricParts.length > 0 ? metricParts.join(" · ") : undefined };
  }
  if (opts.error) return { state: { label: t("エラー", "Error"), icon: "alert-triangle", tone: "issue" } };
  return { state: { label: t("待機中", "Idle"), icon: "terminal-2", tone: "idle" } };
}

export function sdkLiveState(context: LiveContext,
  status: Pick<ApiAgentStatus, "state" | "progress" | "outcome" | "error"> | undefined): LiveState {
  if (!hasFreshLiveState(context) || !status) return unavailableState(context);
  if (status.state === "stopping") return { label: t("中断中", "Stopping"), icon: "player-stop", tone: "stopping" };
  if (status.state === "idle") {
    switch (status.outcome) {
      case "success": return { label: t("完了", "Done"), icon: "circle-check", tone: "done" };
      case "interrupted": return { label: t("中断済み", "Interrupted"), icon: "player-stop", tone: "idle" };
      default: {
        const outcome = apiAgentOutcome(status.outcome);
        if (outcome || status.error) return { label: outcome ?? t("エラー", "Error"), icon: "alert-triangle", tone: "issue" };
        return { label: t("入力待ち", "Ready"), icon: "terminal-2", tone: "idle" };
      }
    }
  }
  const { phase, label, toolName } = apiAgentProgressDisplay(status, context.waiting);
  if (phase === "approval" || phase === "question") {
    return { ...waitingState(phase), label, toolName };
  }
  return { label, icon: sdkWorkingIcons[phase ?? "starting"], tone: "working", toolName };
}
