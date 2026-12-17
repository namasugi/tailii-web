import { describe, expect, it } from "vitest";
import {
  allowsJumpToLatest,
  canExpandLocalWindow,
  computeWindowTrim,
  expandedWindowCount,
  INITIAL_HISTORY_PAGE_SIZE,
  isAtBottom,
  isContentUnderfilled,
  isInHistoryPrefetchZone,
  isNearBottom,
  MOUNTED_SOFT_LIMIT,
  MOUNTED_TRIM_TARGET,
  resolveRestorablePosition,
  shouldExpandHistory,
  sliceHistoryWindow,
} from "../src/domain/chatHistoryWindow";

describe("chatHistoryWindow", () => {
  it("末尾基準の表示窓を切り出し、tailSkip で末尾側を外せる", () => {
    const rows = Array.from({ length: 100 }, (_, i) => `row-${i}`);
    expect(sliceHistoryWindow(rows, 24, 0)).toEqual(rows.slice(76, 100));
    expect(sliceHistoryWindow(rows, 48, 24)).toEqual(rows.slice(52, 76));
    expect(sliceHistoryWindow(rows, 200, 0)).toEqual(rows);
    expect(sliceHistoryWindow(rows, 10, 10)).toEqual([]);
  });

  it("初回表示・遡り判定のしきい値が iPhone クライアントと一致する", () => {
    expect(canExpandLocalWindow(24, 100)).toBe(true);
    expect(canExpandLocalWindow(100, 100)).toBe(false);
    expect(expandedWindowCount(24, 100)).toBe(48);
    expect(expandedWindowCount(90, 100)).toBe(100);

    expect(isNearBottom(890, 1500, 500, 0)).toBe(true); // distance = 110 < 120
    expect(isNearBottom(850, 1500, 500, 0)).toBe(false); // distance = 150 >= 120
    expect(isNearBottom(1000, 1500, 500, 10)).toBe(false); // tailSkip > 0 は常に末尾外

    expect(isAtBottom(990, 1500, 500, 0)).toBe(true); // distance = 10 <= 16
    expect(isAtBottom(970, 1500, 500, 0)).toBe(false); // distance = 30 > 16

    expect(isInHistoryPrefetchZone(500, 600)).toBe(true); // 500 < 900
    expect(isInHistoryPrefetchZone(950, 600)).toBe(false);
    expect(isContentUnderfilled(400, 600)).toBe(true);
    expect(isContentUnderfilled(800, 600)).toBe(false);
  });

  it("最新へボタンの表示条件は、読み込み中や末尾付近では false になる", () => {
    expect(allowsJumpToLatest({ nearBottom: false, hasRows: true, hidesHistory: false })).toBe(true);
    expect(allowsJumpToLatest({ nearBottom: true, hasRows: true, hidesHistory: false })).toBe(false);
    expect(allowsJumpToLatest({ nearBottom: false, hasRows: false, hidesHistory: false })).toBe(false);
    expect(allowsJumpToLatest({ nearBottom: false, hasRows: true, hidesHistory: true })).toBe(false);
  });

  it("手動スクロール前の初期配置では遡り読み込みを発火しない", () => {
    expect(shouldExpandHistory({
      inPrefetchZone: true,
      isAtTop: true,
      nearBottom: false,
      userHasScrolled: false,
      isRestoring: false,
      hidesHistory: false,
    })).toBe(false);

    expect(shouldExpandHistory({
      inPrefetchZone: true,
      isAtTop: false,
      nearBottom: true,
      userHasScrolled: true,
      isRestoring: false,
      hidesHistory: false,
    })).toBe(false);

    expect(shouldExpandHistory({
      inPrefetchZone: true,
      isAtTop: true,
      nearBottom: true,
      userHasScrolled: true,
      isRestoring: false,
      hidesHistory: false,
    })).toBe(true);
  });

  it("載せている行数が上限を超えたら遠い側を外し、末尾追従中は 1 ページへ戻す", () => {
    const shrunk = computeWindowTrim({
      visibleCount: 72,
      tailSkip: 0,
      total: 200,
      followsBottom: true,
      visibleAnchorIndex: 60,
      mountedCount: 72,
    });
    expect(shrunk).toEqual({
      visibleCount: INITIAL_HISTORY_PAGE_SIZE,
      tailSkip: 0,
      trimmedHead: 48,
      trimmedTail: 0,
    });

    const trimmedTail = computeWindowTrim({
      visibleCount: MOUNTED_SOFT_LIMIT + 10,
      tailSkip: 0,
      total: 300,
      followsBottom: false,
      visibleAnchorIndex: 5,
      mountedCount: MOUNTED_SOFT_LIMIT + 10,
    });
    expect(trimmedTail).toBeDefined();
    expect(trimmedTail!.visibleCount - trimmedTail!.tailSkip).toBe(MOUNTED_TRIM_TARGET);
    expect(trimmedTail!.trimmedTail).toBeGreaterThan(0);
    expect(trimmedTail!.trimmedHead).toBe(0);
  });

  it("保存済みの読み位置が窓内にあれば復元し、初回オープン（未保存）や窓外なら undefined を返す", () => {
    const rows = Array.from({ length: 60 }, (_, i) => ({ key: `text:m${i}` }));
    expect(resolveRestorablePosition(undefined, rows, r => r.key)).toBeUndefined();
    const restored = resolveRestorablePosition(
      { rowKey: "text:m20", offset: 12, visibleCount: 48, tailSkip: 0 },
      rows,
      r => r.key,
    );
    expect(restored).toMatchObject({ visibleCount: 48, tailSkip: 0 });
    expect(resolveRestorablePosition(
      { rowKey: "text:missing", offset: 0, visibleCount: 48, tailSkip: 0 },
      rows,
      r => r.key,
    )).toBeUndefined();
  });
});
