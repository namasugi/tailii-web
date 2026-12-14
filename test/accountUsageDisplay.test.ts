import { describe, expect, it } from "vitest";
import type { AccountUsageResponse } from "../src/protocol/messages";
import {
  NEAR_LIMIT_THRESHOLD, accountText, agyGroupRows, agyGroupTitle, apiCostText, apiCostTitle, apiUsageErrorText,
  clampPercent, claudeMoneyText, claudePlanLabel, claudeRows, codexLimitResetExpiryLines, codexPlanLabel,
  codexRows, creditBalanceText, fetchedAtText, hostRows, isNearLimit, limitResetExpiryText, limitResetRows,
  mergeAccountUsageResponse, monthlyCreditsErrorText, monthlyCreditsTitle, percentText, requiredFailureCount,
  resetText, showsAgyCard, staleText,
} from "../src/domain/accountUsageDisplay";

const now = new Date("2026-11-30T23:59:00Z");
const response = (fields: Partial<AccountUsageResponse> = {}): AccountUsageResponse => ({
  type: "account_usage_response", v: 2, id: "demo", ...fields,
});

describe("使用量の表示", () => {
  it("ゲージを範囲内に収め、90%で警告する", () => {
    expect(NEAR_LIMIT_THRESHOLD).toBe(90);
    for (const unavailable of [NaN, Infinity, -Infinity]) expect(clampPercent(unavailable)).toBe(0);
    expect(clampPercent(42.49)).toBe(42);
    expect(clampPercent(42.5)).toBe(43);
    expect(percentText(-1)).toBe("0%");
    expect(percentText(105)).toBe("100%");
    expect(isNearLimit(89)).toBe(false);
    expect(isNearLimit(90)).toBe(true);
  });

  it("使用率がある枠だけを決まった順に出す", () => {
    expect(claudeRows({ premiumPercent: 5, sevenDayPercent: 40, fiveHourPercent: 0 })).toEqual([
      { label: "5時間", percent: 0 }, { label: "1週間", percent: 40 }, { label: "1週間（上位モデル）", percent: 5 },
    ]);
    expect(codexRows({ weeklyPercent: 10, weeklyResetsAt: now.toISOString() })).toEqual([
      { label: "1週間", percent: 10, resetsAt: now.toISOString() },
    ]);
    expect(agyGroupRows({ id: "gemini", name: "モデル" })).toEqual([]);
  });

  it("端末の暦日を使い、不明な日時は省く", () => {
    expect(resetText("2026-12-01T01:00:00.999Z", now, "Asia/Tokyo")).toBe("リセット 10:00");
    expect(resetText("2026-12-01T01:00:00Z", now, "UTC")).toBe("リセット 12/1 01:00");
    expect(resetText("2026-11-30", now, "UTC")).toBeNull();
    expect(resetText("2026-02-30T10:00:00Z", now, "UTC")).toBeNull();
    expect(fetchedAtText("2026-12-01T00:05:00Z", "UTC")).toBe("00:05");
    expect(limitResetExpiryText("2026-12-01T00:05:00Z", true, "UTC")).toBe("2026/12/1 00:05 まで");
    expect(staleText({ reason: "rate_limited", fetchedAt: "2026-11-30T22:05:00Z", retryAt: "2026-12-01T01:00:00Z" }, now, "UTC"))
      .toBe("問い合わせが多すぎるため最新を取得できません。22:05 時点の値を表示しています。12/1 01:00 以降に更新すると取り直せます。");
  });

  it("プランとグループ名を整え、マスク済みのアカウントをそのまま使う", () => {
    expect(claudePlanLabel(" Max ", "DEFAULT_CLAUDE_MAX_20x")).toBe("Ultra");
    expect(claudePlanLabel("max", "default_claude_max_5x")).toBe("Max");
    expect(claudePlanLabel("new_tier")).toBe("New_tier");
    expect(codexPlanLabel("PRO")).toBe("Pro (More)");
    expect(codexPlanLabel("ent26")).toBe("Enterprise");
    expect(codexPlanLabel("prolite")).toBe("Pro");
    expect(codexPlanLabel("promax")).toBe("Pro (Max)");
    expect(codexPlanLabel("sci_plus")).toBe("Academic Researchers Plus");
    expect(codexPlanLabel("constructor")).toBe("Constructor");
    expect(accountText(" a***@example.invalid ")).toBe(" a***@example.invalid ");
    expect(accountText("  ")).toBeUndefined();
    expect(agyGroupTitle({ id: "third_party", name: "提供元" })).toBe("Claude と GPT");
    expect(agyGroupTitle({ id: "future", name: "今後のモデル" })).toBe("今後のモデル");
    expect(showsAgyCard(true, false)).toBe(true);
    expect(showsAgyCard(true, true, false)).toBe(false);
    expect(showsAgyCard(false, true, true)).toBe(true);
    expect(showsAgyCard(false, true)).toBe(false);
  });

  it("リセット権の期限と利用可否を反映しながら種類ごとに合算する", () => {
    const cutoff = "2026-12-10T01:00:00Z";
    const result = limitResetRows([
      { kind: "fable", remaining: 99, expiresAt: now.toISOString() },
      { kind: "session", remaining: 2, expiresAt: "2026-12-11T01:00:00Z", usableNow: false },
      { kind: "future", remaining: 1, expiresAt: "unknown", usableNow: false },
      { kind: "session", remaining: 1, expiresAt: cutoff },
      { kind: "full", remaining: 0 },
    ], now);
    expect(result).toEqual([
      { kind: "session", label: "5時間枠リセット", effect: "5時間枠を戻す（週間枠には数える）", remaining: 3,
        earliestExpiresAt: cutoff, usableNow: true, commandArgument: "5-hour" },
      { kind: "future", label: "利用枠リセット", remaining: 1, usableNow: false },
    ]);
    expect(codexLimitResetExpiryLines({ rateLimitResetCreditsAvailable: 3, rateLimitResetCreditExpiries: [cutoff, null, "unknown"] }, "UTC"))
      .toEqual(["2026/12/10 01:00 まで", "期限なし"]);
  });

  it("小数の精度を保ち、取得していない金額を0にしない", () => {
    expect(creditBalanceText({ balance: "-9007199254740993.1250" })).toBe("-9,007,199,254,740,993.1250 クレジット");
    expect(creditBalanceText({ balance: "1e3", hasCredits: true })).toBe("利用可能（残高不明）");
    expect(creditBalanceText({ unlimited: true })).toBe("無制限");
    expect(creditBalanceText({ hasCredits: false })).toBe("なし");
    expect(creditBalanceText({ balance: "0" })).toBe("0 クレジット");
    expect(claudeMoneyText("900719925474099312345.678", "USD", 2)).toBe("USD 9,007,199,254,740,993,123.45678");
    expect(claudeMoneyText("1e-7", "USD", 2)).toBe("USD 0.000000001");
    expect(claudeMoneyText("0", "KWD", 3)).toBe("KWD 0.000");
    expect(claudeMoneyText("1234", "JPY", 0)).toBe("JPY 1,234");
    expect(claudeMoneyText("1e-37", "USD", 2)).toBe("未取得");
    expect(claudeMoneyText("1e99999999999999", "USD", 2)).toBe("未取得");
    expect(claudeMoneyText("42", undefined, 2)).toBe("未取得");
    expect(claudeMoneyText("42\n", "USD", 2)).toBe("未取得");
    expect(claudeMoneyText("42", "USD\n", 2)).toBe("未取得");
  });

  it("前月の額を今月と呼ばず、エラー理由を表示する", () => {
    const fetchedAt = now.toISOString();
    const api = { month: "2026-11", fetchedAt, currency: "USD", cost: "1234.5678" };
    expect(apiCostText(api)).toBe("USD 1,234.5678");
    expect(apiCostText({ ...api, currency: "EUR" })).toBe("未取得");
    expect(apiCostTitle(api, now)).toBe("今月のAPI利用額");
    expect(apiCostTitle(api, new Date("2026-12-01T00:00:00Z"))).toBe("2026-11のAPI利用額");
    expect(monthlyCreditsTitle({ month: api.month, fetchedAt, credits: "0" }, new Date("2026-12-01T00:00:00Z"))).toBe("2026-11の消費");
    expect(monthlyCreditsErrorText("account_mismatch")).toContain("照合できませんでした");
    expect(apiUsageErrorText("admin_key_required")).toContain("管理APIキーが必要です");
  });

  it("ホストの版を決まった順に並べ、必須失敗だけ数える", () => {
    const host = { hostVersion: "1.0.0", claudeCliVersion: "  ", codexCliVersion: "0.1.0",
      diagnostics: [
        { id: "a", label: "必須", required: true, ok: false, detail: "取得失敗" },
        { id: "b", label: "任意", required: false, ok: false, detail: "未導入" },
      ] };
    expect(hostRows(host)).toEqual([{ label: "Tailii host", version: "1.0.0" }, { label: "Codex CLI", version: "0.1.0" }]);
    expect(requiredFailureCount(host)).toBe(1);
  });
});

describe("取得元ごとの応答の適用", () => {
  it("待機中の値を残し、成功した値の最も古い取得時刻を保つ", () => {
    const t0 = "2026-11-30T00:00:00Z";
    const t1 = "2026-11-30T00:00:00.150Z";
    const t2 = "2026-11-30T00:00:01Z";
    const cached = mergeAccountUsageResponse(undefined, response({ claude: { fiveHourPercent: 0 }, fetchedAt: t0 }));
    const initial = mergeAccountUsageResponse(cached, response({
      pending: ["claude", "api"], claude: { fiveHourPercent: 99 }, codex: { weeklyPercent: 40 }, fetchedAt: t1,
    }));
    expect(initial.claude).toEqual(cached.claude);
    expect(initial.fetchedAt).toBe(t0);
    const api = mergeAccountUsageResponse(initial, response({
      scope: "api", openaiApi: { month: "2026-11", currency: "USD", cost: "1", fetchedAt: t2 },
      claudeApiError: "key_required", fetchedAt: t2,
    }), "api");
    expect(api.pending).toEqual(["claude"]);
    expect(api.claudeApiError).toBe("key_required");
    expect(api.openaiApi?.cost).toBe("1");
    const claude = mergeAccountUsageResponse(api, response({ scope: "claude", claudeError: "取得に失敗しました。" }), "claude");
    expect(claude.claude).toBeUndefined();
    expect(claude.pending).toBeUndefined();
    expect(claude.fetchedAt).toBe(t1);
    expect(claude.codex?.weeklyPercent).toBe(40);
  });

  it("新旧ホストの限定応答を扱い、対象外の値では上書きしない", () => {
    const cached = mergeAccountUsageResponse(undefined, response({ agy: { groups: [] }, host: { hostVersion: "1.0" } }));
    expect(mergeAccountUsageResponse(cached, response({ scope: "host", host: { hostVersion: "9.9" } }), "agy")).toBe(cached);
    expect(mergeAccountUsageResponse(cached, response({ scope: "agy" }), "agy").agy).toBeUndefined();
    expect(mergeAccountUsageResponse(cached, response({ agyError: "取得に失敗しました。" }), "agy").agyError).toBe("取得に失敗しました。");
  });
});
