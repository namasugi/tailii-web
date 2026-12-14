import { createSignal, createUniqueId } from "solid-js";
import { For, Show } from "@solidjs/web";
import { apiAgentModels, formatApiAgentUsd, initialApiAgentConfig } from "../domain/apiAgent";
import { t } from "../i18n/locale";
import { apiAgentBudgetLimits, apiAgentEfforts, apiAgentModes, validApiAgentConfig,
  type ApiAgentBudget, type ApiAgentConfig, type ApiAgentKeySource } from "../protocol/apiAgentWire";
import { effortTitle } from "../stores/sessionSettingsStore";
import { ApiIcon } from "./ApiIcon";
import "./apiAgent.css";

const budgets: ReadonlyArray<{ key: keyof ApiAgentBudget; readonly label: string; step: string }> = [
  { key: "turnUsd", get label() { return t("1 送信 USD", "Per-turn USD"); }, step: "any" },
  { key: "conversationUsd", get label() { return t("会話累計 USD", "Chat total USD"); }, step: "any" },
  { key: "maxTurns", get label() { return t("送信内の往復", "Max steps"); }, step: "1" },
];

const keySourceLabels = {
  get preserve() { return t("現在の取得元を維持", "Keep current source"); },
  get automatic() { return t("自動検出", "Auto-detect"); },
  get file() { return t("ホストのファイル", "Host file"); },
  get environment() { return t("ホストの環境変数", "Host env var"); },
};

function apiAgentModeLabel(mode: ApiAgentConfig["permissionMode"], fallback: string): string {
  switch (mode) {
    case "default": return t("通常", "Default");
    case "acceptEdits": return t("編集を自動許可", "Auto-accept edits");
    case "plan": return t("プラン", "Plan");
    case "dontAsk": return t("確認せず拒否", "Deny without asking");
    case "auto": return t("自動", "Auto");
    default: return fallback;
  }
}

function budgetAmount(amount: number): string {
  return amount === 0 ? t("上限なし", "No limit") : formatApiAgentUsd(amount);
}

export function ApiAgentConfigFields(props: {
  value: ApiAgentConfig; onChange: (config: ApiAgentConfig) => void;
  disabled?: boolean; preserveKeySource?: boolean; permissionLocked?: boolean; insufficientBudget?: boolean;
}) {
  const id = `api-agent-${createUniqueId()}`;
  const modelsId = `${id}-models`;
  const detailsId = `${id}-details`;
  const boundsNoteId = `${id}-bounds`;
  const budgetErrorId = `${id}-budget-error`;
  const modelErrorId = `${id}-model-error`;
  const keyErrorId = `${id}-key-error`;
  const [expanded, setExpanded] = createSignal(false);
  const update = (fields: Partial<ApiAgentConfig>) => props.onChange({ ...props.value, ...fields });
  const source = () => props.value.keySource?.mode ?? (props.preserveKeySource ? "preserve" : "automatic");
  const filePath = () => props.value.keySource?.mode === "file" ? props.value.keySource.path ?? "" : "";
  const variable = () => props.value.keySource?.mode === "environment" ? props.value.keySource.environmentVariable ?? "" : "";
  const modelInvalid = () => !validApiAgentConfig({ ...initialApiAgentConfig, model: props.value.model });
  const invalidBudgetField = (key: keyof ApiAgentBudget) => !validApiAgentConfig({
    ...initialApiAgentConfig, budget: { ...initialApiAgentConfig.budget, [key]: props.value.budget[key] },
  });
  const budgetInvalid = () => budgets.some(({ key }) => invalidBudgetField(key));
  const needsMoreBudget = () => !budgetInvalid() && props.insufficientBudget;
  const keySourceInvalid = () => !validApiAgentConfig({ ...initialApiAgentConfig, keySource: props.value.keySource });
  const workspaceInvalid = () => !validApiAgentConfig({
    ...initialApiAgentConfig, keySource: { mode: "automatic", workspaceId: props.value.keySource?.workspaceId },
  });
  const keyLocationInvalid = () => keySourceInvalid() && !workspaceInvalid();
  const selectSource = (mode: ApiAgentKeySource["mode"] | "preserve") => {
    const workspaceId = props.value.keySource?.workspaceId;
    switch (mode) {
      case "preserve": update({ keySource: undefined }); break;
      case "automatic": update({ keySource: { mode, workspaceId } }); break;
      case "file": update({ keySource: { mode, path: "", workspaceId } }); break;
      case "environment": update({ keySource: { mode, environmentVariable: "", workspaceId } }); break;
    }
  };
  return (
    <fieldset class="api-agent-fields" disabled={props.disabled}>
      <legend class="visually-hidden">{t("API 作業の設定", "API work settings")}</legend>
      <label class="api-agent-field">
        <span><ApiIcon name="cpu" size={15} />{t("モデル", "Model")}</span>
        <input type="text" list={modelsId} class="mono" value={props.value.model} required pattern="[A-Za-z0-9][A-Za-z0-9._:\-]{0,199}"
          aria-invalid={modelInvalid() ? "true" : undefined} aria-describedby={modelInvalid() ? modelErrorId : undefined}
          autocapitalize="off" autocomplete="off" spellcheck={false} onInput={event => update({ model: event.currentTarget.value.trim() })} />
        <datalist id={modelsId}><For each={apiAgentModels}>{model => <option value={model} />}</For></datalist>
      </label>
      <Show when={modelInvalid()}><p class="error-message api-agent-field-error" id={modelErrorId}>{t("モデル ID を確認してください。", "Check the model ID.")}</p></Show>
      <div class="api-agent-grid">
        <label class="api-agent-field">
          <span><ApiIcon name="shield" size={15} />{t("権限・モード", "Permission mode")}</span>
          <span class="api-agent-select">
            <select value={props.value.permissionMode} disabled={props.permissionLocked}
              onChange={event => update({ permissionMode: event.currentTarget.value as ApiAgentConfig["permissionMode"] })}>
              <For each={apiAgentModes}>{([mode, label]) => <option value={mode}>{apiAgentModeLabel(mode, label)}</option>}</For>
            </select>
            <ApiIcon name={props.permissionLocked ? "lock" : "chevron-down"} size={14} />
          </span>
        </label>
        <label class="api-agent-field">
          <span><ApiIcon name="brain" size={15} />{t("考える深さ", "Reasoning effort")}</span>
          <span class="api-agent-select">
            <select value={props.value.effort ?? ""} onChange={event => update({ effort: (event.currentTarget.value || undefined) as ApiAgentConfig["effort"] })}>
              <option value="">{t("モデルの既定", "Model default")}</option>
              <For each={apiAgentEfforts}>{effort => <option value={effort}>{effortTitle(effort)}</option>}</For>
            </select>
            <ApiIcon name="chevron-down" size={14} />
          </span>
        </label>
      </div>
      <div class="api-agent-details">
        <button class="api-agent-details-toggle" type="button" aria-expanded={expanded() ? "true" : "false"} aria-controls={detailsId}
          onClick={() => setExpanded(value => !value)}>
          <span class="api-agent-summary">
            <span data-invalid={budgetInvalid() || needsMoreBudget() ? "" : undefined}><ApiIcon name="wallet" size={16} />
              <span>{t("予算", "Budget")}</span>
              <strong class="api-agent-budget-summary"><Show when={!budgetInvalid() && !needsMoreBudget()} fallback={budgetInvalid() ? t("入力を確認", "Check input") : t("初回概算より低い", "Below initial estimate")}>
                <span>{t("送信", "Turn")} {budgetAmount(props.value.budget.turnUsd)}</span><span>{t("会話", "Chat")} {budgetAmount(props.value.budget.conversationUsd)}</span>
              </Show></strong>
            </span>
            <span data-invalid={keySourceInvalid() ? "" : undefined}><ApiIcon name="key" size={16} />
              <span>{t("API キー", "API key")}</span><strong>{keySourceInvalid() ? t("入力を確認", "Check input") : keySourceLabels[source()]}</strong>
            </span>
          </span>
          <ApiIcon name="chevron-down" size={17} class="api-agent-details-chevron" />
        </button>
        <div id={detailsId} hidden={!expanded()}>
          <Show when={expanded()}>
            <div class="api-agent-details-fields">
              <fieldset class="api-agent-budget" aria-describedby={`${boundsNoteId}${needsMoreBudget() ? ` ${budgetErrorId}` : ""}`}>
                <legend>{t("予算上限", "Budget limits")}</legend>
                <div class="api-agent-grid api-agent-budget-grid">
                  <For each={budgets}>{item => <label class="api-agent-field">
                    <span>{item.label}</span>
                    <input type="number" inputmode={item.key === "maxTurns" ? "numeric" : "decimal"} min={0} max={apiAgentBudgetLimits[item.key]}
                      step={item.step} required value={Number.isFinite(props.value.budget[item.key]) ? props.value.budget[item.key] : ""}
                      aria-label={item.label} aria-invalid={invalidBudgetField(item.key) ? "true" : undefined}
                      aria-describedby={invalidBudgetField(item.key) ? `${id}-${item.key}-error` : undefined}
                      onInput={event => update({ budget: { ...props.value.budget, [item.key]: event.currentTarget.valueAsNumber } })} />
                    <Show when={invalidBudgetField(item.key)}>
                      <small class="error-message" id={`${id}-${item.key}-error`}>
                        {item.key === "maxTurns"
                          ? t(`0〜${apiAgentBudgetLimits[item.key]} の整数`, `Integer 0–${apiAgentBudgetLimits[item.key]}`)
                          : t(`0〜${apiAgentBudgetLimits[item.key]} USD`, `0–${apiAgentBudgetLimits[item.key]} USD`)}
                      </small>
                    </Show>
                  </label>}</For>
                </div>
                <p id={boundsNoteId} class="muted">{t("0 は上限なし。最後のモデル呼び出しで上限を超えることがあります。", "0 means no limit. The final model call may exceed the cap.")}</p>
                <Show when={needsMoreBudget()}>
                  <p class="error-message" id={budgetErrorId} role="status">{t("送信・会話の予算は初回概算以上にしてください。", "Turn and chat budgets must meet the initial estimate.")}</p>
                </Show>
              </fieldset>
              <label class="api-agent-field">
                <span>{t("ホストでのキー取得元", "Host key source")}</span>
                <span class="api-agent-select">
                  <select value={source()} onChange={event => selectSource(event.currentTarget.value as Parameters<typeof selectSource>[0])}>
                    <Show when={props.preserveKeySource}><option value="preserve">{keySourceLabels.preserve}</option></Show>
                    <option value="automatic">{keySourceLabels.automatic}</option>
                    <option value="file">{keySourceLabels.file}</option>
                    <option value="environment">{keySourceLabels.environment}</option>
                  </select>
                  <ApiIcon name="chevron-down" size={14} />
                </span>
              </label>
              <Show when={source() === "file"}>
                <label class="api-agent-field"><span>{t("ホスト上のファイルパス", "Host file path")}</span>
                  <input type="text" class="mono" value={filePath()} placeholder={t("~/… または /…", "~/… or /…")}
                    required maxlength={4096} autocomplete="off" spellcheck={false}
                    aria-invalid={keyLocationInvalid() ? "true" : undefined} aria-describedby={keyLocationInvalid() ? keyErrorId : undefined}
                    onInput={event => update({ keySource: { mode: "file", path: event.currentTarget.value.trim(), workspaceId: props.value.keySource?.workspaceId } })} />
                </label>
              </Show>
              <Show when={source() === "environment"}>
                <label class="api-agent-field"><span>{t("環境変数名", "Environment variable")}</span>
                  <input type="text" class="mono" value={variable()} placeholder="ANTHROPIC_API_KEY" pattern="[A-Za-z_][A-Za-z0-9_]{0,127}"
                    required maxlength={128} autocapitalize="off" autocomplete="off" spellcheck={false}
                    aria-invalid={keyLocationInvalid() ? "true" : undefined} aria-describedby={keyLocationInvalid() ? keyErrorId : undefined}
                    onInput={event => update({ keySource: { mode: "environment", environmentVariable: event.currentTarget.value.trim(), workspaceId: props.value.keySource?.workspaceId } })} />
                </label>
              </Show>
              <Show when={source() !== "preserve"}>
                <label class="api-agent-field"><span>{t("ワークスペース ID（任意）", "Workspace ID (optional)")}</span>
                  <input type="text" class="mono" value={props.value.keySource?.workspaceId ?? ""}
                    placeholder="wrkspc_…" pattern="wrkspc_[A-Za-z0-9_\-]{1,128}" maxlength={135} autocapitalize="off" autocomplete="off" spellcheck={false}
                    aria-invalid={workspaceInvalid() ? "true" : undefined} aria-describedby={workspaceInvalid() ? keyErrorId : undefined}
                    onInput={event => update({ keySource: { ...(props.value.keySource ?? { mode: "automatic" }),
                      workspaceId: event.currentTarget.value.trim() || undefined } })} />
                </label>
              </Show>
              <Show when={keySourceInvalid()}>
                <p class="error-message" id={keyErrorId} role="status">
                  {workspaceInvalid() ? t("ワークスペース ID は wrkspc_ で始まります。", "Workspace ID must start with wrkspc_.")
                    : source() === "file" ? t("/ または ~/ で始まるファイルパスを入力してください。", "Enter a file path starting with / or ~/.")
                    : t("環境変数名は半角英数字と _ で入力し、数字以外で始めてください。", "Use ASCII letters, digits, and _, not starting with a digit.")}
                </p>
              </Show>
            </div>
          </Show>
        </div>
      </div>
    </fieldset>
  );
}
