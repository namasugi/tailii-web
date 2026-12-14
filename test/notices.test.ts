import { describe, expect, it } from "vitest";
import { formatNoticeTimestamp, noticeCategories, NoticeHistory } from "../src/domain/notices";
import type { BrowserStorage } from "../src/domain/sessionFilters";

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
