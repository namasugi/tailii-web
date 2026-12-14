import { For, Show } from "@solidjs/web";
import { createEffect, createMemo, createSignal } from "solid-js";
import { t } from "../i18n/locale";
import { WoodblockSeal } from "./WoodblockSeal";
import type {
  AccountUsageResponse, AccountUsageScope, AgyAccountUsage, ClaudeAccountUsage, ClaudeLimitReset,
  CodexAccountUsage, CodexUpdateInfo, HostVersions, OpenAIApiUsage,
} from "../protocol/messages";
import {
  type AccountUsageRow,
  accountText, agyGroupRows, agyGroupTitle, agyPlanLabel, apiCostText, apiCostTitle, apiUsageErrorText,
  clampPercent, claudeMoneyText, claudePlanLabel, claudeRows, codexLimitResetExpiryLines, codexPlanLabel,
  codexRows, creditBalanceText, fetchedAtText, hostRows, isNearLimit, limitResetExpiryText,
  limitResetRows, monthlyCreditsErrorText, monthlyCreditsTitle, percentText, requiredFailureCount,
  resetText, showsAgyCard, staleText, usageCockpit,
} from "../domain/accountUsageDisplay";

export { usageCockpit };

export type CLIUpdateAgent = "codex" | "claude";

export interface AccountUsageSheetProps {
  usage?: AccountUsageResponse;
  loadingScopes: ReadonlySet<AccountUsageScope>;
  hostAgyAvailable?: boolean;
  transportError?: string;
  isConnected: boolean;
  onRefresh: () => void;
  onClose?: () => void;
  cliUpdates?: Partial<Record<CLIUpdateAgent, CodexUpdateInfo>>;
  cliUpdatePending?: ReadonlySet<CLIUpdateAgent>;
  cliUpdateSupported?: Partial<Record<CLIUpdateAgent, boolean>>;
  onCheckCLIUpdate?: (agent: CLIUpdateAgent) => void;
  onApplyCLIUpdate?: (agent: CLIUpdateAgent, version?: string) => void;
}

const CLI_AGENTS = ["codex", "claude"] as const;
const PORTALS = {
  openaiBilling: "https://platform.openai.com/settings/organization/billing/overview",
  openaiUsage: "https://platform.openai.com/usage",
  claudeBilling: "https://platform.claude.com/settings/billing",
} as const;

const specimenIds = ["claude", "codex", "agy"] as const;

const usageDials = [
  { id: "all", get label() { return t("全標本", "All"); } },
  { id: "claude", label: "Claude" },
  { id: "codex", label: "Codex" },
  { id: "agy", label: "Agy" },
  { id: "api", label: "API" },
  { id: "updates", get label() { return t("更新", "Updates"); } },
  { id: "host", get label() { return t("ホスト", "Host"); } },
] as const;

function UsageSlits(props: { percent: number }) {
  return (
    <div class="usage-gauge" aria-hidden="true">
      <div class={isNearLimit(props.percent) ? "usage-gauge-fill usage-gauge-warning" : "usage-gauge-fill"}
        style={{ width: percentText(props.percent), transition: "none", animation: "none" }} />
    </div>
  );
}

function Caption(props: { children: string }) {
  return <p class="muted usage-caption">{props.children}</p>;
}

function Line(props: { label: string; value: string }) {
  return <div class="usage-line"><span>{props.label}</span><span class="mono">{props.value}</span></div>;
}

function LoadingRow() {
  return <p role="status" class="muted">{t("取得中…", "Loading…")}</p>;
}

function WindowRow(props: { row: AccountUsageRow }) {
  return (
    <div class="usage-window">
      <div class="usage-line">
        <div>
          <strong>{props.row.label}</strong>
          <Show when={resetText(props.row.resetsAt)}>{(reset) => <Caption>{reset()}</Caption>}</Show>
        </div>
        <span class={isNearLimit(props.row.percent) ? "window-percent usage-warning" : "window-percent"}>{percentText(props.row.percent)}</span>
      </div>
      <UsageSlits percent={props.row.percent} />
      <div class="usage-scale mono" aria-hidden="true"><span>0</span><span>50</span><span>90</span><span>100</span></div>
    </div>
  );
}

function ClaudeLimitResets(props: { resets: ClaudeLimitReset[] }) {
  const rows = () => limitResetRows(props.resets);
  const command = () => rows().find((row) => row.usableNow && row.commandArgument)?.commandArgument;
  return (
    <div class="usage-subsection">
      <h4>{t("利用枠リセット", "Limit Resets")}</h4>
      <For each={rows()} fallback={<Line label={t("使えるリセット", "Available resets")} value={t("なし", "None")} />}>
        {(row) => {
          const detail = () => [row.effect, limitResetExpiryText(row.earliestExpiresAt), row.usableNow ? undefined : t("今は使えません", "Not usable now")]
            .filter(Boolean).join(" · ");
          return (
            <div class="reset-ticket" data-redeemable={row.usableNow ? "true" : "false"}>
              <Show when={row.usableNow}><WoodblockSeal glyph="券" class="ticket-stamp" /></Show>
              <div class="usage-line">
                <strong>{row.label}</strong>
                <span class="ticket-count" aria-label={t(`残り ${row.remaining}回`, `${row.remaining} left`)}>
                  {t(`残 ${row.remaining}`, `${row.remaining} left`)}
                </span>
              </div>
              <Show when={detail()}>{(text) => <Caption>{text()}</Caption>}</Show>
            </div>
          );
        }}
      </For>
      <Show when={command()}>{(arg) => <div class="usage-command"><code>{`/limit-reset ${arg()}`}</code><Caption>{t("会話にこのコマンドを送ると使えます。", "Send this command in a chat to redeem.")}</Caption></div>}</Show>
    </div>
  );
}

function ClaudeDetails(props: { usage: ClaudeAccountUsage }) {
  const extra = () => props.usage.extraUsage;
  const money = (amount?: string) => claudeMoneyText(amount, extra()?.currency, extra()?.decimalPlaces);
  const enabled = () => extra()?.isEnabled;
  return (
    <>
      <Show when={props.usage.stale}>{(stale) => <Caption>{staleText(stale())}</Caption>}</Show>
      <Show when={props.usage.limitResets}>{(resets) => <ClaudeLimitResets resets={resets()} />}</Show>
      <div class="usage-subsection">
        <h4>{t("追加クレジット", "Extra Credits")}</h4>
        <Line label={t("追加利用", "Extra usage")} value={enabled() == null ? t("未取得", "Unavailable") : enabled() ? t("有効", "Enabled") : t("無効", "Disabled")} />
        <Line label={t("月間の追加利用額", "Monthly extra usage")} value={money(extra()?.usedCredits)} />
        <Line label={t("月間上限", "Monthly limit")} value={extra()?.monthlyLimit == null ? t("未設定・不明", "Unset / unknown") : money(extra()?.monthlyLimit)} />
        <Caption>{t("Claudeが返す請求期間の実績です。未取得の金額は0として表示しません。", "Billing period totals reported by Claude. Unavailable amounts are not shown as 0.")}</Caption>
      </div>
    </>
  );
}

function CodexDetails(props: { usage: CodexAccountUsage; showError: (message: string) => void }) {
  const count = () => props.usage.rateLimitResetCreditsAvailable;
  const expiries = () => codexLimitResetExpiryLines(props.usage);
  const monthly = () => props.usage.monthlyCredits;
  const monthlyBalance = () => {
    const data = monthly();
    return creditBalanceText(data ? { balance: data.credits } : undefined);
  };
  return (
    <div class="usage-subsection">
      <h4>{t("追加クレジット", "Extra Credits")}</h4>
      <Line label={t("残高", "Balance")} value={creditBalanceText(props.usage.credits)} />
      <Line label={monthlyCreditsTitle(monthly())} value={monthlyBalance()} />
      <Show when={monthly()} fallback={
        <Show when={props.usage.monthlyCreditsError} fallback={<Caption>{monthlyCreditsErrorText()}</Caption>}>
          {(error) => <button type="button" class="action-button usage-error" onClick={() => props.showError(monthlyCreditsErrorText(error()))}>{t("月間消費の取得エラーを表示", "Show monthly usage error")}</button>}
        </Show>
      }>
        {(data) => <Caption>{t(`${data().month} · UTC基準 · 調整額を含む`, `${data().month} · UTC · includes adjustments`)}</Caption>}
      </Show>
      <Caption>{t("Codexの追加利用分です。定額プランの利用料金やAPI用の無料クレジットは含みません。", "Codex extra usage only. Excludes plan fees and free API credits.")}</Caption>
      <Show when={(count() ?? -1) >= 0}>
        <div class="reset-ticket">
          <div class="usage-line">
            <strong>{t("獲得した利用枠リセット", "Earned limit resets")}</strong>
            <span class="ticket-count" aria-label={t(`残り ${count()}回`, `${count()} left`)}>
              {t(`残 ${count()}`, `${count()} left`)}
            </span>
          </div>
        <Show when={expiries().length > 0}>
          <Caption>{expiries().length === count() ? t("有効期限", "Expires") : t("確認できた有効期限", "Known expiration")}</Caption>
          <For each={expiries()}>{(expiry) => <Caption>{expiry}</Caption>}</For>
        </Show>
        </div>
      </Show>
    </div>
  );
}

function AgentCard(props: {
  title: string;
  plan?: string;
  account?: string;
  error?: string;
  loading: boolean;
  claude?: ClaudeAccountUsage;
  codex?: CodexAccountUsage;
  showError: (message: string) => void;
}) {
  const rows = () => props.claude ? claudeRows(props.claude) : props.codex ? codexRows(props.codex) : [];
  const hasData = () => Boolean(props.claude || props.codex);
  return (
    <section class="usage-card">
      <div class="usage-line">
        <h3>{props.title}</h3>
        <Show when={props.plan}><span class="usage-badge">{props.plan}</span></Show>
      </div>
      <Show when={accountText(props.account)}>{(account) => <p class="muted mono">{account()}</p>}</Show>
      <Show when={rows().length > 0} fallback={
        <Show when={props.loading && !hasData() && props.error == null} fallback={
          <Caption>{hasData() ? t("プランの使用枠は取得できませんでした", "Could not fetch plan limits") : t("未取得", "Unavailable")}</Caption>
        }><LoadingRow /></Show>
      }>
        <h4>{t("プランの使用枠", "Plan Limits")}</h4>
        <For each={rows()}>{(row) => <WindowRow row={row} />}</For>
      </Show>
      <Show when={props.error}>
        {(error) => <button type="button" class="action-button usage-error" onClick={() => props.showError(error())}>{t("取得エラーを表示", "Show fetch error")}</button>}
      </Show>
      <Show when={props.claude}>{(usage) => <ClaudeDetails usage={usage()} />}</Show>
      <Show when={props.codex}>{(usage) => <CodexDetails usage={usage()} showError={props.showError} />}</Show>
    </section>
  );
}

function AgyCard(props: { agy?: AgyAccountUsage; error?: string; loading: boolean; available?: boolean }) {
  return (
    <Show when={showsAgyCard(props.agy != null || props.error != null, props.loading, props.available)}>
      <section class="usage-card">
        <div class="usage-line">
          <h3>Antigravity</h3>
          <Show when={agyPlanLabel(props.agy?.plan)}>{(plan) => <span class="usage-badge">{plan()}</span>}</Show>
        </div>
        <Show when={props.error} fallback={
          <Show when={props.agy} fallback={<LoadingRow />}>
            {(usage) => <For each={usage().groups}>{(group) => (
              <section class="usage-subsection">
                <h4>{agyGroupTitle(group)}</h4>
                <Show when={group.models}>{(models) => <Caption>{models()}</Caption>}</Show>
                <For each={agyGroupRows(group)}>{(row) => <WindowRow row={row} />}</For>
              </section>
            )}</For>}
          </Show>
        }>{(error) => <Caption>{error()}</Caption>}</Show>
      </section>
    </Show>
  );
}

function PortalLink(props: { portal: keyof typeof PORTALS; children: string }) {
  return <a class="action-button" href={PORTALS[props.portal]} target="_blank" rel="noopener noreferrer">{props.children}</a>;
}

function ApiCreditsCard() {
  return (
    <section class="usage-card">
      <h3>{t("APIクレジット", "API Credits")}</h3>
      <h4>{t("OpenAIの定額プラン特典（無料API枠）", "OpenAI Plan Perk (Free API Credits)")}</h4>
      <Caption>{t("特典を紐づけた組織をAPI Platformで選択すると、付与額・残高・期限を確認できます。", "Select the linked org in API Platform to view grants, balance, and expiry.")}</Caption>
      <PortalLink portal="openaiBilling">{t("無料API枠の残高・期限を見る", "View free API credit balance & expiry")}</PortalLink>
      <PortalLink portal="openaiUsage">{t("OpenAIのAPI利用額を見る", "View OpenAI API usage")}</PortalLink>
      <PortalLink portal="claudeBilling">{t("ClaudeのAPI残高・期限を見る", "View Claude API balance & expiry")}</PortalLink>
    </section>
  );
}

function ApiUsageCard(props: { provider: "openai" | "claude"; api?: OpenAIApiUsage; error?: string }) {
  const openai = () => props.provider === "openai";
  return (
    <Show when={props.api != null || props.error != null}>
      <section class="usage-card">
        <h3>{openai() ? "OpenAI API" : "Claude API"}</h3>
        <Show when={props.api} fallback={<Caption>{apiUsageErrorText(props.error)}</Caption>}>
          {(api) => <>
            <Line label={apiCostTitle(api())} value={apiCostText(api())} />
            <Caption>{t(`${api().month} · UTC基準 · 登録済みキーの組織全体`, `${api().month} · UTC · entire org for registered key`)}</Caption>
          </>}
        </Show>
        <Caption>{t(
          `API全体の利用額です。無料枠の残高・期限は${openai() ? "API Platform" : "Claude Console"}で確認できます。`,
          `Total API spend. Check free credit balance & expiry in ${openai() ? "API Platform" : "Claude Console"}.`,
        )}</Caption>
        <PortalLink portal={openai() ? "openaiBilling" : "claudeBilling"}>{t("無料枠の残高・期限を見る", "View free credit balance & expiry")}</PortalLink>
      </section>
    </Show>
  );
}

function cliTitle(agent: string, update: CodexUpdateInfo) {
  if (update.blockedByPolicy) return t(`${agent}の更新は管理ポリシーで無効です`, `${agent} updates are disabled by policy`);
  switch (update.status) {
    case "available": case "unsupported": return t(`${agent}の更新があります`, `${agent} update available`);
    case "updating": return t(`${agent}を更新しています…`, `Updating ${agent}…`);
    case "updated": return t(`${agent}を更新しました`, `${agent} updated`);
    case "failed": return t(`${agent}を更新できませんでした`, `Failed to update ${agent}`);
    case "current": return t(`${agent}は最新です`, `${agent} is up to date`);
    case "unavailable": return t(`${agent}の更新を確認できませんでした`, `Could not check ${agent} updates`);
  }
}

function CLIUpdateCard(props: {
  agent: CLIUpdateAgent; info?: CodexUpdateInfo; busy: boolean; connected: boolean;
  onCheck?: () => void; onApply?: (version?: string) => void;
}) {
  const name = () => props.agent === "claude" ? "Claude Code" : "Codex";
  const help = () => props.agent === "claude"
    ? "https://code.claude.com/docs/en/setup#update-manually" : "https://learn.chatgpt.com/docs/codex/cli#getting-started";
  return (
    <Show when={props.info || props.busy || props.onCheck}>
      <section class="usage-card">
        <h3>{t(`${name()}の更新`, `${name()} Updates`)}</h3>
        <Show when={props.info} fallback={<Show when={props.busy}><LoadingRow /></Show>}>
          {(info) => <>
            <p>{cliTitle(name(), info())}</p>
            <Show when={info().currentVersion}>{(version) => <Line label={t("インストール済み", "Installed")} value={version()} />}</Show>
            <Show when={info().latestVersion !== info().currentVersion && info().latestVersion}>
              {(version) => <Line label={t("新しいバージョン", "Latest version")} value={version()} />}
            </Show>
            <Show when={info().status === "failed" && info().error}>{(error) => <p class="usage-error">{error()}</p>}</Show>
            <Show when={!info().blockedByPolicy}>
              <Caption>{info().status === "unsupported" ? t("この導入方法はホストで更新してください。", "Update this installation directly on the host.")
                : t(
                  `更新中も会話を続けられます。使用中の${name()}は使用が終わってから新しい版に切り替わります。`,
                  `You can keep chatting while updating. Active ${name()} sessions switch after finishing.`,
                )}</Caption>
              <Show when={info().status === "unsupported"}>
                <a class="action-button" href={help()} target="_blank" rel="noopener noreferrer">{t("更新方法を見る", "Update guide")}</a>
              </Show>
              <Show when={props.onApply && info().canUpdate && (info().status === "available" || info().status === "failed")}>
                <button type="button" class="action-button" disabled={!props.connected || props.busy}
                  onClick={() => props.onApply?.(info().latestVersion)}>{t(`${name()}を更新`, `Update ${name()}`)}</button>
              </Show>
            </Show>
          </>}
        </Show>
        <Show when={props.onCheck}>
          <button type="button" class="action-button" disabled={!props.connected || props.busy || props.info?.status === "updating"}
            onClick={() => props.onCheck?.()}>{t("確認", "Check")}</button>
        </Show>
      </section>
    </Show>
  );
}

function doctorHint(): string {
  return t("ホストのターミナルで tailii doctor を実行すると詳細を確認できます。", "Run tailii doctor in the host terminal for details.");
}

function HostCard(props: { host?: HostVersions; loading: boolean }) {
  const versions = () => hostRows(props.host);
  const diagnostics = () => props.host?.diagnostics ?? [];
  const failures = () => requiredFailureCount(props.host);
  const hasData = () => versions().length > 0 || diagnostics().length > 0;
  return (
    <Show when={props.host != null || props.loading}>
      <section class="usage-card">
        <div class="usage-line">
          <h3>{props.host && !hasData() ? t("ホスト診断を取得できませんでした", "Could not fetch host diagnostics") : t("ホスト", "Host")}</h3>
          <Show when={hasData()}>
            <span class={failures() > 0 ? "usage-badge health-stamp usage-warning" : diagnostics().length ? "usage-badge health-stamp" : "usage-badge"}>
              {diagnostics().length
                ? failures()
                  ? t(`要確認 ${failures()}件`, `${failures()} ${failures() === 1 ? "issue" : "issues"}`)
                  : t("必須項目OK", "Required OK")
                : t("診断未取得", "No diagnostics")}
            </span>
          </Show>
        </div>
        <Show when={props.host != null} fallback={<LoadingRow />}>
          <For each={versions()}>{(row) => <Line label={row.label} value={row.version} />}</For>
          <Show when={diagnostics().length > 0} fallback={<Caption>{doctorHint()}</Caption>}>
            <div class="usage-subsection">
              <h4>{t("診断", "Diagnostics")}</h4>
              <For each={diagnostics()}>{(check) => (
                <div class="health-check" data-state={check.ok ? "ok" : check.required ? "warning" : undefined}>
                  <p class={check.required && !check.ok ? "usage-warning" : undefined}>
                    {check.label} · {check.ok ? "OK" : check.required ? t("要確認", "Action needed") : t("任意項目", "Optional")}
                  </p>
                  <Caption>{check.detail}</Caption>
                  <Show when={check.remediation}>
                    <p class="usage-caption">{t("ホストでの対処", "Fix on host")}</p>
                    <code class="usage-remediation">{check.remediation}</code>
                  </Show>
                </div>
              )}</For>
            </div>
          </Show>
        </Show>
      </section>
    </Show>
  );
}

export function AccountUsageSheet(props: AccountUsageSheetProps) {
  const [dial, setDial] = createSignal<typeof usageDials[number]["id"]>("all");
  let stack!: HTMLDivElement;
  const selectDial = (next: typeof usageDials[number]["id"]) => {
    if (next === dial()) return;
    setDial(next);
    stack.scrollTop = 0;
  };
  const visible = (id: typeof usageDials[number]["id"]) => dial() === "all" || dial() === id;
  const [manualNotice, setManualNotice] = createSignal<string | undefined>(undefined);
  const [dismissedNotice, setDismissedNotice] = createSignal<string | undefined>(undefined);
  const canCheckUpdate = (agent: CLIUpdateAgent) => props.cliUpdateSupported?.[agent] !== false;
  const loading = (scope: AccountUsageScope) => props.loadingScopes.has(scope);
  const agyAvailable = () => showsAgyCard(props.usage?.agy != null || props.usage?.agyError != null, loading("agy"), props.hostAgyAvailable);
  const specimens = createMemo(() => usageCockpit(props.usage));
  createEffect(() => agyAvailable(), (available) => {
    if (!available && dial() === "agy") selectDial("all");
  });
  const showError = (message: string) => {
    setManualNotice(message);
    stack.scrollTop = 0;
  };
  const automaticNotice = () => {
    if (props.loadingScopes.size > 0) return;
    const messages = [props.usage?.claudeError, props.usage?.codexError];
    if (props.usage?.codex?.monthlyCreditsError) {
      messages.push(`Codex: ${monthlyCreditsErrorText(props.usage.codex.monthlyCreditsError)}`);
    }
    return props.transportError ?? (messages.filter(Boolean).join("\n") || undefined);
  };
  const notice = () => manualNotice() ?? (automaticNotice() !== dismissedNotice() ? automaticNotice() : undefined);
  const refresh = () => {
    setManualNotice(undefined);
    setDismissedNotice(undefined);
    props.onRefresh();
    for (const agent of CLI_AGENTS) {
      if (canCheckUpdate(agent)) props.onCheckCLIUpdate?.(agent);
    }
  };
  const dismiss = () => {
    setManualNotice(undefined);
    setDismissedNotice(automaticNotice());
  };
  const fetched = () => fetchedAtText(props.usage?.fetchedAt);
  return (
    <section class="usage-plane" aria-label={t("使用量・情報", "Usage & Info")}>
      <div class="usage-cockpit" role="group" aria-label={t("定額プランの最大使用率", "Peak plan usage")}>
        <For each={specimenIds}>{(id, index) => {
          const specimen = () => specimens()[index()]!;
          const percent = () => specimen().max;
          return (
            <button type="button" class="usage-specimen" data-sheet-swipe-target="" data-hot={isNearLimit(percent() ?? 0) ? "true" : "false"}
              aria-pressed={dial() === id ? "true" : "false"} disabled={id === "agy" && !agyAvailable()}
              onClick={() => selectDial(dial() === id ? "all" : id)}>
              <strong>{specimen().label}</strong>
              <span class="specimen-plan">{specimen().plan || "—"}</span>
              <span class="specimen-percent">{percent() === undefined ? "—" : percentText(percent()!)}</span>
              <UsageSlits percent={percent() ?? 0} />
            </button>
          );
        }}</For>
      </div>
      <div class="usage-dial" role="group" aria-label={t("使用量・情報の絞り込み", "Filter usage & info")} data-sheet-no-swipe="">
        <For each={usageDials}>{(tab) => (
          <Show when={tab.id !== "agy" || agyAvailable()}>
            <button type="button" aria-pressed={dial() === tab.id ? "true" : "false"} onClick={() => selectDial(tab.id)}>{tab.label}</button>
          </Show>
        )}</For>
      </div>
      <div class="usage-stack" ref={stack}>
        <Show when={notice()}>{(message) => (
          <div class="usage-notice" role="alert">
            <div class="usage-line">
              <strong>{t("使用量の取得エラー", "Usage fetch error")}</strong>
              <button type="button" class="action-button" onClick={dismiss} aria-label={t("使用量の取得エラーを閉じる", "Dismiss usage fetch error")}>{t("閉じる", "Close")}</button>
            </div>
            <For each={message().split("\n")}>{(line) => <p>{line}</p>}</For>
          </div>
        )}</Show>
        <Show when={visible("claude")}>
          <AgentCard title="Claude" claude={props.usage?.claude} loading={loading("claude")}
          plan={claudePlanLabel(props.usage?.claude?.plan, props.usage?.claude?.rateLimitTier)}
          account={props.usage?.claude?.account} error={props.usage?.claudeError ?? props.transportError} showError={showError} />
        </Show>
        <Show when={visible("codex")}>
          <AgentCard title="Codex" codex={props.usage?.codex} loading={loading("codex")}
          plan={codexPlanLabel(props.usage?.codex?.planType)} account={props.usage?.codex?.account}
          error={props.usage?.codexError ?? props.transportError} showError={showError} />
        </Show>
        <Show when={visible("agy")}>
          <AgyCard agy={props.usage?.agy} error={props.usage?.agyError} loading={loading("agy")} available={props.hostAgyAvailable} />
        </Show>
        <Show when={visible("api")}>
          <ApiCreditsCard />
          <ApiUsageCard provider="openai" api={props.usage?.openaiApi} error={props.usage?.openaiApiError} />
          <ApiUsageCard provider="claude" api={props.usage?.claudeApi} error={props.usage?.claudeApiError} />
        </Show>
        <Show when={visible("updates")}>
          <Show when={dial() === "updates" && !CLI_AGENTS.some((agent) =>
            props.cliUpdates?.[agent] || props.cliUpdatePending?.has(agent) || (canCheckUpdate(agent) && props.onCheckCLIUpdate))}>
            <p class="empty-state">{t("更新情報は取得できません", "Update info unavailable")}</p>
          </Show>
          <For each={CLI_AGENTS}>{(agent) => <CLIUpdateCard agent={agent} info={props.cliUpdates?.[agent]}
          busy={props.cliUpdatePending?.has(agent) ?? false} connected={props.isConnected}
          onCheck={canCheckUpdate(agent) && props.onCheckCLIUpdate ? () => props.onCheckCLIUpdate?.(agent) : undefined}
          onApply={canCheckUpdate(agent) && props.onApplyCLIUpdate ? (version) => props.onApplyCLIUpdate?.(agent, version) : undefined} />}</For>
        </Show>
        <Show when={visible("host")}>
          <HostCard host={props.usage?.host} loading={loading("host")} />
          <Show when={dial() === "host" && !props.usage?.host && !loading("host")}>
            <p class="empty-state">{t("ホスト情報は未取得です", "Host info unavailable")}</p>
          </Show>
        </Show>
      </div>
      <footer class="usage-line usage-footer">
        <span class="muted usage-caption">
          <Show when={fetched()}>{(time) => <span class="mono">{t(`更新 ${time()}`, `Updated ${time()}`)}</span>}</Show>
          <span>{t("アカウント全体／ホスト情報", "Account & host info")}{props.loadingScopes.size > 0 ? t(" · 更新中…", " · Updating…") : ""}</span>
        </span>
        <button type="button" class="action-button" onClick={refresh}
          disabled={!props.isConnected || props.loadingScopes.size > 0} aria-label={t("使用量と情報を更新", "Refresh usage and info")}>{t("更新", "Refresh")}</button>
      </footer>
    </section>
  );
}
