import { describe, expect, it } from "vitest";
import { initialApiAgentConfig } from "../src/domain/apiAgent";
import {
  cycleTriFilter, defaultSessionFilters, deriveKyubiTailSlots, filterSessions, normalizeSearchResult,
  normalizeSessionList, PinTracker, SessionActivity, UnreadTracker, type BrowserStorage, type SessionListItem,
} from "../src/domain/sessionFilters";

function memoryStorage(): BrowserStorage {
  const data = new Map<string, string>();
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => { data.set(key, value); } };
}

const history = [
  { sessionId: "a", title: "計画", cwd: "/project", updatedAt: 100, liveSessionName: "live" },
  { sessionId: "b", title: "実装", cwd: "/project/.claude/worktrees/branch", updatedAt: 200,
    agent: "codex", executionRoute: "api", peerSessionName: "peer", peerBridged: true },
  { sessionId: "c", title: "確認", cwd: "/project-other", updatedAt: 300, agent: "agy" },
] as const;

describe("会話一覧の絞り込み", () => {
  it("提供元の和集合、API、状態、作業フォルダ、タイトルを組み合わせる", () => {
    const items = normalizeSessionList([...history, { sessionId: "child", title: "子フォルダ", cwd: "/project/child" }], []);
    expect(cycleTriFilter(cycleTriFilter(cycleTriFilter("off")))).toBe("off");
    expect(filterSessions(items, { ...defaultSessionFilters, claude: "only", codex: "only" })
      .map(item => item.sessionId)).toEqual(["b", "a", "child"]);
    expect(filterSessions(items, { ...defaultSessionFilters, agy: "only" })
      .map(item => item.sessionId)).toEqual(["c"]);
    expect(filterSessions(items, { ...defaultSessionFilters, agy: "exclude" })
      .map(item => item.sessionId)).toEqual(["b", "a", "child"]);
    expect(filterSessions(items, { ...defaultSessionFilters, claude: "exclude" })
      .map(item => item.sessionId)).toEqual(["c", "b"]);
    expect(filterSessions(items, {
      ...defaultSessionFilters, api: "only", live: "only", worktree: "only", cwdScope: "/project/", query: " 実装 ",
    }).map(item => item.sessionId)).toEqual(["b"]);
    expect(filterSessions(items, {
      ...defaultSessionFilters, api: "exclude", cwdScope: "/project",
    }).map(item => item.sessionId)).toEqual(["a"]);
  });

  it("稼働状況の更新と履歴を同じ端末名でつなぎ、未解決時だけ端末一覧で補う", () => {
    const activity = new SessionActivity();
    activity.apply({ type: "remote_pending", v: 1, id: "old", session: "live", kind: "approval", summary: "" });
    activity.apply({ type: "remote_pending", v: 1, id: "new", session: "live", kind: "approval", summary: "" });
    activity.apply({ type: "remote_pending_cleared", v: 1, id: "old", session: "live", kind: "approval" });
    activity.apply({ type: "pane_preview", v: 1, session: "live", active: true, seq: 2, text: "状態" });
    activity.apply({ type: "pane_preview", v: 1, session: "live", active: false, seq: 1, text: "" });
    activity.apply({ type: "session_agent_counts", v: 1, items: [{ session: "live", running: 2 }] });
    const runtimes = [
      { name: "live", cwd: "/current", alive: true, claudeSessionId: "a", executionRoute: "api" },
      { name: "agy-live", cwd: "/project-other", alive: true, providerSessionId: "c", agent: "agy" },
    ] as const;
    const items = normalizeSessionList(history, runtimes, activity, { liveSessionsResolved: true });
    expect(items.find(item => item.sessionId === "a")).toMatchObject({
      live: true, turn: true, busy: true, running: 2, snippet: "状態", cwd: "/current", api: true,
    });
    expect(items.find(item => item.sessionId === "b")).toMatchObject({ live: true, peerLive: true, peerBridged: true });
    expect(items.find(item => item.sessionId === "c")?.live).toBe(false);
    activity.apply({ type: "remote_pending_snapshot", v: 1, kind: "approval", items: [] });
    activity.apply({ type: "session_processing_state", v: 1, session: "live", active: false });
    activity.apply({ type: "session_agent_counts", v: 1, items: [], replace: true });
    expect(activity.status("live")).toMatchObject({ turn: false, busy: false, running: 0 });
    expect(normalizeSessionList(history, runtimes, activity)[0]?.live).toBe(true);
  });

  it("検索結果の確定した経路を止まっている会話へ適用する", () => {
    const [known] = normalizeSessionList([{
      sessionId: "api", cwd: "/project", title: "API 作業", executionRoute: "api",
    }], []);
    if (!known) throw new Error("検索対象の会話がありません。");
    const result = { sessionId: "api", cwd: "/project", title: "API 作業", snippet: "本文" };
    expect(normalizeSearchResult(result, [known]).api).toBe(true);
    expect(normalizeSearchResult({ ...result, executionRoute: "terminal" }, [known]).api).toBe(false);
    expect(normalizeSearchResult({ ...result, executionRoute: "api" }, []).snippet).toBe("本文");
  });

  it.each([
    ["approval", "Bash", "承認待ち · Bash", "you"],
    ["question", "AskUserQuestion", "回答待ち", "you"],
    ["tool", "Read", "ツール実行 · Read", "run"],
  ] as const)("API 作業の %s を開いていない会話一覧と九尾へ反映する", (phase, toolName, snippet, state) => {
    const activity = new SessionActivity();
    const busy = { type: "api_agent_status", v: 2, session: "api-live", state: "running", model: initialApiAgentConfig.model,
      budget: initialApiAgentConfig.budget, usage: { totalUsd: 0, turns: 0, unconfirmedTurns: 0 }, queued: 0,
      progress: { phase, toolName } } as const;
    const apiHistory = [{ sessionId: "api", cwd: "/project", title: "API 作業", executionRoute: "api", liveSessionName: "api-live" }] as const;
    const items = () => normalizeSessionList(apiHistory, [], activity);
    activity.apply(busy);
    const waiting = phase !== "tool";
    expect(filterSessions(items(), { ...defaultSessionFilters, api: "only", turn: waiting ? "only" : "off" })[0])
      .toMatchObject({ pendingKind: waiting ? phase : undefined, snippet });
    expect(deriveKyubiTailSlots(items())[0]).toMatchObject({ state, snippet });
    activity.apply({ ...busy, state: "idle", progress: undefined, outcome: "success" });
    expect(deriveKyubiTailSlots(items())[0]?.state).toBe("idle");
  });
});

describe("会話の未読とピン留め", () => {
  const original = normalizeSessionList(history.slice(0, 1), [])[0]!;

  it("同じ一覧の時計を比較し、開いている間と確認待ちを除く", () => {
    const storage = memoryStorage();
    const tracker = new UnreadTracker(storage);
    const next = { ...original, updatedAt: 101 };
    expect(tracker.isUnread("host", next)).toBe(false);
    tracker.noteFreshList("host", [original]);
    expect(tracker.isUnread("host", original)).toBe(false);
    expect(tracker.isUnread("host", next)).toBe(true);
    expect(tracker.isUnread("host", { ...next, busy: true })).toBe(false);
    tracker.setOpenConversation("host", original.key, [original]);
    tracker.noteFreshList("host", [next]);
    const closed = tracker.setOpenConversation("host", undefined, [next])!;
    const latest = { ...next, updatedAt: 102 };
    expect(tracker.isUnread("host", latest)).toBe(false);
    tracker.confirmClosed(closed, [latest]);
    expect(new UnreadTracker(storage).isUnread("host", latest)).toBe(false);
    expect(new UnreadTracker(storage).isUnread("host", { ...latest, updatedAt: 103 })).toBe(true);
    expect(tracker.isUnread("other-host", latest)).toBe(false);
  });

  it("古い一覧が閉じ直した会話の既読時刻を進めない", () => {
    const tracker = new UnreadTracker(memoryStorage());
    tracker.noteFreshList("host", [original]);
    tracker.setOpenConversation("host", original.key, [original]);
    const first = tracker.setOpenConversation("host", undefined, [original])!;
    tracker.setOpenConversation("host", original.key, [original]);
    const second = tracker.setOpenConversation("host", undefined, [original])!;
    const latest = { ...original, updatedAt: 110 };
    tracker.confirmClosed(first, [latest]);
    tracker.confirmClosed(second);
    expect(tracker.isUnread("host", latest)).toBe(true);
  });

  it("保存する既読時刻が上限を超えたら古い時刻から捨てる", () => {
    const storage = memoryStorage();
    const saved = Object.fromEntries(Array.from({ length: 4000 }, (_, index) =>
      [JSON.stringify(["host", "claude:" + index]), index]));
    storage.setItem("conversationUnreadState.v1", JSON.stringify({ seen: saved, baselines: {} }));
    const tracker = new UnreadTracker(storage);
    tracker.markRead("host", { ...original, updatedAt: 4001 });
    const result = JSON.parse(storage.getItem("conversationUnreadState.v1") ?? "{}").seen;
    expect(Object.keys(result)).toHaveLength(4000);
    expect(result[JSON.stringify(["host", "claude:0"])]).toBeUndefined();
    expect(result[JSON.stringify(["host", original.key])]).toBe(4001);
  });

  it("接続先ごとに安定した会話 ID でピンを復元し、ピンを先に並べる", () => {
    const storage = memoryStorage();
    const pins = new PinTracker(storage);
    pins.toggle("host", original);
    expect(pins.isPinned("other", original)).toBe(false);
    const restored = normalizeSessionList(history, [], undefined, { endpoint: "host", pins: new PinTracker(storage) });
    expect(restored.map(item => item.sessionId)).toEqual(["a", "c", "b"]);
    pins.remove("host", original);
    expect(new PinTracker(storage).isPinned("host", original)).toBe(false);
  });

  it("先頭九件の尾に番号、優先状態、整形した本文を割り当てる", () => {
    const items: SessionListItem[] = [
      { ...original, live: false, error: "停止中" },
      { ...original, busy: true, snippet: "作業\n 中" },
      { ...original, turn: true, busy: true },
      { ...original, error: "操作\nエラー", busy: true, turn: true },
      ...Array.from({ length: 9 }, () => original),
    ];
    const slots = deriveKyubiTailSlots(items);
    expect(slots).toHaveLength(9);
    expect(slots.slice(0, 4).map(({ number, state, snippet }) => [number, state, snippet])).toEqual([
      [1, "err", "操作 エラー"], [2, "you", "計画"], [3, "run", "作業 中"], [4, "idle", "計画"],
    ]);
  });
});
