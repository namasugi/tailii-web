import { describe, expect, it } from "vitest";
import { formatNoticeTimestamp, noticeCategories, NoticeHistory, offersUpdateAction } from "../src/domain/notices";
import type { BrowserStorage } from "../src/domain/sessionFilters";
import type { WebUpdateStatus } from "../src/protocol/messages";

function memoryStorage(): BrowserStorage {
  const data = new Map<string, string>();
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => { data.set(key, value); } };
}

describe("お知らせ", () => {
  it("片付けを一つの設定にまとめ、端末登録を隠せない", () => {
    const storage = memoryStorage();
    const history = new NoticeHistory("host", storage);
    expect(noticeCategories).toHaveLength(10);
    history.setPreference("sessionCleanup", "quiet");
    history.setPreference("deviceRegistration", "hidden");
    expect(history.preference("worktreeCleanup")).toBe("quiet");
    expect(history.preference("deviceRegistration")).toBe("bell");
    history.recordHostNotices([
      { id: "device", kind: "device_registered", subject: "fingerprint", createdAt: 102 },
      { id: "worktree", kind: "worktree_removed", subject: "tree", createdAt: 100 },
    ]);
    expect(history.hasUnread()).toBe(true);
    expect([...history.open()]).toEqual(["device"]);
    history.record({ kind: "taskSummary", title: "まとめ", id: "summary", timestamp: 103 });
    expect(history.visibleRows().map(row => row.unread)).toEqual([false, false, false]);
    history.close();
    const anotherHost = new NoticeHistory("another", storage);
    expect(anotherHost.preference("worktreeCleanup")).toBe("quiet");
    expect(anotherHost.visibleRows()).toEqual([]);
  });

  it("非表示にしたホスト履歴を受信済みにし、再接続でも増やさない", () => {
    const storage = memoryStorage();
    const history = new NoticeHistory("host", storage);
    const entries = [
      { id: "merge", kind: "merge_failed", subject: "実装", taskId: "task", body: "競合", createdAt: 101 },
      { id: "closed", kind: "idle_session_closed", subject: "作業", createdAt: 100 },
    ] as const;
    history.setPreference("cleanup", "hidden");
    history.recordHostNotices(entries);
    expect(history.visibleRows().map(row => row.id)).toEqual(["merge"]);
    history.open();
    const restored = new NoticeHistory("host", storage);
    restored.setPreference("cleanup", "bell");
    restored.recordHostNotices(entries);
    expect(restored.visibleRows()).toMatchObject([{ id: "merge", taskId: "task", unread: false }]);
  });

  it("表示しなかったホストの受信 ID を直近百件まで照合する", () => {
    const history = new NoticeHistory("host", memoryStorage());
    history.setPreference("cleanup", "hidden");
    const entries = Array.from({ length: 150 }, (_, index) => ({
      id: "notice-" + index, kind: "idle_session_closed" as const, subject: "作業", createdAt: index,
    }));
    for (let index = 0; index < entries.length; index += 50) {
      history.recordHostNotices(entries.slice(index, index + 50).reverse());
    }
    history.setPreference("cleanup", "bell");
    history.recordHostNotices(entries.slice(50, 100).reverse());
    expect(history.hasUnread()).toBe(false);
    history.recordHostNotices(entries.slice(0, 50).reverse());
    expect(history.visibleRows()).toHaveLength(50);
  });

  it("同じ版の更新を同じ行に反映し、提案だけを最新確認で消す", () => {
    const history = new NoticeHistory("host", memoryStorage());
    history.recordUpdate({ target: "claude", state: "available", version: "1.0.0", timestamp: 1 });
    const firstId = history.visibleRows()[0]?.id;
    expect(firstId).toBeDefined();
    history.open();
    history.close();
    history.recordUpdate({ target: "claude", state: "available", version: "1.0.0", timestamp: 2 });
    expect(history.visibleRows()[0]).toMatchObject({ id: firstId, timestamp: 1, unread: false });
    history.recordUpdate({ target: "claude", state: "updating", start: "automatic", version: "1.0.0", timestamp: 3 });
    history.recordUpdate({ target: "claude", state: "available", version: "1.0.0", timestamp: 4 });
    expect(history.visibleRows()[0]?.state).toBe("updating");
    history.recordUpdate({ target: "claude", state: "current", version: "1.0.0", timestamp: 5 });
    expect(history.visibleRows()[0]).toMatchObject({ id: firstId, state: "updated", start: "automatic" });
    history.recordUpdate({ target: "claude", state: "available", version: "1.1.0", timestamp: 6 });
    expect(history.visibleRows()).toHaveLength(2);
    history.recordUpdate({ target: "claude", state: "current", version: "1.1.0", timestamp: 7 });
    expect(history.visibleRows()).toMatchObject([{ id: firstId, state: "updated" }]);
  });

  it("履歴を新しい順に三百件まで保存し、同じ操作エラーは時刻だけを更新する", () => {
    const history = new NoticeHistory("host", memoryStorage());
    for (let i = 1; i <= 302; i++) {
      history.record({ kind: "taskSummary", id: String(i), title: "まとめ", timestamp: i });
    }
    expect(history.visibleRows()).toHaveLength(300);
    expect(history.visibleRows().at(-1)?.id).toBe("3");
    history.record({ kind: "operationError", title: "失敗", errorCode: "error", timestamp: 400 });
    const id = history.visibleRows()[0]?.id;
    expect(id).toBeDefined();
    history.record({ kind: "operationError", title: "失敗", errorCode: "error", timestamp: 401 });
    expect(history.visibleRows()[0]).toMatchObject({ id, timestamp: 401, unread: false });
  });

  it("同じ日、前日、それより前の表示を現地時刻で切り替える", () => {
    const now = new Date(2026, 11, 11, 2);
    expect(formatNoticeTimestamp(new Date(2026, 11, 11, 1, 10), now)).toBe("今日 1:10");
    expect(formatNoticeTimestamp(new Date(2026, 11, 10, 22, 40), now)).toBe("昨日 22:40");
    expect(formatNoticeTimestamp(new Date(2026, 11, 9, 21, 5), now)).toBe("12/9 21:05");
  });
});

describe("Web クライアントの更新のお知らせ", () => {
  const status = (fields: Partial<WebUpdateStatus>): WebUpdateStatus => ({
    type: "web_update_status", v: 1, version: "0.2.0", supervised: true, autoUpdate: true, state: "current", ...fields,
  });
  const webRows = (history: NoticeHistory) => history.visibleRows().filter(row => row.target === "web");

  it("新しい版があると「更新」を押せる行を出す。同じ知らせが続いても増やさない", () => {
    const history = new NoticeHistory("host", memoryStorage());
    history.observeWebUpdate(status({ state: "available", latestVersion: "0.3.0", autoUpdate: false }), 100);
    history.observeWebUpdate(status({ state: "available", latestVersion: "0.3.0", autoUpdate: false }), 200);
    expect(webRows(history)).toHaveLength(1);
    expect(webRows(history)[0]).toMatchObject({
      kind: "update", state: "available", version: "0.3.0", canUpdate: true, title: "Web クライアント 0.3.0 があります",
    });
  });

  it("取得済みのときは、いつ入れ替わるかを添える", () => {
    const history = new NoticeHistory("host", memoryStorage());
    history.observeWebUpdate(status({ state: "ready", latestVersion: "0.3.0" }), 100);
    expect(webRows(history)[0]).toMatchObject({
      state: "available", canUpdate: true,
      body: "どの画面もつないでいないときに自動で入れ替えます。「更新」でいますぐ入れ替えられます。",
    });
  });

  it("この画面から頼んだ更新は「更新しました」、頼んでいない入れ替えは「自動で更新しました」になる", () => {
    const manual = new NoticeHistory("host", memoryStorage());
    manual.observeWebUpdate(status({ state: "available", latestVersion: "0.3.0" }), 100);
    manual.recordUpdate({ target: "web", state: "updating", version: "0.3.0", start: "manual", timestamp: 110 });
    manual.observeWebUpdate(status({ version: "0.3.0", updatedFrom: "0.2.0" }), 120);
    expect(webRows(manual)).toHaveLength(1);
    expect(webRows(manual)[0]).toMatchObject({ state: "updated", title: "Web クライアント 0.3.0 に更新しました" });

    const automatic = new NoticeHistory("host", memoryStorage());
    automatic.observeWebUpdate(status({ version: "0.3.0", updatedFrom: "0.2.0" }), 100);
    expect(webRows(automatic)[0]).toMatchObject({ state: "updated", title: "Web クライアント 0.3.0 に自動で更新しました" });
    // つなぎ直して同じ知らせを受けても、行を増やさない。
    automatic.observeWebUpdate(status({ version: "0.3.0", updatedFrom: "0.2.0" }), 200);
    expect(webRows(automatic)).toHaveLength(1);
  });

  it("失敗は理由つきの行にし、「再試行」を押せる", () => {
    const history = new NoticeHistory("host", memoryStorage());
    history.observeWebUpdate(status({ state: "failed", latestVersion: "0.3.0", error: "npm による Web パッケージのインストールに失敗しました（終了コード 1）。" }), 100);
    expect(webRows(history)[0]).toMatchObject({
      state: "failed", canUpdate: true, title: "Web クライアント 0.3.0 に更新できませんでした",
      body: "npm による Web パッケージのインストールに失敗しました（終了コード 1）。",
    });
  });

  it("ホストが古くて入れられない版は、必要な版と更新のしかたを出す（「更新」は出さない）", () => {
    const history = new NoticeHistory("host", memoryStorage());
    history.observeWebUpdate(status({ state: "needsHost", latestVersion: "0.3.0", requiredHost: "0.28.0", hostVersion: "0.27.0" }), 100);
    const [row] = webRows(history);
    expect(row).toMatchObject({
      state: "hostUpdateNeeded", title: "Web クライアント 0.3.0 にはホストの更新が必要です",
      body: "tailii-host 0.28.0 以降が必要です（いまは 0.27.0）。ホストで「npx tailii-host@latest web」を実行すると更新できます。",
    });
    expect(row?.canUpdate).toBeUndefined();
  });

  it("最新になったら、出していた「新しい版があります」の行を消す", () => {
    const history = new NoticeHistory("host", memoryStorage());
    history.observeWebUpdate(status({ state: "available", latestVersion: "0.3.0" }), 100);
    history.observeWebUpdate(status({ version: "0.3.0" }), 200);
    expect(webRows(history).filter(row => row.state === "available")).toEqual([]);
  });

  it("「更新」「再試行」のボタンは、Web クライアントのいちばん新しい行に出る", () => {
    const history = new NoticeHistory("host", memoryStorage());
    history.observeWebUpdate(status({ state: "ready", latestVersion: "0.3.0" }), 100);
    const [available] = webRows(history);
    expect(offersUpdateAction(available!, available!.id)).toBe(true);
    // 同じ対象にもっと新しい行があるときは、古い行には出さない。
    expect(offersUpdateAction(available!, "another-row")).toBe(false);

    history.observeWebUpdate(status({ state: "failed", latestVersion: "0.3.0", error: "時間切れ" }), 200);
    const failed = webRows(history).find(row => row.state === "failed")!;
    expect(offersUpdateAction(failed, failed.id)).toBe(true);
  });

  it("ホストの更新が要る行・更新中・更新済みの行にはボタンを出さない", () => {
    const history = new NoticeHistory("host", memoryStorage());
    history.observeWebUpdate(status({ state: "needsHost", latestVersion: "0.3.0", requiredHost: "0.28.0" }), 100);
    const [needsHost] = webRows(history);
    expect(offersUpdateAction(needsHost!, needsHost!.id)).toBe(false);

    history.observeWebUpdate(status({ state: "updating", latestVersion: "0.3.0" }), 200);
    const updating = webRows(history).find(row => row.state === "updating")!;
    expect(offersUpdateAction(updating, updating.id)).toBe(false);
  });

  it("ホストとアプリの行には、画面から始めるボタンを出さない", () => {
    const row = { id: "r", kind: "update" as const, title: "", timestamp: 1, unread: false, canUpdate: true, state: "available" as const };
    expect(offersUpdateAction({ ...row, target: "host" }, "r")).toBe(false);
    expect(offersUpdateAction({ ...row, target: "app" }, "r")).toBe(false);
    expect(offersUpdateAction({ ...row, target: "claude" }, "r")).toBe(true);
  });

  it("見張り役なしの起動では行を出さない", () => {
    const history = new NoticeHistory("host", memoryStorage());
    history.observeWebUpdate(status({ supervised: false, state: "available", latestVersion: "0.3.0" }), 100);
    expect(webRows(history)).toEqual([]);
  });
});
