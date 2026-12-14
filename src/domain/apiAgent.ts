import { t } from "../i18n/locale";
import type { ApiAgentConfig, ApiAgentPrepareStatus, ApiAgentStatus } from "../protocol/apiAgentWire";
import { WireRequestError } from "../protocol/wsClient";
import type { NewSessionChannel } from "./newSession";

export const initialApiAgentConfig: ApiAgentConfig = {
  model: "claude-sonnet-5-5", permissionMode: "default", budget: { turnUsd: 1, conversationUsd: 10, maxTurns: 30 },
};

export const apiAgentModels = ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5", "claude-fable-5-2"];

const prepareLabels: Record<string, readonly [string, string]> = {
  resolving: ["対応する版を確認中", "Checking compatible version"],
  downloading: ["Agent SDK を取得中", "Downloading Agent SDK"],
  verifying: ["パッケージを確認中", "Verifying package"],
  switching: ["インストールを仕上げています", "Finalizing installation"],
  waiting: ["別の準備が終わるのを待っています", "Waiting for another setup to finish"],
};

const progressLabels: Record<NonNullable<ApiAgentStatus["progress"]>["phase"], readonly [string, string]> = {
  starting: ["開始しています", "Starting"],
  thinking: ["考え中", "Thinking"],
  responding: ["返答を生成中", "Responding"],
  tool: ["ツール実行", "Running tool"],
  approval: ["承認待ち", "Awaiting approval"],
  question: ["回答待ち", "Awaiting answer"],
};

const errorLabels: Record<string, readonly [string, string]> = {
  no_api_key: ["ホストに Claude Console の API キーを設定してください。", "Set a Claude Console API key on the host."],
  unsupported_key_source: ["ホスト上のファイル、環境変数、自動検出からキーの取得元を選んでください。", "Choose a key source from host file, environment variable, or auto-detect."],
  unexpected_auth: ["API キーで認証できなかったため停止しました。", "Stopped because authentication with the API key failed."],
  budget_exhausted: ["会話の予算上限に達しました。続けるには会話設定で上限を変更してください。", "Conversation budget limit reached. Update the limit in session settings to continue."],
  conversation_in_use: ["この会話は別の場所で開いています。", "This conversation is open in another location."],
  sdk_unavailable: ["ホストに Agent SDK を準備してください。", "Prepare the Agent SDK on the host."],
  sdk_version_mismatch: ["ホストの Claude Code と Agent SDK の版が合いません。", "Claude Code and Agent SDK versions on the host do not match."],
  worker_failed: ["API 作業の実行中にエラーが発生しました。", "An error occurred while running the API agent."],
  auto_mode_unchecked: ["自動モードで安全を確認できない操作がありました。", "An action could not be verified as safe in auto mode."],
  not_open: ["API 作業の会話を開き直してください。", "Please reopen the API agent conversation."],
  invalid_config: ["API 作業の設定を確認してください。", "Please check your API agent configuration."],
};

const outcomeLabels: Record<string, readonly [string, string]> = {
  success: ["完了", "Completed"],
  turn_budget_reached: ["ターンの予算上限に到達", "Turn budget limit reached"],
  max_turns_reached: ["ターン内の往復上限に到達", "Max turn round-trips reached"],
  interrupted: ["中断しました", "Interrupted"],
  failed: ["処理に失敗しました", "Failed"],
  result_unknown: ["処理結果を確認できませんでした", "Could not verify result"],
};

export function apiAgentError(code: string | undefined): string | undefined {
  if (!code || !Object.hasOwn(errorLabels, code)) return undefined;
  const pair = errorLabels[code]!;
  return t(pair[0], pair[1]);
}

export function apiAgentOutcome(outcome: string | undefined): string | undefined {
  if (!outcome || !Object.hasOwn(outcomeLabels, outcome)) return undefined;
  const pair = outcomeLabels[outcome]!;
  return t(pair[0], pair[1]);
}

export function apiAgentProgressDisplay(status: Pick<ApiAgentStatus, "state" | "progress">,
  waiting?: "approval" | "question") {
  const phase = status.state === "running" ? waiting ?? status.progress?.phase : undefined;
  const toolName = status.progress?.toolName;
  const phasePair = phase ? progressLabels[phase] : undefined;
  const label = status.state === "stopping" ? t("中断中", "Stopping")
    : status.state === "idle" ? t("入力待ち", "Waiting for input")
      : phasePair ? t(phasePair[0], phasePair[1]) : t("API 作業中", "Running API agent");
  return { phase, label, toolName: phase === "question" && toolName === "AskUserQuestion" ? undefined : toolName };
}

export function formatApiAgentUsd(amount: number): string {
  if (amount > 0 && amount < 0.0001) return t("$0.0001 未満", "< $0.0001");
  return `$${amount.toFixed(4).replace(/(\.\d{2})0+$/, "$1").replace(/(\.\d{3})0$/, "$1")}`;
}

export function configFromApiAgentStatus(status: ApiAgentStatus): ApiAgentConfig | undefined {
  if (!status.permissionMode) return undefined;
  return { model: status.model, permissionMode: status.permissionMode, budget: status.budget, effort: status.effort };
}

export function matchesApiAgentStatus(config: ApiAgentConfig, status: ApiAgentStatus): boolean {
  return config.model === status.model && config.effort === status.effort
    && (status.permissionMode === undefined || status.permissionMode === config.permissionMode)
    && config.budget.turnUsd === status.budget.turnUsd && config.budget.conversationUsd === status.budget.conversationUsd
    && config.budget.maxTurns === status.budget.maxTurns;
}

function prepareFailure(): string {
  return t(
    "API 作業の準備を確認できませんでした。ホストの対応状況と接続を確認してください。",
    "Could not verify API agent readiness. Check host compatibility and connection.",
  );
}

export async function ensureApiAgentReady({ socket, version }: NewSessionChannel,
  report: (text: string) => void = () => {}, current: () => boolean = () => true): Promise<void> {
  const deadline = Date.now() + 15 * 60_000;
  async function query(start: boolean): Promise<ApiAgentPrepareStatus> {
    if (!current()) throw new Error(t("ホストとの接続が変わりました。もう一度お試しください。", "Host connection changed. Please try again."));
    try {
      const result = await socket.request({ type: "api_agent_prepare_request", v: version, id: socket.makeId(), start },
        30_000, { accept: message => message.type === "api_agent_prepare_response" });
      if (result.type === "api_agent_prepare_response" && current()) return result;
    } catch (error) {
      if (error instanceof WireRequestError && error.code === "unsupported_message") {
        throw new Error(t("このホストは API 作業に対応していません。", "This host does not support API agent sessions."));
      }
    }
    throw new Error(prepareFailure());
  }

  report(t("API 作業の準備を確認中…", "Checking API agent readiness…"));
  let result = await query(true);
  while (result.state === "installing") {
    if (Date.now() >= deadline) throw new Error(t("Agent SDK の準備が時間内に終わりませんでした。", "Agent SDK setup timed out."));
    const phase = result.phase;
    const phasePair = phase && Object.hasOwn(prepareLabels, phase) ? prepareLabels[phase]! : undefined;
    report(`${phasePair ? t(phasePair[0], phasePair[1]) : t("Agent SDK を準備中", "Preparing Agent SDK")}…`);
    await new Promise(resolve => setTimeout(resolve, 2_000));
    result = await query(false);
  }
  if (result.state !== "ready") throw new Error(result.message || apiAgentError(result.error) || prepareFailure());
}
