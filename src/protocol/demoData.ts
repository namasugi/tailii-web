import { t } from "../i18n/locale";
import type {
  AccountUsageResponse, ChannelHello, ClaudeSessionInfo, CodexUpdateInfo, ControlMessage,
  HostNotice, MessageOf, SessionInfo, TailiiBotNotice,
} from "./messages";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const demoConfirmations = {
  approval: {
    type: "remote_pending", v: 2, id: "demo-approval", session: "demo-export-live", kind: "approval",
    get tool() { return t("実行", "Run"); },
    get summary() { return t("書き出しをテストしますか？", "Test the export?"); },
  },
  question: {
    type: "remote_pending", v: 2, id: "demo-question", session: "demo-audio-live", kind: "question",
    get summary() { return t("一覧は作成順と名前順のどちらにしますか？", "Sort the list by creation date or by name?"); },
  },
} satisfies Record<"approval" | "question", MessageOf<"remote_pending">>;

export function createDemoData(now = Date.now()) {
  const at = (offset: number) => new Date(now + offset).toISOString();
  const sessionAt = (offset: number) => Math.floor((now + offset) / 1_000);
  const month = at(0).slice(0, 7);
  const hello: ChannelHello = {
    type: "channel_hello", v: 2, maxVersion: 2, serverVersion: "2.0.0",
    hostName: t("デモホスト", "Demo Host"), agyAvailable: true, codexUpdate: 1, claudeUpdate: 1, tailiiBots: true,
  };
  const claudeSessions: ClaudeSessionInfo[] = [
    { sessionId: "demo-map", cwd: "/demo/town-map", title: t("街歩き地図の表示を整える", "Refine walking map layout"),
      liveSessionName: "demo-map-live", hasProviderTitle: true, updatedAt: sessionAt(-(2 * MINUTE)),
      lastMessage: t("地図の凡例とスポット名を小画面で確認しています。", "Checking map legend and spot names on small screens.") },
    { sessionId: "demo-export", cwd: "/demo/town-map", title: t("地図データの書き出しを確認", "Check map data export"),
      agent: "codex", liveSessionName: "demo-export-live", hasProviderTitle: true, updatedAt: sessionAt(-(12 * MINUTE)),
      lastMessage: t("空のコレクションも書き出せるようにしました。", "Enabled exporting empty collections as well.") },
    { sessionId: "demo-audio", cwd: "/demo/audio-tool", title: t("音声サンプルの一覧を見直す", "Review audio sample list"),
      agent: "agy", liveSessionName: "demo-audio-live", hasProviderTitle: true, updatedAt: sessionAt(-(26 * MINUTE)),
      lastMessage: t("サンプル名と再生時間を並べました。", "Arranged sample names alongside durations.") },
    { sessionId: "demo-search", cwd: "/demo/notes", title: t("ノート検索の候補を追加", "Add note search suggestions"),
      executionRoute: "api", liveSessionName: "demo-search-live", hasProviderTitle: true, updatedAt: sessionAt(-(HOUR)),
      lastMessage: t("部分一致の候補を表示できるようになりました。", "Partial-match suggestions are now displayed.") },
    { sessionId: "demo-test", cwd: "/demo/town-map", title: t("地図の境界ケースをテスト", "Test map edge cases"),
      agent: "codex", hasProviderTitle: true, updatedAt: sessionAt(-(2 * HOUR)),
      lastMessage: t("空の地図と境界座標のテストが通りました。", "Tests for empty maps and boundary coordinates passed.") },
    { sessionId: "demo-worktree", cwd: "/demo/town-map/.claude/worktrees/map-legend", title: t("凡例の配色を確認", "Review legend color scheme"),
      hasProviderTitle: true, updatedAt: sessionAt(-(DAY)), lastMessage: t("明暗2種類の凡例を比較しました。", "Compared light and dark legend palettes.") },
    { sessionId: "demo-import", cwd: "/demo/notes", title: t("ノートのサンプルを取り込む", "Import sample notes"),
      hasProviderTitle: true, updatedAt: sessionAt(-(2 * DAY)), lastMessage: t("重複した見出しの扱いを揃えました。", "Aligned handling of duplicate headings.") },
  ];
  const sessions: SessionInfo[] = claudeSessions.flatMap((item) => item.liveSessionName ? [{
    name: item.liveSessionName, cwd: item.cwd, alive: true, providerSessionId: item.sessionId,
    ...(item.agent ? { agent: item.agent } : {}),
    ...(item.executionRoute ? { executionRoute: item.executionRoute } : {}),
  }] : []);
  const activity: ControlMessage[] = [
    { type: "session_processing_state", v: 2, session: "demo-map-live", active: true },
    { type: "pane_preview", v: 2, session: "demo-map-live", seq: 1, active: true,
      text: t(
        "✳ 凡例のラベルを調整中… (18s · esc to interrupt)\n  ⎿ ラベルの折り返しを確認\n────────────────\n❯\n⏵⏵ esc to interrupt",
        "✳ Adjusting legend labels… (18s · esc to interrupt)\n  ⎿ Checking label wrapping\n────────────────\n❯\n⏵⏵ esc to interrupt",
      ) },
    { type: "pane_preview", v: 2, session: "demo-export-live", seq: 1, active: true, mode: "codex_terminal",
      text: t(
        "• Working (8s • esc to interrupt)\n  └ JSON 書き出しを確認\n\n› Follow up\n  gpt-6 · context left: 92%",
        "• Working (8s • esc to interrupt)\n  └ Checking JSON export\n\n› Follow up\n  gpt-6 · context left: 92%",
      ) },
    { type: "api_agent_status", v: 2, session: "demo-search-live", state: "running", model: "claude-sonnet-5-5", permissionMode: "default",
      budget: { turnUsd: 1, conversationUsd: 10, maxTurns: 30 }, usage: { totalUsd: 0.0124, turns: 2, unconfirmedTurns: 0 },
      progress: { phase: "tool", toolName: "Read" }, queued: 0 },
    { type: "session_agent_counts", v: 2, items: [{ session: "demo-map-live", running: 2 }] },
  ];
  const usage: AccountUsageResponse = {
    type: "account_usage_response", v: 2, id: "demo-usage", fetchedAt: at(-5 * MINUTE),
    claude: {
      plan: "max", rateLimitTier: "default_claude_max_20x", account: "d***@example.invalid",
      fiveHourPercent: 94, fiveHourResetsAt: at(HOUR), sevenDayPercent: 42, sevenDayResetsAt: at(4 * DAY),
      premiumPercent: 24, premiumResetsAt: at(4 * DAY),
      limitResets: [{ kind: "fable", remaining: 1, expiresAt: at(5 * DAY) }, { kind: "session", remaining: 2, usableNow: false }],
      extraUsage: { isEnabled: true, usedCredits: "935", monthlyLimit: "1500", currency: "USD", decimalPlaces: 2 },
      stale: { reason: "rate_limited", fetchedAt: at(-5 * MINUTE), retryAt: at(10 * MINUTE) },
    },
    codex: {
      planType: "promax", account: "d***@example.invalid",
      fiveHourPercent: 36, fiveHourResetsAt: at(2 * HOUR), weeklyPercent: 68, weeklyResetsAt: at(3 * DAY),
      credits: { hasCredits: true, balance: "1240.25" }, monthlyCredits: { month, credits: "165.75", fetchedAt: at(-MINUTE) },
      rateLimitResetCreditsAvailable: 2, rateLimitResetCreditExpiries: [at(12 * DAY), null],
    },
    agy: {
      plan: "Pro", groups: [
        { id: "gemini", name: "Gemini", models: "Gemini Pro · Gemini Flash", fiveHourPercent: 18, fiveHourResetsAt: at(HOUR),
          weeklyPercent: 38, weeklyResetsAt: at(2 * DAY) },
        { id: "third_party", name: t("外部モデル", "Third-party models"), models: "Claude · GPT", fiveHourPercent: 51, fiveHourResetsAt: at(2 * HOUR) },
      ],
    },
    openaiApi: { month, cost: "6.275", currency: "USD", fetchedAt: at(-2 * MINUTE) },
    claudeApi: { month, cost: "2.10", currency: "USD", fetchedAt: at(-3 * MINUTE) },
    host: {
      hostVersion: "2.0.0", claudeCliVersion: "2.1.0", codexCliVersion: "0.170.0",
      diagnostics: [
        { id: "shell", label: t("シェル", "Shell"), ok: true, required: true, detail: t("シェルを起動できました。", "Shell started successfully.") },
        { id: "workspace", label: t("作業フォルダ", "Working folder"), ok: false, required: true,
          detail: t("書き込みできないフォルダがあります。", "Some folders are not writable."),
          remediation: t("設定 › ホスト › 作業フォルダを確認", "Check Settings › Host › Working folders") },
        { id: "herdr", label: "herdr", ok: false, required: false, detail: t("任意の端末バックエンドは未導入です。", "Optional terminal backend is not installed.") },
      ],
    },
  };
  const updates: Record<"claude" | "codex", CodexUpdateInfo> = {
    claude: { status: "current", canUpdate: false, currentVersion: "2.1.0" },
    codex: { status: "available", canUpdate: true, currentVersion: "0.170.0", latestVersion: "0.171.0" },
  };
  const notices: HostNotice[] = [
    { id: "demo-notice-worktree", kind: "worktree_removed",
      subject: t("作業用ワークツリーを整理しました", "Cleaned up working worktree"),
      body: t("地図の書き出しテストで使用したワークツリーを片付けました。", "Removed the worktree used for map export testing."),
      createdAt: now - 28 * MINUTE },
    { id: "demo-notice-idle", kind: "idle_session_closed",
      subject: t("待機中の会話を終了しました", "Closed idle conversation"),
      body: t("ノートのサンプルを取り込む会話を終了しました。", "Closed the sample note import conversation."),
      createdAt: now - 4 * HOUR },
  ];
  const appNotices: TailiiBotNotice[] = [
    { eventId: "demo-bot-notice", sequence: 1, botId: "demo-notebook", kind: "summary",
      title: t("作業ノートを整理しました", "Organized project notes"),
      body: t("地図の凡例を更新した理由を制作メモに追記しました。", "Added notes explaining the map legend update to the build log."),
      createdAt: now - 15 * MINUTE },
  ];
  return { hello, usage, claudeSessions, sessions, activity, updates, notices, appNotices };
}
