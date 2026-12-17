import { describe, expect, it } from "vitest";
import { activityLiveDisplay, sdkLiveState, terminalLiveState, type LiveContext } from "../src/components/sessionLiveState";

const live: LiveContext = { ready: true, fresh: true, link: "ready", switchingRoute: false };
const activeSdk = { state: "running", progress: { phase: "tool", toolName: "Bash" } } as const;
const activeTerminal = { active: true, busy: true, title: "考え中" };

describe("ライブ表示の状態", () => {
  it("現在の進捗を作業アイコンとともに表示する", () => {
    expect(sdkLiveState(live, activeSdk)).toEqual({
      label: "ツール実行", icon: "code", tone: "working", toolName: "Bash",
    });
    expect(terminalLiveState(live, activeTerminal)).toEqual({ label: "考え中", icon: "terminal-2", tone: "working" });
  });

  it("回答待ちの AskUserQuestion を省き、承認待ちのツール名は残す", () => {
    const question = { state: "running", progress: { phase: "question", toolName: "AskUserQuestion" } } as const;
    expect(sdkLiveState(live, question)).toEqual({ label: "回答待ち", icon: "message-question", tone: "waiting", waitingKind: "question" });
    expect(sdkLiveState({ ...live, waiting: "approval" }, activeSdk)).toEqual({
      label: "承認待ち", icon: "shield", tone: "waiting", waitingKind: "approval", toolName: "Bash",
    });
    expect(terminalLiveState({ ...live, fresh: false, waiting: "question" }, activeTerminal))
      .toEqual({ label: "回答待ち", icon: "message-question", tone: "waiting", waitingKind: "question" });
    expect(sdkLiveState({ ...live, waiting: "approval" }, question).waitingKind).toBe("approval");
  });

  it("中断の進行、中断済み、完了を区別する", () => {
    expect(sdkLiveState(live, { state: "stopping", progress: activeSdk.progress }))
      .toEqual({ label: "中断中", icon: "player-stop", tone: "stopping" });
    expect(sdkLiveState(live, { state: "idle", outcome: "interrupted" }))
      .toEqual({ label: "中断済み", icon: "player-stop", tone: "idle" });
    expect(sdkLiveState(live, { state: "idle", outcome: "success" }))
      .toEqual({ label: "完了", icon: "circle-check", tone: "done" });
  });

  it.each([
    ["接続待ち", "plug-connected-x", { ready: false, link: "offline" }],
    ["接続エラー", "plug-connected-x", { ready: false, link: "failed" }],
    ["停止中", "player-stop", { ready: false, link: "stopped" }],
    ["同期中", "clock", { fresh: false, waiting: undefined }],
    ["状態を確認中", "refresh", { recovery: "syncing" }],
    ["再接続中", "refresh", { ready: false, recovery: "reconnecting" }],
  ] as const)("以前の作業状態が残っていても「%s」では静止する", (label, icon, change) => {
    const context = { ...live, waiting: "approval" as const, ...change };
    const expected = { label, icon, tone: "stale" };
    expect(sdkLiveState(context, activeSdk)).toEqual(expected);
    expect(terminalLiveState(context, activeTerminal)).toEqual(expected);
  });

  it("agy のように端末プレビューが無い会話でも、ツール名・経過時間・更新鮮度を表示する", () => {
    const start = 10_000;
    const thinking = activityLiveDisplay(live, { active: true, phase: "thinking", startedAt: start, lastEventAt: start, toolCount: 0 }, {
      busy: true, nowMs: start + 12_000,
    });
    expect(thinking.state).toEqual({ label: "思考中", icon: "brain", tone: "working" });
    expect(thinking.metrics).toBe("12s · 最終更新 12s前");

    const tool = activityLiveDisplay(live, {
      active: true, phase: "tool", startedAt: start, lastEventAt: start + 64_000, lastToolLabel: "Bash: npm test", toolCount: 3,
    }, {
      busy: true, nowMs: start + 65_000,
    });
    expect(tool.state).toEqual({ label: "ツール実行中", icon: "code", tone: "working" });
    expect(tool.detail).toBe("Bash: npm test");
    expect(tool.metrics).toBe("1m 5s · ツール 3件 · 進行中");

    const responding = activityLiveDisplay(live, {
      active: true, phase: "responding", startedAt: start, lastEventAt: start + 70_000, toolCount: 3,
    }, {
      busy: true, nowMs: start + 71_000,
    });
    expect(responding.state).toEqual({ label: "応答中", icon: "messages", tone: "working" });
  });
});
