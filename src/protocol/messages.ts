// Web クライアントが取り扱うワイヤー型。ホストの同名の定義とそろえる。
import type { ReviewCardsMessage } from "./reviewCardsWire";

export interface SessionInfo {
  name: string;
  cwd: string;
  alive: boolean;
  updatedAt?: number;
  /** Claude の会話 JSONL 名に対応する session-id。既知の live session 再利用に使う。 */
  claudeSessionId?: string;
  /** 会話 provider。未指定は後方互換で claude 相当。 */
  agent?: "claude" | "codex" | "agy";
  /** provider 共通の論理会話 ID。live runtime の再利用キー。 */
  providerSessionId?: string;
  /** セッションを収容する端末バックエンド。未指定は後方互換で tmux 相当（session-backend）。 */
  backend?: TerminalBackendKind;
  /**
   * 端末側の表示タイトル（session-title 逆方向同期）。herdr のタブラベルがセッション名と
   * 異なるとき（アプリ/Mac どちらかでの命名済み）だけ載る。tmux は常に未指定。
   */
  displayTitle?: string;
  /** 実行経路（api-agent）。`api` = 端末なしで API 作業として動いている。未指定は端末（従来）。 */
  executionRoute?: "api";
  /** タスク管理の一覧に残っているタスクから始まった会話にだけ載る。 */
  taskId?: string;
  taskCodexSandboxScope?: "work" | "review";
  tailiiBotId?: string;
  tailiiBotProjectPath?: string;
}

export interface ClaudeSessionInfo {
  sessionId: string;
  cwd: string;
  title: string;
  updatedAt?: number;
  /** 会話を駆動するエージェント（claude=既定 / codex / agy, agent-tag）。未指定は claude 相当。 */
  agent?: "claude" | "codex" | "agy";
  /**
   * provider の正式タイトルが設定済みか（Codex=App Server の thread.name、
   * Claude=transcript の custom-title/ai-title）。旧 host では未指定（＝不明）。
   */
  hasProviderTitle?: boolean;
  /** 最終 user/assistant メッセージの 1 行スニペット（一覧プレビュー, list-preview）。 */
  lastMessage?: string;
  /**
   * この会話を収容している生存セッション名（live-pill）。生存セッションが在るときのみ載る。
   * `liveSessionsResolved` が true の応答では **不在 = 停止中の確定** を意味する。
   * 複数 pane が同じ会話を掴んでいる場合の選択規則は docs/resilient-chat-sync.md §7.4。
   */
  liveSessionName?: string;
  /** `liveSessionName` を収容する端末バックエンド（live-pill）。liveSessionName と同時にのみ載る。 */
  liveSessionBackend?: TerminalBackendKind;
  /**
   * Tailii 管理外の生存 CLI インスタンス（Mac の端末 / `claude remote-control` が同じ会話を掴んでいる）
   * のセッション名（`~/.claude/sessions` の登録簿, peer-live）。Tailii の pane が無い行にだけ載る。
   * 開くと第 2 インスタンスが並走するため、iOS は確認を挟む。
   */
  peerSessionName?: string;
  /** `peerSessionName` の CLI が Remote Control（公式アプリ / claude.ai）にも繋がっているか。 */
  peerBridged?: boolean;
  /**
   * API 作業の会話（api-agent）。生存セッションがあればその実行経路、無ければ最後の実行経路が API の会話に載る。
   * iOS は開き直し（停止中の再開）を API 作業で行う。旧 host は省略（= 端末）。
   */
  executionRoute?: "api";
  /** タスク管理の一覧に残っているタスクから始まった会話にだけ載る。 */
  taskId?: string;
  taskCodexSandboxScope?: "work" | "review";
  tailiiBotId?: string;
  tailiiBotProjectPath?: string;
}

export interface SessionSearchResult {
  /** 対応ホストでは省略を端末と確定できる。端末側で正規化した terminal も受理する。 */
  executionRoute?: "api" | "terminal";
  /** 一覧に未取得の会話を正しい CLI で開くための種別（旧 host は省略）。 */
  agent?: string;
  sessionId: string;
  title: string;
  cwd: string;
  snippet: string;
  updatedAt?: number;
}

export interface CodexUpdateInfo {
  status: "current" | "available" | "updating" | "updated" | "failed" | "unsupported" | "unavailable";
  canUpdate: boolean;
  currentVersion?: string;
  latestVersion?: string;
  error?: string;
  blockedByPolicy?: boolean;
  deferredByPolicyCheck?: boolean;
}

export interface RemotePendingSnapshotItem {
  id: string;
  session: string;
  tool?: string;
  summary: string;
}

export type ChatRole = "assistant" | "user" | "system";
export interface ChatToolTodo {
  content: string;
  status: string;
}
export interface ChatTool {
  id: string;
  name: string;
  label: string;
  file?: string;
  command?: string;
  description?: string;
  url?: string;
  files?: string[];
  addedLines?: number;
  removedLines?: number;
  diff?: {
    oldString?: string;
    newString?: string;
    oldStringTruncated?: boolean;
    newStringTruncated?: boolean;
  };
  todos?: ChatToolTodo[];
  denial?: string;
  outcome?: "completed" | "unverified" | "failed" | "connection_failed";
  reviewDeckId?: string;
}

export interface Question {
  header: string;
  question: string;
  multiSelect: boolean;
  options: { label: string; description: string; preview?: string }[];
}

export interface QuestionAnswer {
  questionIndex: number;
  selectedOptionIndexes: number[];
  otherText?: string;
  multiSelect: boolean;
}

export type Decision = "allow" | "deny";
export interface ApprovalDiff {
  kind: "create" | "edit";
  path: string;
  newText?: string;
  oldString?: string;
  newString?: string;
}

interface DraftModel { id: string; displayName: string; isDefault?: boolean }

export interface ClaudeExtraUsage {
  isEnabled?: boolean;
  usedCredits?: string;
  monthlyLimit?: string;
  currency?: string;
  decimalPlaces?: number;
}

export interface ClaudeAccountUsage {
  fiveHourPercent?: number;
  fiveHourResetsAt?: string;
  sevenDayPercent?: number;
  sevenDayResetsAt?: string;
  premiumPercent?: number;
  premiumResetsAt?: string;
  extraUsage?: ClaudeExtraUsage;
  /** 契約種別の生値（"max" / "pro" 等。credentials の `subscriptionType`）。 */
  plan?: string;
  /** レート制限ティアの生値（"default_claude_max_20x" 等）。旧識別子から現行名を導く。 */
  rateLimitTier?: string;
  /**
   * ログイン中アカウントの**マスク済み**表示（"a***@example.com"）。
   * 生 email は host 内で捨て、ワイヤーへはマスク済み文字列しか載せない。
   */
  account?: string;
  /**
   * 付与済みの利用枠リセット権（Claude Code の `/limit-reset` で使う）。
   * 欠落は不明（取得不可・対象外）、空配列は「使えるリセット権なし」。
   */
  limitResets?: ClaudeLimitReset[];
  /** 最新を取れず前回値を載せているときだけ付く（1 時間以内に取れた値に限る）。 */
  stale?: ClaudeUsageStale;
}

export interface ClaudeUsageStale {
  /** "rate_limited"（問い合わせ過多）| "unavailable"（通信断・API 異常）。未知の値もそのまま運ぶ。 */
  reason: string;
  fetchedAt: string;
  /** 問い合わせを再開する予定時刻（429 のときだけ）。 */
  retryAt?: string;
}

export interface ClaudeLimitReset {
  /** 種類の生値: "fable" | "session" | "weekly" | "full"（未知の値も運び、表示側が汎用表示する）。 */
  kind: string;
  /** 残り回数（1 以上）。 */
  remaining: number;
  /** 付与回数。 */
  total?: number;
  /** 使用期限（ISO 8601）。 */
  expiresAt?: string;
  /** 今すぐ使えるか（一時停止中・他の枠で塞がれている間は false）。 */
  usableNow?: boolean;
}

export interface CodexCredits {
  hasCredits?: boolean;
  unlimited?: boolean;
  /** 単位はクレジット。小数精度を保持し、USD と解釈しない。 */
  balance?: string;
}

export interface OpenAIApiUsage {
  month: string;
  cost: string;
  currency: string;
  fetchedAt: string;
}

export interface ApiUsageCredential {
  mode: "automatic" | "custom" | "disabled" | "file" | "environment";
  apiKey?: string;
  path?: string;
  environmentVariable?: string;
  workspaceId?: string;
}

export interface ApiUsageCredentials {
  openai?: ApiUsageCredential;
  claude?: ApiUsageCredential;
  openaiExecution?: ApiUsageCredential;
  claudeExecution?: ApiUsageCredential;
}

export interface CodexMonthlyCredits {
  month: string;
  credits: string;
  fetchedAt: string;
}

export interface CodexAccountUsage {
  planType?: string;
  fiveHourPercent?: number;
  fiveHourResetsAt?: string;
  weeklyPercent?: number;
  weeklyResetsAt?: string;
  credits?: CodexCredits;
  monthlyCredits?: CodexMonthlyCredits;
  monthlyCreditsError?: string;
  /** 獲得した利用枠リセットの残り回数。金額や無料 API クレジットではない。 */
  rateLimitResetCreditsAvailable?: number;
  /** 取得できた使用可能なリセットの有効期限（ISO 8601、null は期限なし）。 */
  rateLimitResetCreditExpiries?: (string | null)[];
  /** ログイン中アカウントの**マスク済み**表示（`ClaudeAccountUsage.account` と同じ規約）。 */
  account?: string;
}

export interface AgyUsageGroup {
  id: string;
  name: string;
  models?: string;
  fiveHourPercent?: number;
  fiveHourResetsAt?: string;
  weeklyPercent?: number;
  weeklyResetsAt?: string;
}

export interface AgyAccountUsage {
  groups: AgyUsageGroup[];
  /** 直近の ACP 会話応答で観測したプランの表示名。 */
  plan?: string;
  /** 同じプランの ACP 上の識別子。 */
  planId?: string;
}

export interface HostDiagnosticCheck {
  /** 表示名と独立した安定識別子。 */
  id: string;
  label: string;
  ok: boolean;
  /** false の失敗は任意機能の未導入など、情報提供として扱う。 */
  required: boolean;
  detail: string;
  /** ホスト側で行う対処（実行コマンド、または設定画面の経路）。 */
  remediation?: string;
}

export interface HostVersions {
  /** tailii host（package.json version）。 */
  hostVersion?: string;
  /** `claude --version` 由来。 */
  claudeCliVersion?: string;
  /** `codex --version` 由来。 */
  codexCliVersion?: string;
  /** `tailii doctor` 相当の診断結果。 */
  diagnostics?: HostDiagnosticCheck[];
}

export type RemotePendingKind = "approval" | "question";

export type TerminalBackendKind = "tmux" | "herdr";

export type AccountUsageScope = (typeof ACCOUNT_USAGE_SCOPES)[number];

export const REMOTE_PENDING_SNAPSHOT_MAX = 256;

export const ACCOUNT_USAGE_SCOPES = ["claude", "codex", "agy", "host", "api"] as const;

const noticeKinds = ["idle_session_closed", "stalled_session_closed", "worktree_removed", "device_registered", "merge_failed", "merge_resolved"] as const;

export interface HostNotice {
  id: string;
  kind: (typeof noticeKinds)[number];
  subject: string;
  createdAt: number;
  body?: string;
  taskId?: string;
}

export type HostUpdateStatus = "started" | "already" | "in_progress" | "unsupported" | "error";

export const TASK_NOTIFICATION_KINDS = ["turn_done", "usage_limit", "task_attention", "task_summary"] as const;

export interface TaskNotification {
  kind: typeof TASK_NOTIFICATION_KINDS[number];
  session: string;
  id: string;
  taskReason: string;
  title: string;
  body: string;
}

export interface TailiiBotNotice {
  eventId?: string;
  sequence: number;
  botId: string;
  kind: string;
  title: string;
  body: string;
  createdAt: number;
}

export const tailiiBotActions = [
  "list", "save", "delete", "restore", "duplicate", "items", "tidy", "save_item", "delete_item",
  "undo", "history", "item_history", "move_item", "merge_items", "move_project", "proposals", "resolve_proposal", "suppress", "notices", "ask_other", "cards", "getAvatar",
] as const;
export type TailiiBotAction = typeof tailiiBotActions[number];
export interface TailiiBotRequest {
  type: "tailii_bot_request";
  v: number;
  requestId: string;
  action: TailiiBotAction;
  botId?: string;
  [key: string]: unknown;
}
export interface TailiiBotResult {
  type: "tailii_bot_result";
  v: number;
  requestId: string;
  ok: boolean;
  error?: string;
  notices?: TailiiBotNotice[];
}

/** Web サーバーが知らせる、自分の版と更新の状態（エンジンではなく Web サーバーが送る）。 */
export interface WebUpdateStatus {
  type: "web_update_status";
  v: number;
  /** 動いている Web サーバーの版。 */
  version: string;
  /** 配信中の静的アセットのビルド識別子（同一 version の再ビルドも検知する）。 */
  buildId?: string;
  /** 見張り役（`tailii web`）がいて、画面から更新を頼めるか。 */
  supervised: boolean;
  autoUpdate: boolean;
  state: "current" | "available" | "ready" | "updating" | "failed" | "needsHost";
  latestVersion?: string;
  requiredHost?: string;
  hostVersion?: string;
  error?: string;
  updatedFrom?: string;
}

export type ControlMessage =
  | import("./apiAgentWire").ApiAgentWireMessage
  | import("./apiAgentHandoff").ApiAgentHandoffMessage
  | import("./chatAttachmentWire").ChatAttachmentWire
  | import("./directApiWire").DirectApiWire
  | import("./sessionSettingsWire").SessionSettingsWire
  | import("./workspaceWire").WorkspaceWireMessage
  | ReviewCardsMessage
  | { type: "file_fetch_request"; v: number; id: string; path: string; offset?: number }
  | { type: "file_fetch_cancel"; v: number; id: string }
  | { type: "file_fetch_response"; v: number; id: string; seq: number; data: string; eof: boolean;
      mime?: string; name?: string; size?: number; error?: string; offset?: number }
  | TailiiBotRequest | TailiiBotResult
  | { type: "channel_hello"; v: number; maxVersion: number; serverVersion?: string; hostName?: string; managed?: boolean; updateError?: string; clientVersion?: string; clientBuild?: string; latestClientBuild?: string; push?: number;
      /**
       * アプリが `pc:cwd` マーカーと `session_workdir_change` を理解する（session-workdir-change。今は 1）。アプリ → host
       * だけに載る。名乗らない（古い）アプリは知らない `pc:*` を通常の行として表示するので、host は `pc:cwd` を送らない。
       */
      workdirChange?: number;
      /** アプリ → host: pc:model-fallback の現在値を処理できる（今は 1）。 */
      modelFallback?: number;
      /** host ↔ アプリ: 会話購読の確定権限表示を扱える（今は 1）。 */
      codexConfirmedPermissions?: number;
      /** アプリ → host: pc:auto-compact-window を処理できる（今は 1）。 */
      autoCompactWindow?: number;
      /** host → iOS: Codex 更新の確認・開始を受けられる。 */
      codexUpdate?: number;
      /** host → iOS: 思考の要約の配信と設定の問い合わせに対応。 */
      codexReasoningSummary?: boolean;
      claudeUpdate?: number;
      /** host → iOS: タスク管理の契約版。 */
      taskQueue?: number;
      taskNotifications?: number; reviewCards?: number;
      tailiiBots?: boolean;
      opsApprovals?: number;
      /** iOS → host: ホストのお知らせを受信できる。 */
      hostNotices?: boolean;
      /** host → iOS: 送信待ちの削除可否を通知できる。 */
      pendingMessageState?: number;
      /** host → iOS: Antigravity CLI（agy）がホストで利用可能か。 */
      agyAvailable?: boolean;
      /** host → iOS: 利用可能な agy の版（例: "1.5.16"）。 */
      agyVersion?: string;
      /** 相手の種類（tailii-chat-cli）。"cli" は `tailii-host chat` で、会話の購読・在席の申告をしない。省略はアプリ。 */
      clientKind?: "cli" }
  | { type: "host_notices"; v: number; entries: HostNotice[] }
  | { type: "codex_update_request"; v: number; id: string; action: "check" | "install" }
  | { type: "codex_update_response"; v: number; id: string; update: CodexUpdateInfo }
  | { type: "claude_update_request"; v: number; id: string; action: "check" | "install" }
  | { type: "claude_update_response"; v: number; id: string; update: CodexUpdateInfo }
  | { type: "host_update_request"; v: number; id: string; version: string; integrity?: string }
  | WebUpdateStatus
  | { type: "web_update_request"; v: number; action: "apply" }
  | { type: "web_update_request"; v: number; action: "set_auto"; autoUpdate: boolean }
  | { type: "host_update_response"; v: number; id: string; status: HostUpdateStatus; error?: string | null }
  | { type: "remote_pending"; v: number; id: string; session: string; kind: RemotePendingKind; tool?: string; summary: string }
  | { type: "remote_pending_cleared"; v: number; id: string; session: string; kind: RemotePendingKind }
  | { type: "remote_pending_snapshot"; v: number; kind: RemotePendingKind; items: RemotePendingSnapshotItem[] }
  | { type: "session_list_request"; v: number; id: string; limit?: number; cursor?: string; webAttachId?: string }
  | { type: "session_list_response"; v: number; id: string; sessions: SessionInfo[]; nextCursor?: string; adoptedName?: string; worktreePath?: string; worktreeRemoved?: boolean; worktreeDirty?: boolean; worktreeUncommittedCount?: number; worktreeUnmergedCommitCount?: number }
  | { type: "session_start"; v: number; id: string; cwd: string; name: string; title?: string; agentType?: SessionInfo["agent"]; model?: string; codexModel?: string; agyMode?: string; agyEffort?: string; deferSubscribe?: boolean; resumeSessionId?: string; peerCheck?: boolean; executionRoute?: "api"; apiAgent?: import("./apiAgentWire").ApiAgentConfig }
  | { type: "session_kill"; v: number; id: string; name: string }
  | { type: "session_title_set"; v: number; id: string; session: string; title: string }
  | { type: "session_title_set_result"; v: number; id: string; ok: boolean; error: string | null }
  | { type: "codex_thread_title_set"; v: number; id: string; threadId: string; title: string }
  | { type: "codex_thread_title_set_result"; v: number; id: string; ok: boolean; error: string | null }
  | { type: "conversation_delete_prepare"; v: number; id: string; sessionId: string; agent: "codex" }
  | { type: "conversation_delete_prepare_result"; v: number; id: string; ok: boolean; archiveDeleteToken?: string; error?: string }
  | { type: "conversation_delete"; v: number; id: string; sessionId: string; agent: "claude" | "codex"; archiveDeleteToken?: string }
  | { type: "conversation_delete_result"; v: number; id: string; ok: boolean; archiveDeleteAborted?: boolean; error: string | null; worktreePath?: string; worktreeRemoved?: boolean; worktreeDirty?: boolean; worktreeUncommittedCount?: number; worktreeUnmergedCommitCount?: number }
  | { type: "session_peer_conflict"; v: number; id: string; conversationId: string; holder: string; reason?: string }
  | { type: "session_reattach"; v: number; id: string; name: string; newerThanMs?: number; webAgent?: SessionInfo["agent"]; webConversationId?: string; webExecutionRoute?: "api" }
  | { type: "session_idle_hint"; v: number; id: string; name: string }
  | { type: "session_alive_query"; v: number; id: string; name: string }
  | { type: "session_alive_query_result"; v: number; id: string; name: string; alive?: boolean }
  | { type: "browse_request"; v: number; id: string; path: string }
  | { type: "browse_response"; v: number; id: string; path: string; entries: string[]; canCreateDirectory?: boolean }
  | { type: "claude_model_list_request"; v: number; id: string }
  | { type: "claude_model_list_response"; v: number; id: string; models: DraftModel[] }
  | { type: "codex_model_list_request"; v: number; id: string }
  | { type: "codex_model_list_response"; v: number; id: string; models: DraftModel[] }
  | { type: "agy_draft_models_request"; v: number; id: string }
  | { type: "agy_draft_models_response"; v: number; id: string; models: { modelId: string; name: string }[]; currentModelId?: string; error?: string }
  | { type: "history_page_request"; v: number; id: string; name: string; limit: number; beforeStreamId?: string; beforeToolId?: string }
  | { type: "history_page_response"; v: number; id: string; lines: string[]; hasMore: boolean; hostNowMs: number; anchorMissing?: boolean }
  | { type: "chat_output"; v: number; streamId: string; role: ChatRole; text: string; eof: boolean }
  | { type: "chat_stream_alias"; v: number; streamId: string; aliasStreamIds: string[] }
  | { type: "tool_activity"; v: number; activity: ChatTool }
  | { type: "chat_send"; v: number; id: string; session: string; clientMessageId: string; text: string;
      expectedConversationId?: string; expectedExecutionRoute?: "api" | "terminal"; background?: boolean; explicitRetry?: boolean }
  | { type: "chat_send_result"; v: number; id: string; status: "accepted" | "duplicate" | "failed"; error?: string }
  | ({ type: "codex_turn_start"; v: number; id: string; session: string; clientUserMessageId: string; text: string; explicitRetry?: boolean }
      & import("./sessionSettingsWire").CodexTurnSettings)
  | { type: "codex_turn_start_result"; v: number; id: string; status: "started" | "duplicate" | "failed"; error?: string }
  | { type: "agy_turn_start"; v: number; id: string; session: string; clientUserMessageId: string; text: string;
      images?: { data: string; mimeType: string }[] }
  | { type: "agy_turn_start_result"; v: number; id?: string; session: string; status: "started" | "duplicate" | "failed"; error?: string }
  | { type: "question_prompt"; v: number; id: string; questions: Question[] }
  | { type: "question_answer"; v: number; id: string; session: string; answers: QuestionAnswer[] }
  // Web のサーバーが会話ごとの承認チャネルを束ねる際に session を付ける。
  | { type: "approval_request"; v: number; id: string; session: string; tool: string; summary: string; cwd: string; diff?: ApprovalDiff }
  | { type: "approval_decision"; v: number; id: string; session: string; decision: Decision }
  | { type: "approval_decision_result"; v: number; id: string; session: string; status: "applied" | "stale" }
  | { type: "web_approval_closed"; v: number; session: string }
  | { type: "session_processing_state"; v: number; session: string; active: boolean; startedAtMs?: number }
  | { type: "session_liveness_event"; v: number; session: string; alive: boolean }
  | {
      type: "pane_preview"; v: number; session: string; seq: number; active: boolean; text: string;
      /** 省略時は従来の Claude ステータス表示。Codex のみ terminal capture を指定する。 */
      mode?: string;
    }
  | { type: "session_preview_watch"; v: number; enabled: boolean }
  | { type: "account_usage_request"; v: number; id: string; scope?: AccountUsageScope; partial?: boolean; apiCredentials?: ApiUsageCredentials }
  | {
      type: "account_usage_response"; v: number; id: string;
      scope?: AccountUsageScope; pending?: AccountUsageScope[];
      claude?: ClaudeAccountUsage; codex?: CodexAccountUsage;
      agy?: AgyAccountUsage; agyError?: string;
      claudeError?: string; codexError?: string;
      openaiApi?: OpenAIApiUsage; openaiApiError?: string;
      claudeApi?: OpenAIApiUsage; claudeApiError?: string;
      host?: HostVersions;
      fetchedAt?: string;
    }
  | { type: "claude_session_list_request"; v: number; id: string }
  | {
      type: "claude_session_list_response"; v: number; id: string; claudeSessions: ClaudeSessionInfo[];
      /**
       * 生存セッションの join 済みを表す新旧判別マーカー（live-pill, additive）。
       * 新 host は join できたときだけ常に true を載せ、旧 host は載せない。
       * true のとき各行の `liveSessionName` 不在は「停止中の確定」を意味し、
       * 不在のとき iOS は従来の `session_list_request` との join へフォールバックする。
       */
      liveSessionsResolved?: boolean;
      /**
       * この host は既存の会話を開くとき（session_start の peerCheck）に他所で動いている同じ会話を確かめる（peer-takeover）。
       * true ならアプリは一覧の注記による開く前の確認を出さない（確認が二重になる）。旧 host は載せない。
       */
      peerCheckOnOpen?: boolean;
    }
  | { type: "session_search_request"; v: number; id: string; query: string; limit?: number; agents?: ("claude" | "codex")[]; cwd?: string; executionRoute?: "api" | "terminal" }
  | { type: "session_search_response"; v: number; id: string; results: SessionSearchResult[]; complete?: boolean; supportsFilters?: boolean; supportsExecutionRouteFilter?: boolean }
  | { type: "session_agent_counts"; v: number; items: { session: string; running: number }[]; replace?: boolean }
  | ({ type: "subagent_node"; v: number } & SubagentNode)
  | { type: "subagent_transcript_request"; v: number; id: string; nodeId: string; before?: number; session?: string }
  | { type: "subagent_transcript_response"; v: number; id: string; nodeId: string; entries: SubagentTranscriptEntry[]; omitted: number }
  | { type: "subagent_control_request"; v: number; id: string; action: SubagentControlAction; nodeId?: string; text?: string; session?: string }
  | { type: "subagent_control_response"; v: number; id: string; status: SubagentControlStatus; error?: string }
  | { type: "background_command_stop_request"; v: number; id: string; nodeId: string; session?: string }
  | { type: "background_command_stop_response"; v: number; id: string; nodeId: string; status: BackgroundCommandStopStatus; error?: string }
  | { type: "auth_status_request"; v: number; id: string; includeMcp?: boolean }
  | {
      type: "auth_status_response";
      v: number;
      id: string;
      providers: AuthProviderStatus[];
      mcpServers: AuthMcpServerInfo[];
      mcpErrors?: Partial<Record<AuthMcpHost, string>>;
      activeFlow?: AuthFlowSnapshot;
      fetchedAt: string;
    }
  | { type: "auth_flow_start_request"; v: number; id: string; target: AuthFlowTarget }
  | { type: "auth_flow_start_response"; v: number; id: string; ok: boolean; flow?: AuthFlowSnapshot; error?: string }
  | { type: "auth_flow_event"; v: number; flow: AuthFlowSnapshot }
  | { type: "auth_flow_submit_request"; v: number; id: string; flowId: string; input: string }
  | { type: "auth_flow_submit_response"; v: number; id: string; ok: boolean; error?: string }
  | { type: "auth_flow_cancel_request"; v: number; id: string; flowId: string }
  | { type: "auth_flow_cancel_response"; v: number; id: string; ok: boolean; error?: string }
  | { type: "auth_mcp_logout_request"; v: number; id: string; host: AuthMcpHost; serverName: string }
  | { type: "auth_mcp_logout_response"; v: number; id: string; ok: boolean; error?: string }
  | { type: "question_dismiss"; v: number; id: string }
  | { type: "error"; v: number; id?: string; code: string; message: string }
  | ({ type: "task_notification"; v: number } & TaskNotification);

export type SubagentNodeStatus = "running" | "completed" | "error";
export type SubagentNodeKind = "command" | "codex_exec";

export interface SubagentNode {
  nodeId: string;
  toolUseId: string;
  parentNodeId?: string | null;
  agentType: string;
  label: string;
  depth: number;
  status: SubagentNodeStatus;
  currentActivity?: string | null;
  ts: number;
  kind?: SubagentNodeKind;
  model?: string | null;
  effort?: string | null;
  command?: string;
  exitCode?: number;
  startTs?: number;
}

export type SubagentTranscriptRole = "assistant" | "user" | "tool";
export type SubagentTranscriptKind = "tool_use" | "tool_result";

export interface SubagentTranscriptEntry {
  role: SubagentTranscriptRole;
  text: string;
  ts?: number;
  kind?: SubagentTranscriptKind;
  toolUseId?: string;
}

export type SubagentControlAction = "stop_all" | "stop" | "message";
export type SubagentControlStatus = "ok" | "not_running" | "unsupported" | "failed";
export type BackgroundCommandStopStatus = "stopped" | "not_running" | "not_found" | "failed";

export type AuthProviderId = "claude" | "codex" | "agy";
export type AuthMcpHost = "claude" | "codex";

export interface AuthProviderStatus {
  provider: AuthProviderId;
  available: boolean;
  loggedIn: boolean;
  account?: string;
  method?: string;
  plan?: string;
  expiresAt?: string;
  error?: string;
}

export type AuthMcpStatus =
  | "connected"
  | "needs_auth"
  | "unsupported"
  | "failed"
  | "pending_approval"
  | "unknown";

export interface AuthMcpServerInfo {
  host: AuthMcpHost;
  name: string;
  status: AuthMcpStatus;
  canLogin: boolean;
  transport?: string;
  url?: string;
  detail?: string;
}

export type AuthFlowTarget =
  | { kind: "provider"; provider: AuthProviderId; mode?: "claudeai" | "console" }
  | { kind: "mcp"; host: AuthMcpHost; serverName: string };

export type AuthFlowPhase =
  | "starting"
  | "awaiting_user"
  | "verifying"
  | "succeeded"
  | "failed"
  | "cancelled";

export type AuthFlowInputKind = "none" | "device_code" | "code" | "callback_url";

export interface AuthFlowSnapshot {
  flowId: string;
  seq?: number;
  target: AuthFlowTarget;
  phase: AuthFlowPhase;
  inputKind: AuthFlowInputKind;
  authUrl?: string;
  userCode?: string;
  message?: string;
  error?: string;
}

export type ControlMessageType = ControlMessage["type"];
export type MessageOf<T extends ControlMessageType> = Extract<ControlMessage, { type: T }>;
export type ChannelHello = MessageOf<"channel_hello">;
export type AccountUsageResponse = MessageOf<"account_usage_response">;
export type SessionSearchResponse = MessageOf<"session_search_response">;
