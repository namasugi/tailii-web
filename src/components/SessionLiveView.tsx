import { Show } from "@solidjs/web";
import { createEffect, createMemo, createSignal } from "solid-js";
import { apiAgentOutcome, formatApiAgentUsd } from "../domain/apiAgent";
import { paneProgress } from "../domain/panePreview";
import type { SessionListItem } from "../domain/sessionFilters";
import { locale, t } from "../i18n/locale";
import type { AppStore } from "../stores/appStore";
import { ApiIcon } from "./ApiIcon";
import {
  activityLiveDisplay,
  hasFreshLiveState,
  sdkLiveState,
  terminalLiveState,
  type LiveContext,
  type LiveState,
  type LiveWaiting,
} from "./sessionLiveState";
import "./sessionLiveView.css";

function LiveIndicator(props: { state: LiveState; detail?: string; metrics?: string; cached?: string }) {
  return <>
    <span class="chat-live-mark" aria-hidden="true"><ApiIcon name={props.state.icon} size={19} /></span>
    <span class="chat-live-copy">
      <span class="chat-live-line">
        <strong>{props.state.label}</strong>
        <Show when={props.cached}><span class="chat-live-cached">{props.cached}</span></Show>
        <Show when={props.metrics}>
          <span class="chat-live-metrics mono" title={props.metrics}>{props.metrics}</span>
        </Show>
      </span>
      <Show when={props.detail}>
        <span class="chat-live-detail" title={props.detail}>{props.detail}</span>
      </Show>
    </span>
  </>;
}

export function createSessionLiveDisplay(chat: AppStore["chat"], view: () => {
  item: SessionListItem; ready: boolean; demo: boolean; pendingKind?: LiveWaiting;
}) {
  const [tickNow, setTickNow] = createSignal(Date.now());
  const snapshot = createMemo(() => {
    const frame = chat.preview();
    if (frame) return frame;
    const { demo, item } = view();
    if (demo && item.snippet) return { type: "pane_preview", v: 2, session: item.sessionName ?? item.sessionId,
      seq: 0, text: item.snippet, active: item.busy, mode: item.agent === "codex" ? "codex_terminal" : undefined } as const;
  });
  const progress = createMemo(() => { const frame = snapshot(); return frame ? paneProgress(frame) : undefined; });
  const usesActivityFallback = () => !view().item.api && !snapshot();
  const context = createMemo((): LiveContext => {
    const { item, ready, demo, pendingKind } = view();
    return {
      ready,
      fresh: item.api ? chat.apiStatusFresh() : demo || chat.previewFresh() || chat.liveActivity().active || item.busy,
      link: chat.link(),
      switchingRoute: chat.switchingRoute(),
      recovery: item.recovery,
      waiting: chat.approvals().length > 0 ? "approval" : chat.question() ? "question" : pendingKind ?? item.pendingKind,
    };
  });
  const runningWorkflow = createMemo(() => {
    const running = chat.workflow.allNodes().filter(node => node.status === "running");
    if (running.length === 0) return undefined;
    const latest = running[running.length - 1]!;
    return { label: latest.label || latest.agentType, count: running.length };
  });
  const activityDisplay = createMemo(() => {
    const { item } = view();
    const task = runningWorkflow();
    return activityLiveDisplay(context(), chat.liveActivity(), {
      busy: item.busy,
      runningTaskLabel: task?.label,
      runningTaskCount: task?.count,
      nowMs: tickNow(),
      error: item.error,
    });
  });
  const fresh = () => hasFreshLiveState(context());
  const state = createMemo(() => {
    const { item } = view();
    if (item.api) return sdkLiveState(context(), chat.apiStatus());
    if (usesActivityFallback()) return activityDisplay().state;
    return terminalLiveState(context(), { active: snapshot()?.active, busy: item.busy, title: progress()?.title, error: item.error });
  }, {
    equals: (prev, next) => prev.label === next.label && prev.icon === next.icon
      && prev.tone === next.tone && prev.waitingKind === next.waitingKind,
  });
  const detail = () => usesActivityFallback() ? activityDisplay().detail : (fresh() ? progress()?.details[0] : undefined);
  const metrics = () => usesActivityFallback() ? activityDisplay().metrics : (fresh() ? progress()?.metrics.join(" · ") : undefined);

  createEffect(
    () => usesActivityFallback() && state().tone === "working",
    (ticking) => {
      if (!ticking) return;
      setTickNow(Date.now());
      const interval = setInterval(() => setTickNow(Date.now()), 1_000);
      return () => clearInterval(interval);
    },
  );

  return { fresh, progress, state, detail, metrics };
}

export function SessionLiveView(props: {
  chat: AppStore["chat"]; api: boolean; demo: boolean; terminalText: string; display: ReturnType<typeof createSessionLiveDisplay>;
}) {
  const chat = props.chat;
  const { fresh, state, detail, metrics } = props.display;
  return <Show when={props.api} fallback={
    <section class="chat-live chat-live--terminal" data-tone={state().tone} aria-label={t("端末のライブ表示", "Live terminal status")}>
      <span class="visually-hidden" role="status">{state().label}</span>
      <Show when={props.terminalText.trim()} fallback={
        <div class="chat-live-strip">
          <LiveIndicator state={state()} metrics={metrics()} detail={detail()} />
        </div>
      }>
        <details class="chat-live-terminal">
          <summary class="chat-live-strip" title={t("端末の詳細", "Terminal details")}>
            <LiveIndicator state={state()} metrics={metrics()} detail={detail()}
              cached={!fresh() ? t("前回の端末", "Last terminal") : undefined} />
            <span class="visually-hidden">{t("端末の詳細", "Terminal details")}</span>
            <ApiIcon name="chevron-down" size={16} class="chat-live-expander" />
          </summary>
          <pre>{props.terminalText}</pre>
        </details>
      </Show>
    </section>
  }>
    <Show when={chat.apiStatus()}>
      {status => {
        const canSendNow = () => status().sendNowAvailable === true && status().queued > 0
          && !chat.question() && chat.approvals().length === 0;
        const interruptLabel = () => chat.apiAction() === "interrupt" ? t("中断を要求中", "Requesting interrupt") : t("作業を中断", "Interrupt task");
        const sendNowLabel = () => chat.apiAction() === "sendNow" ? t("送信を確認中", "Checking send") : t("待機中の発言を今すぐ送信", "Send queued message now");
        return <section class="chat-live chat-live--sdk" data-tone={state().tone} aria-label={t("API 作業のライブ表示", "Live API run status")}>
          <div class="chat-live-strip">
            <LiveIndicator state={state()} detail={state().toolName}
              cached={!fresh() ? t("前回の記録", "Last record") : undefined} />
            <Show when={fresh() && status().state === "running"}>
              <div class="chat-live-actions">
                <Show when={canSendNow()}>
                  <button type="button" class="action-button" aria-label={sendNowLabel()} title={sendNowLabel()}
                    disabled={!!chat.apiAction()} data-pending={chat.apiAction() === "sendNow" ? "" : undefined}
                    onClick={() => void chat.runApiAction("sendNow")}>
                    <ApiIcon name={chat.apiAction() === "sendNow" ? "loader-2" : "player-skip-forward"} size={17} />
                    <span>{t("今すぐ送信", "Send Now")}</span>
                  </button>
                </Show>
                <button type="button" class="action-button chat-live-stop" aria-label={interruptLabel()} title={interruptLabel()}
                  disabled={!!chat.apiAction()} data-pending={chat.apiAction() === "interrupt" ? "" : undefined}
                  onClick={() => void chat.runApiAction("interrupt")}>
                  <ApiIcon name={chat.apiAction() === "interrupt" ? "loader-2" : "player-stop"} size={17} />
                  <span>{t("中断", "Stop")}</span>
                </button>
              </div>
            </Show>
          </div>
          <div class="chat-live-readouts">
            <span class="chat-live-cost" title={props.demo ? t("デモの利用額", "Demo usage cost") : t("会話の概算利用額", "Estimated session cost")}>
              <ApiIcon name="coins" size={15} />
              <span>{props.demo ? t("デモ", "Demo") : t("概算", "Est.")}</span>
              <b class="mono">{formatApiAgentUsd(status().usage.totalUsd)}</b>
              <Show when={status().budget.conversationUsd > 0}>
                <span class="mono"><span aria-hidden="true"> / </span><span class="visually-hidden">{t("上限 ", "Limit ")}</span>${status().budget.conversationUsd}</span>
              </Show>
            </span>
            <Show when={status().usage.unconfirmedTurns > 0}>
              <span class="chat-live-unconfirmed"><ApiIcon name="alert-triangle" size={14} />
                {t("利用額未確認", "Unconfirmed cost")} <b class="mono">{status().usage.unconfirmedTurns}</b>
              </span>
            </Show>
            <Show when={status().queued > 0}>
              <span><ApiIcon name="inbox" size={15} /> {t("送信待ち", "Queued")} <b class="mono">{status().queued}</b></span>
            </Show>
            <Show when={!fresh() && status().state === "idle" && apiAgentOutcome(status().outcome)}>
              <span>{apiAgentOutcome(status().outcome)}</span>
            </Show>
          </div>
          <span class="visually-hidden" role="status">{state().label}{chat.apiAction() ? `${locale() === "en" ? ", " : "、"}${chat.apiAction() === "interrupt" ? interruptLabel() : sendNowLabel()}` : ""}</span>
        </section>;
      }}
    </Show>
  </Show>;
}
