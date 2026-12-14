import { createEffect, createSignal } from "solid-js";
import { For, Show, type JSX } from "@solidjs/web";
import { t } from "../i18n/locale";
import type { ControlMessage } from "../protocol/messages";

export type ConnectionStatus = "connecting" | "reconnecting" | "connected" | "disconnected";
export const connectionLabels: Record<ConnectionStatus, string> = {
  get connecting() { return t("接続中", "Connecting"); },
  get reconnecting() { return t("再接続中", "Reconnecting"); },
  get connected() { return t("接続済み", "Connected"); },
  get disconnected() { return t("未接続", "Disconnected"); },
};

const posterLabels: Record<ConnectionStatus, string> = {
  get connecting() { return t("結線中", "Linking"); },
  get reconnecting() { return t("再結線", "Relinking"); },
  get connected() { return t("実線接続", "Connected"); },
  get disconnected() { return t("断線", "Offline"); },
};

const pulsePaths: Record<ConnectionStatus | "demo", string> = {
  connected: "M0 42H28V24H56V42H86L96 35 104 48 114 9 123 56 132 42H164V24H192V42H320",
  demo: "M0 42H35L53 20 71 42 53 57 35 42H108L126 20 144 42 126 57 108 42H181L199 20 217 42 199 57 181 42H320",
  connecting: "M0 42H34V34H55V42H83V30H105V42H137V21H161V42H198V13H224V42H320",
  reconnecting: "M0 42H34V34H55V42H83V30H105V42H137V21H161V42H198V13H224V42H320",
  disconnected: "M0 42H320",
};

export interface ConnectionSheetProps {
  status: ConnectionStatus;
  demo: boolean;
  wsUrl: string;
  defaultWsUrl: string;
  connectionError?: string;
  hello?: Extract<ControlMessage, { type: "channel_hello" }>;
  onConnect: (url: string) => boolean;
  onDisconnect: () => void;
  onResetUrl: () => void;
  onDemo: (value: boolean) => void;
  onOpenAuth?: () => void;
  onClose?: () => void;
}

export function ConnectionSheet(props: ConnectionSheetProps) {
  const [url, setUrl] = createSignal("");
  const heroStatus = () => props.demo ? "demo" : props.status;
  createEffect(() => props.wsUrl, (value) => { setUrl(value); });

  const capabilityRows = () => [
    [t("Claude Code の更新", "Claude Code updates"), props.hello?.claudeUpdate],
    [t("Codex の更新", "Codex updates"), props.hello?.codexUpdate],
    [t("確定した承認とサンドボックス", "Confirmed approvals & sandbox"), props.hello?.codexConfirmedPermissions],
    [t("タスク管理", "Task queue"), props.hello?.taskQueue],
    [t("確認カード", "Review cards"), props.hello?.reviewCards],
  ] as const;

  return (
    <section class="connection-plane" aria-label={t("接続設定", "Connection settings")}>
      <header class="connection-hero" data-status={heroStatus()}>
        <div class="connection-outline" aria-hidden="true">{t("線", "LINK")}</div>
        <svg class="connection-pulse" viewBox="0 0 320 64" preserveAspectRatio="none" aria-hidden="true">
          <path d={pulsePaths[heroStatus()]} fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke" />
        </svg>
        <p class="mono">TAILII // LINK</p>
        <h2 role="status">{props.demo ? t("デモ標本", "Demo Mode") : posterLabels[props.status]}</h2>
      </header>
      <form class="connection-form" onSubmit={(event) => {
        event.preventDefault();
        props.onConnect(url());
      }}>
        <label for="ws-url">WebSocket URL</label>
        <div class="terminal-prompt" data-prompt="&gt;"><input id="ws-url" class="mono" type="text" inputmode="url" autocapitalize="off" spellcheck={false}
          autocomplete="off" value={url()} placeholder={props.defaultWsUrl}
          onInput={(event) => setUrl(event.currentTarget.value)} /></div>
        <Show when={props.connectionError}>{(error) => <p class="error-message" role="alert">{error()}</p>}</Show>
        <div class="button-group">
          <button class="action-button action-primary" type="submit">{props.status === "disconnected" || props.demo ? t("接続", "Connect") : t("再接続", "Reconnect")}</button>
          <button class="action-button" type="button" disabled={props.status === "disconnected" || props.demo}
            onClick={() => props.onDisconnect()}>{t("切断", "Disconnect")}</button>
          <button class="action-button" type="button" onClick={() => {
            setUrl(props.defaultWsUrl);
            props.onResetUrl();
          }} aria-label={t("既定値に戻す", "Reset to default")}>{t("既定", "Default")}</button>
        </div>
      </form>
      <div class="connection-lever" role="group" aria-label={t("接続モード", "Connection mode")}>
        <button type="button" aria-pressed={!props.demo ? "true" : "false"} onClick={() => props.onDemo(false)}>{t("実ホスト接続", "Live Host")}</button>
        <button type="button" aria-pressed={props.demo ? "true" : "false"} onClick={() => props.onDemo(true)}>{t("デモ標本", "Demo Mode")}</button>
      </div>
      <Show when={props.onOpenAuth}>
        {(openAuth) => (
          <div class="button-group" style={{ "margin-top": "10px" }}>
            <button type="button" class="action-button" onClick={() => openAuth()()}>
              {t("アカウント・MCP 認証を開く", "Open Account & MCP Auth")}
            </button>
          </div>
        )}
      </Show>
      <Show when={props.hello}>
        {(hello) => (
          <section class="connection-specs">
            <h3>{t("ホスト情報", "Host Info")}</h3>
            <dl class="detail-grid">
              <InfoRow label={t("ホスト名", "Host Name")}>{hello().hostName ?? t("不明", "Unknown")}</InfoRow>
              <InfoRow label={t("ホストの版", "Host Version")}>{hello().serverVersion ?? t("不明", "Unknown")}</InfoRow>
              <InfoRow label={t("プロトコル", "Protocol")}>{Math.min(2, hello().maxVersion)} / {hello().maxVersion}</InfoRow>
              <Show when={hello().agyAvailable !== undefined}>
                <InfoRow label="Antigravity">{hello().agyAvailable ? hello().agyVersion ?? t("利用可", "Available") : t("利用不可", "Unavailable")}</InfoRow>
              </Show>
            </dl>
            <ul class="capability-tags mono">
              <For each={capabilityRows().filter(([, enabled]) => enabled)}>
                {([label]) => <li>{label} / {t("対応", "Supported")}</li>}
              </For>
            </ul>
          </section>
        )}
      </Show>
    </section>
  );
}

function InfoRow(props: { label: string; children: JSX.Element }) {
  return <div><dt>{props.label}</dt><dd>{props.children}</dd></div>;
}
