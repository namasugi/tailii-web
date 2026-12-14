import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { Show } from "@solidjs/web";
import { formatApiAgentUsd, initialApiAgentConfig } from "../domain/apiAgent";
import {
  estimateApiAgentHandoff, handoffError, handoffWork, returnToPlanWork, sufficientHandoffBudget, withHandoffEstimate,
  type ApiAgentRouteSwitchResult, type ApiAgentRouteSwitchWork,
} from "../domain/apiAgentHandoff";
import type { NewSessionChannel } from "../domain/newSession";
import type { SessionListItem } from "../domain/sessionFilters";
import { intlLocale, t } from "../i18n/locale";
import { validApiAgentConfig, type ApiAgentConfig } from "../protocol/apiAgentWire";
import type { ApiAgentHandoffEstimate } from "../protocol/apiAgentHandoff";
import { ApiAgentConfigFields } from "./ApiAgentConfigFields";
import { ApiIcon } from "./ApiIcon";
import { SessionAgentMark } from "./SessionListSection";
import { Sheet } from "./Sheet";
import "./apiAgentHandoff.css";

export interface ApiAgentHandoffProps {
  item: SessionListItem;
  channel: () => NewSessionChannel | undefined;
  blocked?: boolean;
  switchRoute: (item: SessionListItem, work: ApiAgentRouteSwitchWork) => Promise<ApiAgentRouteSwitchResult>;
  onClose: () => void;
}

export function ApiAgentHandoff(props: ApiAgentHandoffProps) {
  const target = props.item;
  const returning = target.api;
  const title = () => returning ? t("定額プランに戻す", "Return to Plan") : t("API 作業へ引き継ぐ", "Hand Off to API");
  const [config, setConfig] = createSignal<ApiAgentConfig>(initialApiAgentConfig);
  const model = createMemo(() => config().model);
  const socket = createMemo(() => props.channel()?.socket);
  const [estimate, setEstimate] = createSignal<ApiAgentHandoffEstimate>();
  const [loading, setLoading] = createSignal(false);
  const [generation, setGeneration] = createSignal(0);
  const [confirmed, setConfirmed] = createSignal(false);
  const [submitting, setSubmitting] = createSignal(false);
  const [unknown, setUnknown] = createSignal(false);
  const [progress, setProgress] = createSignal("");
  const [estimateError, setEstimateError] = createSignal("");
  const [operationError, setOperationError] = createSignal("");

  createEffect(() => [socket(), model(), generation()] as const, () => {
    const channel = props.channel();
    const selectedModel = model();
    setEstimate(undefined);
    setEstimateError("");
    setConfirmed(false);
    setLoading(!!channel && !!selectedModel);
    if (!channel || !selectedModel) return;
    let current = true;
    const timer = setTimeout(() => {
      void estimateApiAgentHandoff(channel, target, selectedModel).then(result => {
        if (!current) return;
        if (!returning) setConfig(value => withHandoffEstimate(value, result));
        setEstimate(result);
      }).catch(error => {
        if (current) setEstimateError(error instanceof Error ? error.message : t("会話の状態を確認できませんでした。", "Could not check conversation state."));
      }).finally(() => { if (current) setLoading(false); });
    }, 250);
    onCleanup(() => { current = false; clearTimeout(timer); });
  });

  const estimateBlocked = () => !returning && estimate()?.blocked;
  const insufficientBudget = () => {
    const shown = estimate();
    return !!shown && !sufficientHandoffBudget(config(), shown);
  };
  const canSubmit = () => {
    const shown = estimate();
    return !!socket() && !!shown && !estimateBlocked() && !props.blocked && !submitting() && !unknown() && confirmed()
      && (returning || validApiAgentConfig(config()) && sufficientHandoffBudget(config(), shown));
  };
  function close(): void { if (!submitting()) props.onClose(); }

  async function submit(): Promise<void> {
    const shown = estimate();
    if (!shown || !canSubmit()) return;
    setSubmitting(true);
    setOperationError("");
    setProgress(returning ? t("API 作業を終了しています…", "Ending API work…") : t("会話の状態を確認しています…", "Checking conversation state…"));
    try {
      const work = returning ? returnToPlanWork(target) : handoffWork(target, config(), shown, setProgress);
      const result = await props.switchRoute(target, work);
      if (result.state === "changed") props.onClose();
      else {
        setOperationError(result.message);
        if (result.state === "unknown") setUnknown(true);
        else if (!returning) setGeneration(value => value + 1);
      }
    } catch {
      setUnknown(true);
      setOperationError(t(
        "切り替え結果を確認できませんでした。同期後に会話の実行経路を確認してください。",
        "Could not confirm switch result. Check the chat route after sync.",
      ));
    } finally {
      setProgress("");
      setSubmitting(false);
    }
  }

  return <Sheet title={title()} class="session-settings-sheet" onClose={close}>
    <form class="api-agent-settings-form api-agent-handoff" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <p class="api-agent-handoff-target">{target.title}</p>
      <div class="api-agent-handoff-route" role="group" aria-label={t("実行方法の切り替え", "Switch execution route")}>
        <div class="api-agent-handoff-route-card" data-route={returning ? "api" : "plan"}>
          <Show when={returning} fallback={<span aria-hidden="true"><SessionAgentMark agent="claude" /></span>}>
            <ApiIcon name="terminal-2" size={20} />
          </Show>
          <strong><span class="visually-hidden">{t("現在 ", "Current: ")}</span>{returning ? t("API 作業", "API Work") : t("定額プラン", "Plan")}</strong>
        </div>
        <ApiIcon name="arrow-right" size={21} class="api-agent-handoff-arrow" />
        <div class="api-agent-handoff-route-card" data-route={returning ? "plan" : "api"} data-destination="">
          <Show when={!returning} fallback={<span aria-hidden="true"><SessionAgentMark agent="claude" /></span>}>
            <ApiIcon name="terminal-2" size={20} />
          </Show>
          <strong><span class="visually-hidden">{t("切り替え先 ", "Target: ")}</span>{returning ? t("定額プラン", "Plan") : t("API 作業", "API Work")}</strong>
        </div>
      </div>
      <Show when={loading()}><p class="muted api-agent-feedback" role="status">
        <ApiIcon name="loader-2" size={16} class="api-agent-progress-icon" />
        {returning ? t("会話の経路を確認中…", "Checking chat route…") : t("初回の概算を確認中…", "Estimating initial cost…")}
      </p></Show>
      <Show when={!socket()}><p class="muted api-agent-feedback" role="status">
        <ApiIcon name="plug-connected-x" size={16} />{t("ホストとの接続を待っています。", "Waiting for host connection.")}
      </p></Show>
      <Show when={!returning}>
        <Show when={estimate()}>{shown => <dl class="api-agent-handoff-estimate">
          <div><dt><ApiIcon name="coins" size={15} />{t("初回の概算", "Initial estimate")}</dt>
            <dd>{shown().estimatedUsd === undefined ? t("不明", "Unknown") : formatApiAgentUsd(shown().estimatedUsd!)}</dd></div>
          <div><dt><ApiIcon name="history" size={15} />{t("引き継ぐ履歴", "Context to carry")}</dt>
            <dd>{shown().contextTokens === undefined ? t("不明", "Unknown") : <>{shown().contextTokens!.toLocaleString(intlLocale())} <small>{t("トークン", "tokens")}</small></>}</dd></div>
        </dl>}</Show>
        <ApiAgentConfigFields value={config()} onChange={setConfig} disabled={submitting() || unknown()}
          permissionLocked insufficientBudget={insufficientBudget()} />
      </Show>
      <Show when={estimateBlocked()}>{error => <p class="error-message" role="alert">{handoffError(error())}</p>}</Show>
      <Show when={props.blocked && !submitting()}><p class="muted">{t("会話の処理・送信・承認・回答が終わってから切り替えてください。", "Finish active runs, sends, approvals, or replies before switching.")}</p></Show>
      <Show when={estimateError()}>{error => <p class="error-message" role="alert">{error()}</p>}</Show>
      <Show when={operationError()}>{error => <p class="error-message" role="alert">{error()}</p>}</Show>
      <Show when={progress()}>{text => <p class="muted api-agent-feedback" role="status">{text()}</p>}</Show>
      <label class="api-agent-handoff-confirm">
        <input type="checkbox" checked={confirmed()} disabled={!estimate() || submitting() || unknown()}
          onChange={event => setConfirmed(event.currentTarget.checked)} />
        <span>
          <strong>{returning ? t("API 作業を終了する", "End API work") : t("履歴の送信と API 利用料に同意する", "Agree to send history & pay API fees")}</strong>
          <small>{returning ? t("履歴と利用額の記録は保持", "History and spend records are kept")
            : target.live
              ? t("次回の送信で Claude API に履歴を送信 · 切り替え時に端末を終了", "History sent to Claude API on next send · Closes terminal on switch")
              : t("次回の送信で Claude API に履歴を送信", "History sent to Claude API on next send")}</small>
        </span>
      </label>
      <button class="action-button api-agent-action" type="submit" disabled={!canSubmit()}>
        {submitting() ? t("切り替え中…", "Switching…") : title()}
        <ApiIcon name={submitting() ? "loader-2" : "arrow-right"} size={20} class={submitting() ? "api-agent-progress-icon" : undefined} />
      </button>
    </form>
  </Sheet>;
}
