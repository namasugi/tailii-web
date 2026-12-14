import { apiAgentOutcome, apiAgentProgressDisplay } from "../domain/apiAgent";
import type { SessionRecovery } from "../domain/sessionFilters";
import { t } from "../i18n/locale";
import type { ApiAgentStatus } from "../protocol/apiAgentWire";
import type { AppStore } from "../stores/appStore";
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
