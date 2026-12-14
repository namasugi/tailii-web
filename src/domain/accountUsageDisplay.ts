import { t } from "../i18n/locale";
import {
  ACCOUNT_USAGE_SCOPES,
  type AccountUsageResponse,
  type AccountUsageScope,
  type AgyUsageGroup,
  type ClaudeAccountUsage,
  type ClaudeLimitReset,
  type ClaudeUsageStale,
  type CodexAccountUsage,
  type CodexCredits,
  type CodexMonthlyCredits,
  type HostVersions,
  type OpenAIApiUsage,
} from "../protocol/messages";

export interface AccountUsageRow {
  label: string;
  percent: number;
  resetsAt?: string;
}

export interface LimitResetRow {
  kind: string;
  label: string;
  effect?: string;
  remaining: number;
  earliestExpiresAt?: string;
  usableNow: boolean;
  commandArgument?: string;
}

export const NEAR_LIMIT_THRESHOLD = 90;

export function clampPercent(percent: number): number {
  return !Number.isFinite(percent) ? 0 : Math.round(Math.min(Math.max(percent, 0), 100));
}

export function percentText(percent: number): string {
  return `${clampPercent(percent)}%`;
}

export function isNearLimit(percent: number): boolean {
  return clampPercent(percent) >= NEAR_LIMIT_THRESHOLD;
}

function parseISO8601(iso?: string | null): Date | undefined {
  if (typeof iso !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/.test(iso)) return;
  // 月末を超えた日付を翌月へ繰り越さず、暦日を先に確かめる。
  const calendarDate = new Date(iso.slice(0, 10));
  if (!Number.isFinite(calendarDate.getTime()) || calendarDate.toISOString().slice(0, 10) !== iso.slice(0, 10)
    || Number(iso.slice(11, 13)) > 23) return;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function dateParts(date: Date, timeZone?: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "numeric", day: "numeric",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(date);
  const { year = "", month, day, hour, minute } = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return { year, day: `${month}/${day}`, time: `${hour}:${minute}` };
}

function relativeClock(iso: string | undefined | null, now: Date, timeZone?: string): string | undefined {
  const date = parseISO8601(iso);
  if (!date) return;
  const parts = dateParts(date, timeZone);
  const today = dateParts(now, timeZone);
  return parts.year === today.year && parts.day === today.day ? parts.time : `${parts.day} ${parts.time}`;
}

export function resetText(iso?: string | null, now = new Date(), timeZone?: string): string | null {
  const clock = relativeClock(iso, now, timeZone);
  return clock ? t(`リセット ${clock}`, `Resets ${clock}`) : null;
}

export function fetchedAtText(iso?: string | null, timeZone?: string): string | undefined {
  const date = parseISO8601(iso);
  return date ? dateParts(date, timeZone).time : undefined;
}

export function planLabel(raw?: string | null): string | undefined {
  const [first, ...rest] = Array.from(raw?.trim() ?? "");
  return first ? first.toUpperCase() + rest.join("") : undefined;
}

const codexPlanNames = new Map([
  ["free", "Free"], ["go", "Go"], ["plus", "Plus"], ["pro", "Pro (More)"],
  ["prolite", "Pro"], ["promax", "Pro (Max)"], ["team", "Team"], ["business", "Business"],
  ["self_serve_business_prolite", "Business"], ["self_serve_business_usage_based", "Business"],
  ["enterprise", "Enterprise"], ["ent26", "Enterprise"],
  ["enterprise_cbp_automation", "Enterprise (Automation)"], ["enterprise_cbp_usage_based", "Enterprise"],
  ["edu", "Edu"], ["edu_plus", "Edu Plus"], ["edu_pro", "Edu Pro"], ["education", "Edu"],
  ["sci", "Academic Researchers"], ["sci_plus", "Academic Researchers Plus"], ["hc", "Enterprise"],
]);

export function codexPlanLabel(raw?: string | null): string | undefined {
  return codexPlanNames.get(raw?.trim().toLowerCase() ?? "") ?? planLabel(raw);
}

const claudePlanNames = new Map([
  ["max", "Max"], ["ultra", "Ultra"], ["pro", "Pro"], ["team", "Team"],
  ["enterprise", "Enterprise"], ["free", "Free"],
]);

export function claudePlanLabel(subscriptionType?: string | null, rateLimitTier?: string | null): string | undefined {
  const plan = subscriptionType?.trim().toLowerCase() ?? "";
  if (plan === "max" && rateLimitTier?.toLowerCase().includes("_20x")) return "Ultra";
  return claudePlanNames.get(plan) ?? planLabel(subscriptionType);
}

export function accountText(masked?: string | null): string | undefined {
  return masked?.trim() ? masked : undefined;
}

export function agyPlanLabel(plan?: string | null): string | undefined {
  return plan?.trim() ? plan : undefined;
}

export function agyGroupTitle(group: AgyUsageGroup): string {
  if (group.id === "gemini") return "Gemini";
  if (group.id === "third_party") return t("Claude と GPT", "Claude & GPT");
  return group.name;
}

export function showsAgyCard(hasValue: boolean, isLoading: boolean, hostAgyAvailable?: boolean | null): boolean {
  return hasValue ? hostAgyAvailable !== false : isLoading && hostAgyAvailable === true;
}

function windowRows(windows: readonly [string, number | undefined, string | undefined][]): AccountUsageRow[] {
  return windows.flatMap(([label, percent, resetsAt]) =>
    percent == null ? [] : [{ label, percent, ...(resetsAt == null ? {} : { resetsAt }) }],
  );
}

export function claudeRows(usage: ClaudeAccountUsage): AccountUsageRow[] {
  return windowRows([
    [t("5時間", "5 hours"), usage.fiveHourPercent, usage.fiveHourResetsAt],
    [t("1週間", "1 week"), usage.sevenDayPercent, usage.sevenDayResetsAt],
    [t("1週間（上位モデル）", "1 week (top models)"), usage.premiumPercent, usage.premiumResetsAt],
  ]);
}

export function codexRows(usage: CodexAccountUsage): AccountUsageRow[] {
  return windowRows([
    [t("5時間", "5 hours"), usage.fiveHourPercent, usage.fiveHourResetsAt],
    [t("1週間", "1 week"), usage.weeklyPercent, usage.weeklyResetsAt],
  ]);
}

export function agyGroupRows(group: AgyUsageGroup): AccountUsageRow[] {
  return codexRows(group);
}

function resetKindMeta(kind: string): Pick<LimitResetRow, "label" | "effect" | "commandArgument"> {
  switch (kind) {
    case "fable":
      return {
        label: t("Fableリセット", "Fable reset"),
        effect: t("Fableで使った分を週間枠へ戻す", "Return Fable usage to your weekly limit"),
        commandArgument: "fable",
      };
    case "session":
      return {
        label: t("5時間枠リセット", "5-hour limit reset"),
        effect: t("5時間枠を戻す（週間枠には数える）", "Reset 5-hour limit (still counts toward weekly limit)"),
        commandArgument: "5-hour",
      };
    case "weekly":
      return {
        label: t("週間枠リセット", "Weekly limit reset"),
        effect: t("週間枠を戻す", "Reset weekly limit"),
        commandArgument: "weekly",
      };
    case "full":
      return {
        label: t("全枠リセット", "Full limit reset"),
        effect: t("5時間枠と週間枠を戻す", "Reset both 5-hour and weekly limits"),
        commandArgument: "full",
      };
    default:
      return { label: t("利用枠リセット", "Limit reset") };
  }
}

export function limitResetRows(resets: readonly ClaudeLimitReset[], now = new Date()): LimitResetRow[] {
  const grouped = new Map<string, LimitResetRow>();
  for (const { kind, remaining, expiresAt, usableNow } of resets) {
    if (!(remaining > 0)) continue;
    const expiry = parseISO8601(expiresAt);
    if (expiry && expiry <= now) continue;
    let row = grouped.get(kind);
    if (!row) {
      row = { kind, ...resetKindMeta(kind), remaining: 0, usableNow: false };
      grouped.set(kind, row);
    }
    row.remaining += remaining;
    row.usableNow ||= usableNow !== false;
    const earliest = parseISO8601(row.earliestExpiresAt);
    if (expiresAt && expiry && (!earliest || expiry < earliest)) row.earliestExpiresAt = expiresAt;
  }
  return [...grouped.values()];
}

export function staleText(stale: ClaudeUsageStale, now = new Date(), timeZone?: string): string {
  const base = stale.reason === "rate_limited"
    ? t("問い合わせが多すぎるため最新を取得できません。", "Unable to fetch the latest data due to rate limiting.")
    : t("最新を取得できませんでした。", "Could not fetch the latest data.");
  const fetched = relativeClock(stale.fetchedAt, now, timeZone);
  const retry = relativeClock(stale.retryAt, now, timeZone);
  const fetchedPart = fetched
    ? t(`${fetched} 時点の値を表示しています。`, ` Showing values from ${fetched}.`)
    : t("前回の値を表示しています。", " Showing previously fetched values.");
  const retryPart = retry
    ? t(`${retry} 以降に更新すると取り直せます。`, ` Try refreshing again after ${retry}.`)
    : "";
  return base + fetchedPart + retryPart;
}

export function limitResetExpiryText(iso?: string | null, includeTime = false, timeZone?: string): string | undefined {
  const date = parseISO8601(iso);
  if (!date) return;
  const { year, day, time } = dateParts(date, timeZone);
  const formatted = `${year.padStart(4, "0")}/${day}${includeTime ? ` ${time}` : ""}`;
  return t(`${formatted} まで`, `Until ${formatted}`);
}

export function codexLimitResetExpiryLines(usage: CodexAccountUsage, timeZone?: string): string[] {
  if (!(usage.rateLimitResetCreditsAvailable && usage.rateLimitResetCreditsAvailable > 0)) return [];
  return (usage.rateLimitResetCreditExpiries ?? []).flatMap((iso) => {
    const text = iso === null ? t("期限なし", "No expiration") : limitResetExpiryText(iso, true, timeZone);
    return text ? [text] : [];
  });
}

function groupDigits(whole: string): string {
  return whole.replace(/\B(?=(?:\d{3})+$)/g, ",");
}

export function creditBalanceText(credits?: CodexCredits | null): string {
  if (credits?.unlimited === true) return t("無制限", "Unlimited");
  const balance = typeof credits?.balance === "string" ? credits.balance.trim() : undefined;
  if (balance && balance.length <= 64 && /^-?\d+(?:\.\d+)?$/.test(balance)) {
    const [whole = "", fraction] = balance.split(".");
    const num = `${groupDigits(whole)}${fraction === undefined ? "" : `.${fraction}`}`;
    return t(`${num} クレジット`, `${num} credits`);
  }
  if (credits?.hasCredits === false) return t("なし", "None");
  if (credits?.hasCredits === true) return t("利用可能（残高不明）", "Available (balance unknown)");
  return t("未取得", "Unavailable");
}

export function monthlyCreditsTitle(monthly?: CodexMonthlyCredits | null, now = new Date()): string {
  return monthly && monthly.month !== now.toISOString().slice(0, 7)
    ? t(`${monthly.month}の消費`, `Usage for ${monthly.month}`)
    : t("今月の消費", "This month's usage");
}

export function monthlyCreditsErrorText(code?: string | null): string {
  switch (code) {
    case "login_required":
      return t("月間消費の取得にCodexのログイン情報が必要です。", "Codex login credentials are required to fetch monthly usage.");
    case "account_mismatch":
      return t("月間消費と使用枠のアカウントを照合できませんでした。", "Could not match the monthly usage account with your plan usage account.");
    default:
      return t("月間消費を取得できませんでした。更新して再度お試しください。", "Could not fetch monthly usage. Please refresh and try again.");
  }
}

function moneyText(raw: string | undefined | null, currency: string | undefined | null, scale: number, minFraction: number): string {
  const unavailable = t("未取得", "Unavailable");
  if (!raw || raw.length > 64 || !currency || (currency.length !== 3 || !/^[A-Z]{3}$/.test(currency))) return unavailable;
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(raw);
  if (!match || match[0] !== raw) return unavailable;
  const [, sign, whole = "", fraction = "", exponent = "0"] = match;
  const significant = (whole + fraction).replace(/^0+/, "");
  const digits = significant.replace(/0+$/, "");
  const power = Number(exponent) - scale - fraction.length + significant.length - digits.length;
  // 金額の指数を先に制限し、小数点の移動に必要な桁だけを文字列で組み立てる。
  if (!Number.isSafeInteger(power) || power + digits.length > 166 || (digits && power < -38)) return unavailable;
  if (!digits) return `${currency} 0${minFraction ? `.${"0".repeat(minFraction)}` : ""}`;
  const expanded = power >= 0 ? digits + "0".repeat(power) : digits.padStart(1 - power, "0");
  const integer = power >= 0 ? expanded : expanded.slice(0, power);
  const decimals = (power >= 0 ? "" : expanded.slice(power)).padEnd(minFraction, "0");
  return `${currency} ${sign}${groupDigits(integer)}${decimals ? `.${decimals}` : ""}`;
}

export function claudeMoneyText(raw?: string | null, currency?: string | null, decimalPlaces?: number | null): string {
  if (decimalPlaces == null || !Number.isInteger(decimalPlaces) || decimalPlaces < 0 || decimalPlaces > 8) return t("未取得", "Unavailable");
  return moneyText(raw, currency, decimalPlaces, decimalPlaces);
}

export function apiCostText(usage: OpenAIApiUsage): string {
  return usage.currency === "USD" ? moneyText(usage.cost, usage.currency, 0, 2) : t("未取得", "Unavailable");
}

export function apiCostTitle(usage: OpenAIApiUsage, now = new Date()): string {
  return usage.month === now.toISOString().slice(0, 7)
    ? t("今月のAPI利用額", "This month's API spend")
    : t(`${usage.month}のAPI利用額`, `API spend for ${usage.month}`);
}

export function apiUsageErrorText(error?: string | null): string {
  switch (error) {
    case "settings_unavailable":
      return t(
        "APIキーの取得元を読み込めませんでした。設定で確認してください。定額プランの利用枠は別に取得しています。",
        "Could not load the API key source. Please check Settings. Subscription plan limits are fetched separately.",
      );
    case "settings_unsupported":
      return t(
        "APIキーの取得元に対応するホストへ更新してください。定額プランの利用枠は別に取得しています。",
        "Please update your host to support API key sources. Subscription plan limits are fetched separately.",
      );
    case "key_required":
      return t("会話一覧の設定で管理APIキーを指定してください。", "Specify an Admin API key in the session list settings.");
    case "admin_key_required":
      return t(
        "API利用額の照会には管理APIキーが必要です。通常のAPIキーでは取得できません。",
        "An Admin API key is required to check API spend. Standard API keys cannot retrieve this data.",
      );
    case "login_required":
      return t(
        "登録済みの管理APIキーが無効です。会話一覧の設定またはホスト側のキーを確認してください。",
        "The configured Admin API key is invalid. Check the session list settings or the key on the host.",
      );
    default:
      return t("API利用額を取得できませんでした。更新して再度お試しください。", "Could not fetch API spend. Please refresh and try again.");
  }
}

export function hostRows(host?: HostVersions | null): { label: string; version: string }[] {
  return ([
    ["Tailii host", host?.hostVersion],
    ["Claude Code", host?.claudeCliVersion],
    ["Codex CLI", host?.codexCliVersion],
  ] as const).flatMap(([label, version]) => version?.trim() ? [{ label, version }] : []);
}

export function requiredFailureCount(host?: HostVersions | null): number {
  return host?.diagnostics?.filter((check) => check.required && !check.ok).length ?? 0;
}

const scopeFields = {
  claude: ["claude", "claudeError"],
  codex: ["codex", "codexError"],
  agy: ["agy", "agyError"],
  host: ["host"],
  api: ["openaiApi", "openaiApiError", "claudeApi", "claudeApiError"],
} as const;

function hasValue(usage: AccountUsageResponse, scope: AccountUsageScope): boolean {
  return scope === "api" ? usage.openaiApi != null || usage.claudeApi != null : usage[scope] != null;
}

export interface MergedAccountUsage extends AccountUsageResponse {
  fetchedAtByScope?: Partial<Record<AccountUsageScope, string>>;
}

export function mergeAccountUsageResponse(
  previous: MergedAccountUsage | undefined,
  incoming: AccountUsageResponse,
  requestedScope?: AccountUsageScope,
): MergedAccountUsage {
  const scope = requestedScope ?? incoming.scope;
  const applied = scope
    ? [scope].filter((part) => incoming.scope === part || scopeFields[part].some((key) => incoming[key] != null))
    : ACCOUNT_USAGE_SCOPES.filter((part) => !incoming.pending?.includes(part));
  if (scope && !applied.length && previous) return previous;

  const result: MergedAccountUsage = { type: incoming.type, v: incoming.v, id: incoming.id };
  const pending = scope ? previous?.pending?.filter((part) => part !== scope) : incoming.pending;
  if (pending?.length) result.pending = pending;
  const timestamps: Partial<Record<AccountUsageScope, string>> = {};
  let oldest: { iso: string; date: Date } | undefined;
  for (const part of ACCOUNT_USAGE_SCOPES) {
    const replace = applied.includes(part);
    const source = replace ? incoming : previous;
    if (!source) continue;
    for (const key of scopeFields[part]) {
      if (source[key] != null) Object.assign(result, { [key]: source[key] });
    }
    if (!hasValue(source, part)) continue;
    const iso = replace ? incoming.fetchedAt : previous?.fetchedAtByScope ? previous.fetchedAtByScope[part] : previous?.fetchedAt;
    const date = parseISO8601(iso);
    if (!iso || !date) continue;
    timestamps[part] = iso;
    if (!oldest || date < oldest.date) oldest = { iso, date };
  }
  result.fetchedAtByScope = timestamps;
  if (oldest) result.fetchedAt = oldest.iso;
  return result;
}

function maxRowPercent(rows: AccountUsageRow[]) {
  return rows.length ? Math.max(...rows.map((row) => clampPercent(row.percent))) : undefined;
}

export function usageCockpit(usage?: AccountUsageResponse) {
  return [
    { id: "claude", label: "CLAUDE", plan: claudePlanLabel(usage?.claude?.plan, usage?.claude?.rateLimitTier), max: maxRowPercent(usage?.claude ? claudeRows(usage.claude) : []) },
    { id: "codex", label: "CODEX", plan: codexPlanLabel(usage?.codex?.planType), max: maxRowPercent(usage?.codex ? codexRows(usage.codex) : []) },
    { id: "agy", label: "AGY", plan: agyPlanLabel(usage?.agy?.plan), max: maxRowPercent(usage?.agy?.groups.flatMap(agyGroupRows) ?? []) },
  ] as const;
}
