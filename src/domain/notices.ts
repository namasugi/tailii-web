import { t } from "../i18n/locale";
import type { ControlMessage, WebUpdateStatus } from "../protocol/messages";
import { readStored, writeStored, type BrowserStorage } from "./sessionFilters";

export type NoticeKind = "update" | "appRelease" | "taskSummary" | "tailiiBot" | "taskMerge"
  | "sessionCleanup" | "worktreeCleanup" | "deviceRegistration" | "transportFallback"
  | "notificationUnavailable" | "operationError";
export type NoticeCategory = Exclude<NoticeKind, "sessionCleanup" | "worktreeCleanup"> | "cleanup";
export type NoticeDisplay = "bell" | "quiet" | "hidden";
export type UpdateTarget = "claude" | "codex" | "host" | "app" | "web";
export type UpdateState = "available" | "updating" | "updated" | "failed" | "manualUpdateNeeded"
  | "appUpdateNeeded" | "blockedByPolicy" | "hostUpdateNeeded";

export interface NoticeRow {
  id: string;
  kind: NoticeKind;
  title: string;
  body?: string;
  timestamp: number;
  unread: boolean;
  target?: UpdateTarget;
  version?: string;
  state?: UpdateState;
  taskId?: string;
  canUpdate?: boolean;
  updateUrl?: string;
  start?: "manual" | "automatic";
  errorCode?: string;
}
type NoticeInput = Omit<NoticeRow, "id" | "timestamp" | "unread"> & {
  id?: string; timestamp?: number; unread?: boolean;
};
export type UpdateInput = Pick<NoticeInput, "body" | "version" | "timestamp" | "canUpdate" | "updateUrl" | "start">
  & { target: UpdateTarget; state: UpdateState | "current"; title?: string };
type HostNotice = Extract<ControlMessage, { type: "host_notices" }>["entries"][number];
type CliUpdate = Extract<ControlMessage, { type: "claude_update_response" }>["update"];

export const noticeCategories = [
  { kind: "update", group: "更新とアプリ", get label() { return t("更新", "Updates"); } },
  { kind: "appRelease", group: "更新とアプリ", get label() { return t("アプリの新機能", "What's new in app"); } },
  { kind: "taskSummary", group: "タスクと Bot", get label() { return t("タスクのまとめ", "Task summaries"); } },
  { kind: "tailiiBot", group: "タスクと Bot", get label() { return t("Bot の知らせ", "Bot notices"); } },
  { kind: "taskMerge", group: "タスクと Bot", get label() { return t("タスクの取り込み", "Task merges"); } },
  { kind: "cleanup", group: "ホストの動き", get label() { return t("自動の片付け", "Automatic cleanup"); } },
  { kind: "deviceRegistration", group: "ホストの動き", get label() { return t("新しい端末の登録", "New device registration"); } },
  { kind: "transportFallback", group: "接続と通知", get label() { return t("SSH への切り替え", "Fallback to SSH"); } },
  { kind: "notificationUnavailable", group: "接続と通知", get label() { return t("通知が届かない状態", "Notifications unavailable"); } },
  { kind: "operationError", group: "接続と通知", get label() { return t("操作のエラー", "Operation errors"); } },
] as const satisfies readonly { kind: NoticeCategory; group: string; label: string }[];

const noticeGroupLabels: Record<string, readonly [string, string]> = {
  "更新とアプリ": ["更新とアプリ", "Updates & App"],
  "タスクと Bot": ["タスクと Bot", "Tasks & Bots"],
  "ホストの動き": ["ホストの動き", "Host Activity"],
  "接続と通知": ["接続と通知", "Connection & Notifications"],
};

export function noticeGroupLabel(group: string): string {
  const pair = Object.hasOwn(noticeGroupLabels, group) ? noticeGroupLabels[group] : undefined;
  return pair ? t(pair[0], pair[1]) : group;
}

const preferenceKey = "tailii.notices.preferences.v1";
const historyKey = "tailii.notices.v1.";
const historyLimit = 300;
const hostSnapshotLimit = 50;
const offerStates = new Set<UpdateState>(["available", "manualUpdateNeeded", "appUpdateNeeded", "blockedByPolicy", "hostUpdateNeeded"]);
/**
 * お知らせの行に「更新」「再試行」のボタンを出すか。画面から更新を始められる対象（Claude Code・Codex・
 * Web クライアント）の、いちばん新しい行だけに出す。古い行のボタンで前の版へ向けた更新を始めない。
 */
export function offersUpdateAction(row: NoticeRow, latestRowId: string | undefined): boolean {
  return latestRowId === row.id
    && (row.target === "claude" || row.target === "codex" || row.target === "web")
    && row.canUpdate === true
    && (row.state === "available" || row.state === "failed");
}

function updateTargetName(target: UpdateTarget): string {
  switch (target) {
    case "claude": return "Claude Code";
    case "codex": return "Codex";
    case "host": return t("ホスト", "Host");
    case "app": return t("アプリ", "App");
    case "web": return t("Web クライアント", "Web client");
  }
}

type NoticeData = {
  rows: NoticeRow[];
  hostIds: string[];
  lastCompletion: Partial<Record<UpdateTarget, string>>;
  pending: Partial<Record<UpdateTarget, NoticeRow>>;
  botSequence: number;
};

function categoryOf(kind: NoticeKind | NoticeCategory): NoticeCategory {
  return kind === "sessionCleanup" || kind === "worktreeCleanup" ? "cleanup" : kind;
}

export function hasUnreadBell(
  rows: readonly NoticeRow[],
  preferences: Partial<Record<NoticeCategory, NoticeDisplay>> = {},
): boolean {
  return rows.some(row => {
    const category = categoryOf(row.kind);
    const preference = preferences[category];
    return row.unread && preference !== "quiet" && (preference !== "hidden" || category === "deviceRegistration");
  });
}

function browserStorage(): BrowserStorage | undefined {
  try { return globalThis.localStorage; } catch { return undefined; }
}

function updateTitle(input: UpdateInput): string {
  const name = updateTargetName(input.target);
  const destination = input.version ? " " + input.version + " に" : "を";
  switch (input.state) {
    case "available":
    case "manualUpdateNeeded":
      return input.version
        ? t(`${name} ${input.version} があります`, `${name} ${input.version} is available`)
        : t(`${name}の更新があります`, `An update for ${name} is available`);
    case "updating":
      return t(`${name}を更新しています…`, `Updating ${name}…`);
    case "updated":
      return t(
        `${name}${destination}${input.start === "automatic" ? "自動で" : ""}更新しました`,
        input.version
          ? `${input.start === "automatic" ? "Automatically updated" : "Updated"} ${name} to ${input.version}`
          : `${input.start === "automatic" ? "Automatically updated" : "Updated"} ${name}`,
      );
    case "failed":
      return t(
        `${name}${destination}更新できませんでした`,
        input.version ? `Failed to update ${name} to ${input.version}` : `Failed to update ${name}`,
      );
    case "appUpdateNeeded":
      return t("アプリの更新が必要です", "App update required");
    case "hostUpdateNeeded":
      return input.version
        ? t(`${name} ${input.version} にはホストの更新が必要です`, `${name} ${input.version} needs a newer host`)
        : t(`${name}の更新にはホストの更新が必要です`, `Updating ${name} needs a newer host`);
    case "blockedByPolicy":
      return t(`${name}の更新は管理ポリシーで無効です`, `Updates for ${name} are disabled by policy`);
    case "current":
      return t(`${name}は最新です`, `${name} is up to date`);
  }
}

function reached(installed: string | undefined, wanted: string | undefined): boolean {
  if (!installed || !wanted) return false;
  if (installed === wanted) return true;
  const pattern = /^v?(\d+)\.(\d+)\.(\d+)(-.+)?$/;
  const have = installed.match(pattern);
  const goal = wanted.match(pattern);
  if (!have || !goal) return false;
  for (const i of [1, 2, 3]) {
    const difference = Number(have[i]) - Number(goal[i]);
    if (difference) return difference > 0;
  }
  return !have[4] && !!goal[4];
}

export class NoticeHistory {
  private readonly data: NoticeData;
  private preferencesState: Partial<Record<NoticeCategory, NoticeDisplay>>;
  private showing = false;
  private openedIds = new Set<string>();
  private readonly storageKey: string;

  constructor(endpoint: string, private readonly storage: BrowserStorage | undefined = browserStorage()) {
    this.storageKey = historyKey + endpoint;
    this.preferencesState = readStored(storage, preferenceKey, {}) ?? {};
    const saved = readStored<Partial<NoticeData> | null>(storage, this.storageKey, null);
    this.data = {
      rows: Array.isArray(saved?.rows) ? saved.rows.slice(0, historyLimit) : [],
      hostIds: Array.isArray(saved?.hostIds) ? saved.hostIds.slice(0, hostSnapshotLimit * 2) : [],
      lastCompletion: { ...saved?.lastCompletion },
      pending: { ...saved?.pending },
      botSequence: saved?.botSequence ?? 0,
    };
    this.applyPreferences();
  }

  preference(kind: NoticeKind | NoticeCategory): NoticeDisplay {
    const category = categoryOf(kind);
    const preference = this.preferencesState[category];
    if (preference === "quiet" || (preference === "hidden" && category !== "deviceRegistration")) return preference;
    return "bell";
  }

  setPreference(kind: NoticeKind | NoticeCategory, display: NoticeDisplay): void {
    const category = categoryOf(kind);
    if (category === "deviceRegistration" && display === "hidden") return;
    this.preferencesState = { ...(readStored(this.storage, preferenceKey, this.preferencesState) ?? {}) };
    if (display === "bell") delete this.preferencesState[category];
    else this.preferencesState[category] = display;
    writeStored(this.storage, preferenceKey, this.preferencesState);
    this.applyPreferences();
    this.save();
  }

  visibleRows(): NoticeRow[] {
    return this.data.rows.filter(row => this.preference(row.kind) !== "hidden").map(row =>
      row.target && row.canUpdate && this.latest(row.target)?.id !== row.id ? { ...row, canUpdate: false } : row);
  }

  hasUnread(): boolean {
    return hasUnreadBell(this.data.rows, this.preferencesState);
  }

  open(): ReadonlySet<string> {
    if (this.showing) return this.openedIds;
    this.showing = true;
    this.openedIds = new Set(this.visibleRows().filter(row => row.unread && this.preference(row.kind) === "bell").map(row => row.id));
    for (const row of this.data.rows) row.unread = false;
    this.save();
    return this.openedIds;
  }

  unreadAtOpen(): ReadonlySet<string> {
    return this.openedIds;
  }

  close(): void {
    this.showing = false;
    this.openedIds = new Set();
  }

  latest(target: UpdateTarget): NoticeRow | undefined {
    return this.data.rows.find(row => row.target === target);
  }

  observeHostVersion(
    installed?: string, error?: string, timestamp = Date.now(),
  ): void {
    const pending = this.data.pending.host;
    if (pending && reached(installed, pending.version)) {
      this.recordUpdate({ target: "host", state: "updated", version: installed, timestamp });
    } else if (pending && (error || timestamp - pending.timestamp >= 5 * 60_000)) {
      this.recordUpdate({
        target: "host", state: "failed", version: pending.version,
        body: error || t("更新が完了しませんでした。", "The update did not complete."), timestamp,
      });
    } else if (!pending && installed && reached(installed, this.latest("host")?.version)) {
      this.recordUpdate({ target: "host", state: "current", version: installed, timestamp });
    }
  }

  /**
   * Web サーバーが知らせる更新の状態を、お知らせの行にする。
   * `supervised` でない起動（`npx tailii-web` を直接）では、画面から更新を頼めないので行を出さない。
   */
  observeWebUpdate(status: WebUpdateStatus, timestamp = Date.now()): void {
    if (!status.supervised) return;
    const target = "web" as const;
    const version = status.latestVersion;
    switch (status.state) {
      case "current":
        if (status.updatedFrom && status.updatedFrom !== status.version) {
          // この画面から頼んでいない入れ替え（誰もつないでいない間・起動時）は「自動で」と出す。
          this.recordUpdate({
            target, state: "updated", version: status.version, timestamp,
            ...(this.data.pending.web ? {} : { start: "automatic" as const }),
          });
        } else {
          this.recordUpdate({ target, state: "current", version: status.version, timestamp });
        }
        return;
      case "available":
        this.recordUpdate({ target, state: "available", version, canUpdate: true, timestamp });
        return;
      case "ready":
        this.recordUpdate({
          target, state: "available", version, canUpdate: true, timestamp,
          body: t(
            "どの画面もつないでいないときに自動で入れ替えます。「更新」でいますぐ入れ替えられます。",
            "It will be swapped in automatically when no browser is connected. Press Update to swap now.",
          ),
        });
        return;
      case "updating":
        this.recordUpdate({ target, state: "updating", version, timestamp });
        return;
      case "failed":
        this.recordUpdate({
          target, state: "failed", version, canUpdate: true, timestamp,
          body: status.error || t("更新が完了しませんでした。", "The update did not complete."),
        });
        return;
      case "needsHost":
        this.recordUpdate({
          target, state: "hostUpdateNeeded", version, timestamp,
          body: t(
            `tailii-host ${status.requiredHost ?? "?"} 以降が必要です（いまは ${status.hostVersion ?? "不明"}）。ホストで「npx tailii-host@latest web」を実行すると更新できます。`,
            `Requires tailii-host ${status.requiredHost ?? "?"} or later (currently ${status.hostVersion ?? "unknown"}). Run "npx tailii-host@latest web" on the host to update.`,
          ),
        });
        return;
    }
  }

  record(input: NoticeInput): void {
    const previous = input.id
      ? this.data.rows.find(row => row.id === input.id)
      : this.data.rows.find(row => row.kind === input.kind);
    const timestamp = input.timestamp ?? Date.now();
    const sameError = previous && input.kind === "operationError"
      && input.title === previous.title && input.errorCode === previous.errorCode;
    const sameFallback = previous && input.kind === "transportFallback" && input.body === previous.body
      && Math.abs(timestamp - previous.timestamp) < 120_000;
    if (input.id && previous && input.kind !== "notificationUnavailable") return;
    const preference = this.preference(input.kind);
    if (preference === "hidden" && input.kind !== "update") return;
    const unread = !this.showing && preference === "bell"
      && (input.unread ?? (sameFallback ? previous.unread : input.kind !== "operationError"));
    this.insert({
      ...input,
      id: input.id ?? ((sameError || sameFallback) ? previous.id : globalThis.crypto.randomUUID()),
      timestamp,
      unread,
    });
    this.save();
  }

  recordUpdate(input: UpdateInput): void {
    const { target, state, version } = input;
    const timestamp = input.timestamp ?? Date.now();
    const pending = this.data.pending[target];
    if (state === "current") {
      this.removeOffers(target);
      if (pending || (version && this.data.rows.some(row =>
        row.target === target && row.version === version && row.state === "failed"))) {
        if (!pending || reached(version, pending.version)) {
          this.recordUpdate({ target, state: "updated", version, timestamp });
        } else {
          this.recordUpdate({ target, state: "failed", version: pending.version, timestamp, body: t("更新を確認できませんでした。", "Could not verify the update.") });
        }
      }
      this.save();
      return;
    }
    const isOffer = offerStates.has(state);
    const sameVersion = this.data.rows.find(row =>
      row.target === target && row.version === version
        && (row.state === state || (row.state !== "blockedByPolicy" && state !== "blockedByPolicy")));
    const replacingPending = pending && (!isOffer || pending.version === version);
    this.removeOffers(target, sameVersion?.id);
    if (isOffer && pending && !replacingPending) {
      this.recordUpdate({ target, state: "failed", version: pending.version, timestamp, body: t("更新を確認できませんでした。", "Could not verify the update.") });
    }
    if (isOffer && sameVersion && (sameVersion.state === "updating" || sameVersion.state === "failed"
      || sameVersion.state === "updated")) {
      if (sameVersion.state === "failed" && this.latest(target)?.id !== sameVersion.id) {
        this.insert({ ...sameVersion, timestamp });
      }
      this.save();
      return;
    }
    if (state === "updated" && !replacingPending
      && (sameVersion?.state === "updated" || (!sameVersion && version === this.data.lastCompletion[target]))) {
      this.save();
      return;
    }
    const previous = replacingPending ? pending : sameVersion;
    const start = input.start ?? previous?.start;
    const title = input.title ?? updateTitle({ ...input, start });
    if (previous && previous.version === version && previous.state === state && previous.title === title
      && previous.body === input.body && previous.canUpdate === input.canUpdate
      && previous.updateUrl === input.updateUrl && previous.start === start) {
      this.save();
      return;
    }
    const row: NoticeRow = {
      ...input, start, state, title, kind: "update", timestamp,
      id: previous?.id ?? globalThis.crypto.randomUUID(),
      unread: !this.showing && this.preference("update") === "bell",
    };
    if (state === "updating") this.data.pending[target] = row;
    else delete this.data.pending[target];
    if (state === "updated" && version) this.data.lastCompletion[target] = version;
    this.insert(row);
    this.save();
  }

  private removeOffers(target: UpdateTarget, keepId?: string): void {
    this.data.rows = this.data.rows.filter(row =>
      row.target !== target || row.id === keepId || !row.state || !offerStates.has(row.state));
  }

  recordCliUpdate(target: "claude" | "codex", update: CliUpdate, timestamp = Date.now()): void {
    if (update.blockedByPolicy === true || update.deferredByPolicyCheck === true) {
      delete this.data.pending[target];
      this.data.rows = this.data.rows.filter(row => row.target !== target || row.state !== "updating");
      if (update.blockedByPolicy) {
        this.recordUpdate({
          target, state: "blockedByPolicy", timestamp,
          body: t("管理者が自動更新を無効にしています。", "Automatic updates have been disabled by an administrator."),
        });
      } else {
        this.removeOffers(target);
        this.save();
      }
      return;
    }
    if (update.blockedByPolicy === false || update.status !== "unavailable") {
      this.data.rows = this.data.rows.filter(row => row.target !== target || row.state !== "blockedByPolicy");
      this.save();
    }
    if (update.status === "unavailable") return;
    const pending = this.data.pending[target];
    if (pending && update.status === "available" && reached(update.currentVersion, pending.version)) {
      this.recordUpdate({ target, state: "updated", version: update.currentVersion, timestamp });
    }
    if (pending && update.status === "updated" && !reached(update.latestVersion ?? update.currentVersion, pending.version)) {
      this.recordUpdate({
        target, state: "failed", version: pending.version,
        body: t("更新を確認できませんでした。", "Could not verify the update."), timestamp,
      });
    }
    const state = update.status === "unsupported" ? "manualUpdateNeeded" : update.status;
    const version = state === "current" ? update.currentVersion : update.latestVersion
      ?? (state === "updated" ? update.currentVersion : undefined);
    this.recordUpdate({ target, state, version, body: update.error, canUpdate: update.canUpdate, timestamp });
  }

  recordHostNotices(entries: readonly HostNotice[]): void {
    const snapshot = entries.slice(0, hostSnapshotLimit);
    const seen = new Set([...this.data.hostIds, ...this.data.rows.map(row => row.id)]);
    for (const entry of [...snapshot].reverse()) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      const base = { id: entry.id, timestamp: entry.createdAt };
      switch (entry.kind) {
        case "idle_session_closed":
          this.record({ ...base, kind: "sessionCleanup",
            title: t("使われていない会話を終了しました", "Closed inactive conversation"),
            body: entry.subject + t(
              "\n操作がない状態が続いたため、ホストが実行を終了しました。",
              "\nThe host stopped this session after a period of inactivity.",
            ) });
          break;
        case "stalled_session_closed":
          this.record({ ...base, kind: "sessionCleanup",
            title: t("応答が途絶えた会話を終了しました", "Closed unresponsive conversation"),
            body: entry.subject + t(
              "\n処理中の応答が途絶えた状態が続いたため、ホストが実行を終了しました。",
              "\nThe host stopped this session after it became unresponsive.",
            ) });
          break;
        case "worktree_removed":
          this.record({ ...base, kind: "worktreeCleanup",
            title: t("使われていないワークツリーを片付けました", "Cleaned up unused worktree"),
            body: entry.subject + t(
              "\n会話から使われておらず、未保存の変更もないため削除しました。",
              "\nRemoved because it was no longer in use and had no unsaved changes.",
            ) });
          break;
        case "device_registered":
          this.record({ ...base, kind: "deviceRegistration",
            title: t("新しい端末が登録されました", "New device registered"),
            body: t("鍵の指紋 ", "Key fingerprint ") + entry.subject });
          break;
        case "merge_failed":
        case "merge_resolved":
          if (entry.taskId) this.record({ ...base, kind: "taskMerge", title: entry.subject, body: entry.body,
            taskId: entry.taskId, state: entry.kind === "merge_failed" ? "failed" : "updated" });
          break;
      }
    }
    this.data.hostIds = [...new Set([...snapshot.map(entry => entry.id), ...this.data.hostIds])]
      .slice(0, hostSnapshotLimit * 2);
    this.save();
  }

  applyMessage(message: ControlMessage): void {
    switch (message.type) {
      case "host_notices":
        this.recordHostNotices(message.entries);
        break;
      case "claude_update_response":
        this.recordCliUpdate("claude", message.update);
        break;
      case "codex_update_response":
        this.recordCliUpdate("codex", message.update);
        break;
      case "task_notification":
        if (message.kind === "task_summary") {
          this.record({ kind: "taskSummary", id: "task-summary:" + message.id, title: message.title, body: message.body });
        }
        break;
      case "tailii_bot_result":
        for (const item of [...(message.notices ?? [])].sort((a, b) => a.sequence - b.sequence)) {
          if (item.sequence <= this.data.botSequence) continue;
          this.data.botSequence = item.sequence;
          this.record({ kind: "tailiiBot", id: "bot:" + item.sequence, title: item.title, body: item.body,
            timestamp: item.createdAt });
        }
        this.save();
        break;
    }
  }

  observeNotificationDelivery(scope: "device" | "host", unavailableReason?: string): void {
    const id = "notification:" + scope;
    const previous = this.data.rows.find(row => row.id === id);
    if (previous?.body === unavailableReason) return;
    this.data.rows = this.data.rows.filter(row => row.id !== id);
    if (unavailableReason) this.record({
      id, kind: "notificationUnavailable", state: "failed", body: unavailableReason,
      title: scope === "device"
        ? t("この端末で通知を受け取れない状態です", "Notifications cannot be received on this device")
        : t("ホストから背景通知を送れません", "Background notifications cannot be sent from the host"),
    });
    this.save();
  }

  private applyPreferences(): void {
    this.data.rows = this.data.rows.filter(row => row.kind === "update" || this.preference(row.kind) !== "hidden");
    for (const row of this.data.rows) {
      if (this.preference(row.kind) !== "bell") {
        row.unread = false;
        this.openedIds.delete(row.id);
      }
    }
  }

  private insert(row: NoticeRow): void {
    this.data.rows = [row, ...this.data.rows.filter(old => old.id !== row.id)]
      .sort((a, b) => b.timestamp - a.timestamp).slice(0, historyLimit);
  }

  private save(): void {
    writeStored(this.storage, this.storageKey, this.data);
  }
}

export function formatNoticeTimestamp(timestamp: number | Date, now = new Date()): string {
  const date = new Date(timestamp);
  const day = (value: Date) => [value.getFullYear(), value.getMonth(), value.getDate()].join("/");
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const time = date.getHours() + ":" + String(date.getMinutes()).padStart(2, "0");
  if (day(date) === day(now)) return t("今日 ", "Today ") + time;
  if (day(date) === day(yesterday)) return t("昨日 ", "Yesterday ") + time;
  const year = date.getFullYear() !== now.getFullYear() ? date.getFullYear() + "/" : "";
  return year + (date.getMonth() + 1) + "/" + date.getDate() + " " + time;
}
