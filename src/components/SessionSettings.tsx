import { createSignal, onCleanup } from "solid-js";
import { For, Show } from "@solidjs/web";
import { configFromApiAgentStatus } from "../domain/apiAgent";
import type { SessionListItem } from "../domain/sessionFilters";
import { locale, t } from "../i18n/locale";
import { apiAgentModes, validApiAgentConfig, type ApiAgentConfig } from "../protocol/apiAgentWire";
import type { CodexPermissionSnapshot } from "../protocol/sessionSettingsWire";
import type { AppStore } from "../stores/appStore";
import { claudeEfforts, claudeModes, codexApprovals, codexEfforts, codexModes, codexSandboxes,
  effortTitle } from "../stores/sessionSettingsStore";
import { isTopSheet, Sheet } from "./Sheet";
import { ApiAgentConfigFields } from "./ApiAgentConfigFields";
import { ApiIcon } from "./ApiIcon";
import "./sessionSettings.css";

type Options = readonly (readonly [string, string])[];
type Settings = AppStore["chat"]["settings"];
type SettingIcon = "adjustments-horizontal" | "arrow-right" | "check" | "route" | "shield";
const strengthSteps = [1, 2, 3, 4, 5, 6] as const;

function strength(value: string | undefined, available: readonly string[]): number {
  if (!value) return 0;
  const index = available.findIndex(level => level.toLowerCase() === value.toLowerCase());
  if (index < 0) return 0;
  if (available.length === 1) return strengthSteps.length;
  return 1 + Math.round(index * (strengthSteps.length - 1) / (available.length - 1));
}

function SettingIconMark(props: { name: SettingIcon }) {
  return <span aria-hidden="true" class="session-setting-icon"
    style={{ "--setting-icon": `url(${import.meta.env.BASE_URL}review-icons/${props.name}.svg)` }} />;
}

function EffortMeter(props: { level: number }) {
  return <span class="session-setting-meter" aria-hidden="true">
    <For each={strengthSteps}>{step => <span style={{ "--setting-level": step }} data-filled={step <= props.level ? "true" : undefined} />}</For>
  </span>;
}

function translateOption(key: string, fallbackLabel: string): string {
  switch (key) {
    case "default": return t("通常", "Default");
    case "acceptEdits": return t("編集を自動許可", "Accept Edits");
    case "plan": return t("プラン", "Plan");
    case "auto": return t("自動", "Auto");
    case "dontAsk": return t("確認せず拒否", "Don't Ask");
    case "read-only": return t("読み取り専用", "Read-only");
    case "workspace-write": return t("編集可", "Workspace Write");
    case "untrusted": return t("信頼済み以外は確認", "Ask Untrusted");
    case "on-request": return t("必要時に確認", "On Request");
    default: return fallbackLabel;
  }
}

function localizedOptions(options: Options): Options {
  return options.map(([key, label]) => [key, translateOption(key, label)] as const);
}

function localizedEffortTitle(effort: string): string {
  switch (effort) {
    case "minimal": return t("最小", "Minimal");
    case "low": return t("低", "Low");
    case "medium": return t("中", "Medium");
    case "high": return t("高", "High");
    case "xhigh": return t("最高", "XHigh");
    case "max": return t("最大", "Max");
    default: return effortTitle(effort);
  }
}

function optionTitle(options: Options, value: string | undefined, fallback: string): string {
  const matched = options.find(([key]) => key === value);
  if (matched) return translateOption(matched[0], matched[1]);
  return value ?? fallback;
}

function actualPermission(snapshot: CodexPermissionSnapshot | undefined, fallback: string) {
  if (snapshot?.state !== "confirmed") return fallback;
  if (snapshot.profileKind === "tailiiStorageProtection") return t("保護プロファイル", "Protected Profile");
  if (snapshot.profileKind === "custom") return t("カスタム", "Custom");
  switch (snapshot.sandboxType) {
    case "readOnly": return t("読み取り専用", "Read-only");
    case "workspaceWrite": return t("編集可", "Workspace Write");
    case "dangerFullAccess": return t("制限なし", "Full Access");
    case "externalSandbox": return t("外部サンドボックス", "External Sandbox");
    default: return fallback;
  }
}

export function SessionSettings(props: { item: SessionListItem; store: AppStore }) {
  const settings = props.store.chat.settings;
  const [opened, setOpened] = createSignal(false);
  let trigger: HTMLButtonElement | undefined;
  const agent = () => props.item.agent;
  const codex = () => agent() === "codex";
  const nextSandbox = () => settings.codex().sandbox;
  const nextPermission = () => optionTitle(codexSandboxes, nextSandbox(), "");
  const hasPermissionOverride = () => {
    const snapshot = settings.confirmed();
    const actual = actualPermission(snapshot, "");
    return !settings.sandboxLocked() && Boolean(nextPermission() && actual && nextPermission() !== actual);
  };
  const isFullAccess = () => {
    const snapshot = settings.confirmed();
    return snapshot?.state === "confirmed" && !snapshot.profileKind && snapshot.sandboxType === "dangerFullAccess"
      && (settings.sandboxLocked() || !nextSandbox());
  };
  const permission = () => {
    const actual = actualPermission(settings.confirmed(), "");
    if (settings.sandboxLocked()) return actual || t("タスク設定", "Task Setting");
    return nextPermission() || actual || t("既定", "Default");
  };
  const modeValue = () => codex() ? settings.codex().collaborationMode : settings.remoteMode();
  const mode = () => optionTitle(codex() ? codexModes : agent() === "agy" ? settings.agyModes() : claudeModes,
    modeValue(), codex() ? t("既定", "Default") : t("未確認", "Unknown"));
  const effortValue = () => settings.requestedEffort() ?? (codex() ? settings.codex().effort : settings.remoteEffort());
  const effort = () => {
    const value = effortValue();
    return value ? localizedEffortTitle(value) : codex() ? t("既定", "Default") : t("未確認", "Unknown");
  };
  const effortLevel = () => strength(effortValue(), codex() ? codexEfforts : agent() === "agy" ? settings.agyEfforts() : claudeEfforts);
  const effortHint = () => `${t("考える深さ", "Effort")} ${effort()}${settings.requestedEffort() ? t("、反映を確認中", ", confirming update") : ""}`;
  const permissionHint = () => `${t("権限", "Permission")} ${hasPermissionOverride() ? t("次は", "Next: ") : ""}${permission()}`;
  const modeHint = () => `${t("モード", "Mode")} ${mode()}`;
  return (
    <Show when={settings.supported()}>
      <button type="button" ref={trigger} class="session-settings-trigger" aria-label={t("会話設定", "Session settings")} aria-haspopup="dialog"
        aria-description={[codex() ? permissionHint() : "", modeHint(), effortHint()].filter(Boolean).join(locale() === "en" ? ", " : "、")}
        onClick={() => setOpened(true)}>
        <span class="session-settings-state" aria-hidden="true">
          <Show when={codex()}>
            <span class="session-setting-readout" data-tone={isFullAccess() ? "caution" : undefined}
              title={permissionHint()}><SettingIconMark name="shield" />
              <span>{hasPermissionOverride() ? t("次は", "Next: ") : ""}{permission()}</span>
            </span>
          </Show>
          <span class="session-setting-readout" data-tone={modeValue() === "plan" ? "plan" : undefined} title={modeHint()}>
            <SettingIconMark name="route" /><span>{mode()}</span>
          </span>
          <span class="session-setting-readout session-setting-strength" title={effortHint()} data-pending={settings.requestedEffort() ? "true" : undefined}>
            <EffortMeter level={effortLevel()} /><span>{effort()}</span>
          </span>
        </span>
        <SettingIconMark name="adjustments-horizontal" />
        <SettingIconMark name="arrow-right" />
      </button>
      <Show when={opened()}>
        <SettingsDialog settings={settings} agent={agent()} onClose={() => {
          setOpened(false);
          requestAnimationFrame(() => {
            if (trigger?.isConnected && isTopSheet(trigger.closest("dialog"))) trigger.focus({ preventScroll: true });
          });
        }} />
      </Show>
    </Show>
  );
}

export function ApiAgentSessionSettings(props: { chat: AppStore["chat"]; ready: boolean }) {
  const chat = props.chat;
  const [open, setOpen] = createSignal(false);
  const [draft, setDraft] = createSignal<ApiAgentConfig>();
  let trigger: HTMLButtonElement | undefined;
  const status = () => chat.apiStatus();
  const permission = () => optionTitle(apiAgentModes, status()?.permissionMode, t("未確認", "Unknown"));
  const mayConfigure = () => props.ready && chat.apiStatusFresh() && !!status()?.permissionMode;
  const close = () => {
    setOpen(false);
    requestAnimationFrame(() => {
      if (trigger?.isConnected && isTopSheet(trigger.closest("dialog"))) trigger.focus({ preventScroll: true });
    });
  };
  return <>
    <Show when={status()}>
      {current => <button type="button" ref={trigger} class="session-settings-trigger api-agent-settings-trigger"
        aria-label={t("API 作業の会話設定", "API run settings")}
        aria-description={t(`モデル ${current().model}、権限 ${permission()}`, `Model ${current().model}, Permission ${permission()}`)}
        aria-haspopup="dialog" title={t("API 作業の会話設定", "API run settings")} disabled={!mayConfigure()} onClick={() => {
          const config = configFromApiAgentStatus(current());
          if (!config) return;
          setDraft(config);
          setOpen(true);
        }}>
        <span class="session-settings-state" aria-hidden="true">
          <span class="session-setting-readout"><ApiIcon name="cpu" size={15} /><span>{current().model}</span></span>
          <span class="session-setting-readout"><ApiIcon name="shield" size={15} /><span>{permission()}</span></span>
        </span>
        <ApiIcon name="adjustments-horizontal" size={18} />
      </button>}
    </Show>
    <Show when={open()}>
      <Sheet title={t("API 作業の会話設定", "API Run Settings")} class="session-settings-sheet" swipeToDismiss onClose={close}>
        <Show when={draft()}>{config => <form class="api-agent-settings-form" onSubmit={event => {
          event.preventDefault();
          if (mayConfigure() && validApiAgentConfig(config())) void chat.configureApi(config()).then(saved => { if (saved) close(); });
        }}>
          <ApiAgentConfigFields value={config()} onChange={setDraft} preserveKeySource disabled={!mayConfigure() || chat.apiConfiguring()} />
          <Show when={!mayConfigure()}><p class="muted api-agent-feedback" role="status">
            <ApiIcon name="loader-2" size={16} class="api-agent-progress-icon" />{t("設定を同期中…", "Syncing settings…")}
          </p></Show>
          <Show when={chat.error()}>{error => <p class="error-message" role="alert">{error()}</p>}</Show>
          <button type="submit" class="action-button api-agent-action" disabled={!mayConfigure() || chat.apiConfiguring() || !validApiAgentConfig(config())}>
            <span aria-live="polite">{chat.apiConfiguring() ? t("保存中…", "Saving…") : t("設定を保存", "Save Settings")}</span>
            <ApiIcon name={chat.apiConfiguring() ? "loader-2" : "check"} size={19} class={chat.apiConfiguring() ? "api-agent-progress-icon" : undefined} />
          </button>
        </form>}</Show>
      </Sheet>
    </Show>
  </>;
}

function SettingsDialog(props: { settings: Settings; agent: SessionListItem["agent"]; onClose: () => void }) {
  const settings = props.settings;
  onCleanup(settings.open());
  const disabled = () => !settings.ready() || settings.pending();
  const agy = () => props.agent === "agy";
  const claude = () => props.agent === "claude";
  const availableEfforts = () => claude() ? claudeEfforts : settings.agyEfforts();
  const modes = (): Options => localizedOptions(claude() ? claudeModes : settings.agyModes());
  const effective = () => settings.confirmed();
  return (
    <Sheet title={t("会話設定", "Session Settings")} class="session-settings-sheet" onClose={props.onClose} swipeToDismiss swipeDownToDismiss="when-body-fits">
      <Show when={props.agent === "codex"}>
        <div class="session-settings-current">
          <SettingIconMark name="shield" />
          <div><span>{t("現在の権限", "Current Permission")}</span><strong>{actualPermission(effective(), t("未確認", "Unknown"))}</strong></div>
          <span>{t("変更は次の送信から", "Applies on next send")}</span>
        </div>
      </Show>
      <Show when={props.agent === "codex"} fallback={
        <>
          <Show when={claude() || modes().length > 0}>
            <SettingPicker icon={claude() ? "shield" : "route"} label={claude() ? t("権限・モード", "Permission & Mode") : t("モード", "Mode")} value={settings.remoteMode()} options={modes()}
              disabled={disabled()} empty={t("未確認", "Unknown")} onSelect={value => void settings.configureRemote("mode", value)} />
          </Show>
          <Show when={availableEfforts().length > 0}>
            <SettingPicker effort label={t("考える深さ", "Reasoning Effort")} value={settings.requestedEffort() ?? settings.remoteEffort()}
              options={availableEfforts().map(value => [value, localizedEffortTitle(value)])}
              disabled={disabled()} empty={t("未確認", "Unknown")} onSelect={value => void settings.configureRemote("effort", value)} />
          </Show>
          <Show when={settings.requestedEffort()}>{value =>
            <p class="muted" role="status">{t(
              `「${localizedEffortTitle(value())}」の反映をホストで確認しています。`,
              `Confirming "${localizedEffortTitle(value())}" on host.`,
            )}</p>
          }</Show>
          <Show when={agy() && !settings.pending() && !settings.error() && !modes().length && !availableEfforts().length && settings.ready()}>
            <p class="muted" role="status">{t("この会話では設定を変更できません。", "Settings cannot be changed for this session.")}</p>
          </Show>
        </>
      }>
        <Show when={!settings.sandboxLocked()} fallback={<p class="muted">{t("権限と承認はホスト側の設定を使います。", "Permissions and approvals follow host configuration.")}</p>}>
          <SettingPicker icon="shield" label={t("権限", "Permission")} value={settings.codex().sandbox} options={localizedOptions(codexSandboxes)} defaultLabel={t("ホストの既定", "Host Default")}
            disabled={disabled()} onSelect={value => settings.configureCodex("sandbox", value)} />
          <SettingPicker icon="check" label={t("ツール実行の承認", "Tool Approval")} value={settings.codex().approvalPolicy} options={localizedOptions(codexApprovals)} defaultLabel={t("ホストの既定", "Host Default")}
            disabled={disabled()} onSelect={value => settings.configureCodex("approvalPolicy", value)} />
        </Show>
        <SettingPicker icon="route" label={t("モード", "Mode")} value={settings.codex().collaborationMode} options={localizedOptions(codexModes)} defaultLabel={t("ホストの既定", "Host Default")}
          disabled={disabled()} onSelect={value => settings.configureCodex("collaborationMode", value)} />
        <SettingPicker effort label={t("考える深さ", "Reasoning Effort")} value={settings.codex().effort} options={codexEfforts.map(value => [value, localizedEffortTitle(value)])}
          defaultLabel={t("モデルの既定", "Model Default")} disabled={disabled()} onSelect={value => settings.configureCodex("effort", value)} />
      </Show>
      <Show when={!settings.ready()}><p class="muted" role="status">{t("会話に接続すると設定を変更できます。", "Connect to the session to change settings.")}</p></Show>
      <Show when={settings.pending()}><p class="muted" role="status">{t("会話設定を確認中です…", "Checking session settings…")}</p></Show>
      <Show when={settings.error()}>{error => <p role="alert" class="error-message">{error()}</p>}</Show>
      <Show when={settings.ready() && props.agent !== "codex" && settings.error()}>
        <button type="button" class="action-button" disabled={settings.pending()} onClick={() => void settings.refresh()}>{t("現在値を読み直す", "Reload Current Values")}</button>
      </Show>
    </Sheet>
  );
}

function SettingPicker(props: {
  label: string; icon?: SettingIcon; effort?: boolean; value?: string; options: Options; defaultLabel?: string; empty?: string;
  disabled: boolean; onSelect: (value: string) => void;
}) {
  const available = () => props.options.map(([value]) => value);
  const unmatched = () => props.value && !props.options.some(([value]) => value === props.value) ? props.value : undefined;
  return (
    <fieldset class="session-settings-field" disabled={props.disabled} data-effort={props.effort ? "true" : undefined}>
      <legend class="visually-hidden">{props.label}</legend>
      <div class="session-settings-field-head">
        <strong aria-hidden="true"><Show when={props.icon}>{icon => <SettingIconMark name={icon()} />}</Show>{props.label}</strong>
        <Show when={unmatched() || (!props.defaultLabel && !props.value)}>
          <span class="session-settings-unknown">{unmatched() ?? props.empty ?? t("未確認", "Unknown")}</span>
        </Show>
        <Show when={props.defaultLabel}>{label =>
          <button class="session-settings-default" type="button" aria-label={t(`${props.label}を${label()}に戻す`, `Reset ${props.label} to ${label()}`)} aria-pressed={!props.value ? "true" : "false"}
            onClick={() => props.onSelect("")}>
            <span class="session-settings-default-dot" aria-hidden="true" />{label()}
          </button>
        }</Show>
      </div>
      <div class="session-settings-options" style={{ "--setting-count": Math.min(5, props.options.length) }}>
        <For each={props.options}>{([value, label]) => (
          <button type="button" aria-pressed={value === props.value ? "true" : "false"} data-sheet-swipe-target="" onClick={() => props.onSelect(value)}>
            <Show when={props.effort}><EffortMeter level={strength(value, available())} /></Show>
            <span>{label}</span>
          </button>
        )}</For>
      </div>
    </fieldset>
  );
}
