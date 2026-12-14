import { t } from "../i18n/locale";
import { apiAgentBudgetLimits, validApiAgentConfig, type ApiAgentConfig } from "../protocol/apiAgentWire";
import { isHandoffConversationId, type ApiAgentHandoffEstimate } from "../protocol/apiAgentHandoff";
import { WireRequestError } from "../protocol/wsClient";
import { apiAgentError, ensureApiAgentReady } from "./apiAgent";
import { newSessionName, type NewSessionChannel } from "./newSession";
import type { SessionListItem } from "./sessionFilters";

export type ApiAgentRouteSwitchResult =
  | { state: "changed"; route: "api"; session: string }
  | { state: "changed"; route: "terminal" }
  | { state: "rejected" | "unknown"; message: string };

export type ApiAgentRouteSwitchWork = (channel: NewSessionChannel, current: () => boolean) => Promise<ApiAgentRouteSwitchResult>;

const routeErrors: Record<string, readonly [string, string]> = {
  terminal_busy: ["会話の処理・回答・承認・送信が終わってから切り替えてください。", "Wait until the current processing, answers, approvals, or messages finish before switching."],
  turn_running: ["API 作業や送信待ちが終わってから切り替えてください。", "Wait until the API agent run and queued messages finish before switching."],
  held_externally: ["この会話を開いている別のターミナルやアプリを終了してください。", "Close any other terminal or app that currently has this conversation open."],
  provider_consent_required: ["この bot の記憶を API に渡す確認が必要です。bot の設定を確認してください。", "Confirmation is required to share this bot's memory with the API. Check the bot settings."],
};
function unavailableMessage(): string {
  return t(
    "このホストでは会話の実行経路を切り替えられません。ホストの更新と接続を確認してください。",
    "This host does not support switching the conversation execution route. Check host version and connection.",
  );
}
function unknownResultMessage(): string {
  return t(
    "切り替え結果を確認できませんでした。同期後に会話の実行経路を確認してください。",
    "Could not verify the route switch result. Check the conversation route after syncing.",
  );
}

export function handoffError(code?: string, message?: string): string {
  const pair = code && Object.hasOwn(routeErrors, code) ? routeErrors[code] : undefined;
  return (pair ? t(pair[0], pair[1]) : undefined)
    ?? apiAgentError(code) ?? message ?? t("会話の実行経路を切り替えられませんでした。", "Could not switch the conversation execution route.");
}

export function validHandoffTarget(item: SessionListItem): boolean {
  return item.agent === "claude" && isHandoffConversationId(item.sessionId) && item.cwd.startsWith("/");
}

export async function estimateApiAgentHandoff({ socket, version }: NewSessionChannel, item: SessionListItem, model: string): Promise<ApiAgentHandoffEstimate> {
  if (!validHandoffTarget(item)) throw new Error(t("切り替える Claude の会話を確認できませんでした。", "Could not verify the Claude conversation to switch."));
  const reply = await socket.request({ type: "api_agent_handoff_estimate_request", v: version, id: socket.makeId(),
    conversationId: item.sessionId, cwd: item.cwd, model, verifyRouteGuard: true }, 10_000,
  { accept: message => message.type === "api_agent_handoff_estimate_response" }).catch(() => { throw new Error(unavailableMessage()); });
  if (reply.type !== "api_agent_handoff_estimate_response" || reply.supportsRouteGuard !== true) throw new Error(unavailableMessage());
  if (!reply.ok) throw new Error(handoffError(reply.error));
  return reply;
}

export function withHandoffEstimate(config: ApiAgentConfig, estimate: ApiAgentHandoffEstimate): ApiAgentConfig {
  let budget = config.budget;
  const amount = estimate.estimatedUsd;
  if (amount !== undefined && budget.turnUsd > 0 && budget.turnUsd < amount * 1.5) {
    const turnUsd = Math.min(apiAgentBudgetLimits.turnUsd, Math.ceil(amount * 3) / 2);
    budget = { ...budget, turnUsd, conversationUsd: budget.conversationUsd === 0 ? 0 : Math.max(budget.conversationUsd, turnUsd) };
  }
  return { ...config, permissionMode: estimate.suggestedPermissionMode ?? "default", budget };
}

export function sufficientHandoffBudget(config: ApiAgentConfig, estimate: ApiAgentHandoffEstimate): boolean {
  const amount = estimate.estimatedUsd ?? 0;
  return (config.budget.turnUsd === 0 || config.budget.turnUsd >= amount)
    && (config.budget.conversationUsd === 0 || config.budget.conversationUsd >= amount);
}

function rejected(message: string): ApiAgentRouteSwitchResult { return { state: "rejected", message }; }
function uncertain(): ApiAgentRouteSwitchResult { return { state: "unknown", message: unknownResultMessage() }; }

export function handoffWork(item: SessionListItem, config: ApiAgentConfig, shown: ApiAgentHandoffEstimate,
  reportPreparation: (text: string) => void): ApiAgentRouteSwitchWork {
  return async (channel, current) => {
    if (!current() || !validHandoffTarget(item) || item.api || shown.blocked || shown.supportsRouteGuard !== true
      || !validApiAgentConfig(config) || config.permissionMode !== (shown.suggestedPermissionMode ?? "default")
      || !sufficientHandoffBudget(config, shown)) {
      return rejected(t("会話と引き継ぎの設定を確認してください。", "Please check the conversation and handoff settings."));
    }

    try { await ensureApiAgentReady(channel, reportPreparation, current); }
    catch (error) { return rejected(error instanceof Error ? error.message : unavailableMessage()); }
    if (!current()) return rejected(unavailableMessage());

    let latest: ApiAgentHandoffEstimate;
    try { latest = await estimateApiAgentHandoff(channel, item, config.model); }
    catch (error) { return rejected(error instanceof Error ? error.message : unavailableMessage()); }
    if (!current()) return rejected(unavailableMessage());
    if (latest.blocked) return rejected(handoffError(latest.blocked));
    if (latest.suggestedPermissionMode !== shown.suggestedPermissionMode || latest.contextTokens !== shown.contextTokens
        || latest.estimatedUsd !== shown.estimatedUsd) {
      return rejected(t("履歴または権限が変わりました。最新の概算を確認してください。", "History or permissions changed. Review the updated estimate."));
    }

    const { socket, version } = channel;
    reportPreparation(t("会話を API 作業へ引き継いでいます…", "Handing off conversation to API agent…"));
    try {
      const reply = await socket.request({ type: "api_agent_handoff", v: version, id: socket.makeId(),
        conversationId: item.sessionId, cwd: item.cwd, name: item.sessionName ?? newSessionName(), config,
        webRouteGuard: true }, 60_000, { accept: message => message.type === "api_agent_handoff_result" });
      if (!current() || reply.type !== "api_agent_handoff_result") return uncertain();
      if (reply.ok && reply.session) return { state: "changed", route: "api", session: reply.session };
      if (reply.error === "terminal_stop_failed" || reply.error === "worker_failed") return uncertain();
      return rejected(handoffError(reply.error, reply.message));
    } catch (error) {
      return error instanceof WireRequestError && error.code === "unsupported_message" ? rejected(unavailableMessage()) : uncertain();
    }
  };
}

export function returnToPlanWork(item: SessionListItem): ApiAgentRouteSwitchWork {
  return async ({ socket, version }, current) => {
    if (!current() || !validHandoffTarget(item) || !item.api) return rejected(unavailableMessage());
    try {
      const reply = await socket.request({ type: "api_agent_return", v: version, id: socket.makeId(),
        session: item.sessionName, expectedConversationId: item.sessionId }, 30_000,
      { accept: message => message.type === "api_agent_return_result" });
      if (!current() || reply.type !== "api_agent_return_result") return uncertain();
      if (reply.ok) return { state: "changed", route: "terminal" };
      if (reply.error === "terminal_stop_failed" || reply.error === "worker_failed" || reply.error === "not_open") return uncertain();
      return rejected(handoffError(reply.error));
    } catch (error) {
      return error instanceof WireRequestError && error.code === "unsupported_message" ? rejected(unavailableMessage()) : uncertain();
    }
  };
}
