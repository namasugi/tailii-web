// chatHistoryWindow.ts
// iPhone クライアント（ChatHistoryWindow / ChatScrollDecision / ChatScrollMemory）と同等の
// 表示窓・末尾追従・最下段ジャンプ・読み位置保持の純ロジック。

/** 初回表示・1 ページの表示窓件数（iPhone `ChatLogModel.initialHistoryPageSize` / `ChatHistoryWindow.pageSize` と統一）。 */
export const INITIAL_HISTORY_PAGE_SIZE = 24;

/** 遡り読み込み 1 回あたりの取得件数（iPhone `ChatLogModel.olderHistoryPageSize` と統一）。 */
export const OLDER_HISTORY_PAGE_SIZE = 48;

/** DOM に載せておく行数の上限の目安（超えたら可視範囲から遠い側を `MOUNTED_TRIM_TARGET` まで外す）。 */
export const MOUNTED_SOFT_LIMIT = 96;

/** 上限を超えたときに残す行数（上限との差 24 行が外す・足すの繰り返しを防ぐ遊びになる）。 */
export const MOUNTED_TRIM_TARGET = 72;

/** 最新を追っているとき、遡って広げた窓を 1 ページへ戻すしきい値。 */
export const FOLLOWING_SHRINK_THRESHOLD = INITIAL_HISTORY_PAGE_SIZE * 2;

/** 末尾付近とみなす距離（px, iPhone `ChatScrollDecision.nearBottomThreshold` = 120）。 */
export const NEAR_BOTTOM_THRESHOLD_PX = 120;

/** 最下段にいるとみなす許容距離（px, iPhone `ChatScrollDecision.userAtBottomTolerance` = 16）。 */
export const USER_AT_BOTTOM_TOLERANCE_PX = 16;

/** 本当の最上部とみなす距離（px, iPhone `ChatScrollDecision.historyTopThreshold` = 60）。 */
export const HISTORY_TOP_THRESHOLD_PX = 60;

/** 過去・未来の先読みを始める距離（可視高さの倍率, iPhone `ChatScrollDecision.historyPrefetchScreens` = 1.5）。 */
export const HISTORY_PREFETCH_SCREENS = 1.5;

/** 「最新へ」ボタンを出すまでの待ち（ms, 隠すのは即時。iPhone `jumpToLatestShowDelay` = 250ms）。 */
export const JUMP_TO_LATEST_SHOW_DELAY_MS = 250;

/** 初期表示・末尾載せ直し後の多段寄せ直しタイミング（ms, iPhone `reanchorDelaysMs` と統一）。 */
export const REANCHOR_DELAYS_MS = [50, 250, 750] as const;

/** 会話切替や再接続をまたいで引き継ぐ読み位置（末尾にいるときは記録を消す）。 */
export interface ChatReadingPosition {
  rowKey: string;
  /** 可視上端から対象行の上端までのオフセット（`row.offsetTop - scrollTop`）。 */
  offset: number;
  visibleCount: number;
  tailSkip: number;
}

/**
 * 末尾から `visibleCount` 件のうち、末尾側の `tailSkip` 件を除いた表示窓を切り出す。
 * `tailSkip === 0` なら直近 `visibleCount` 件。
 */
export function sliceHistoryWindow<T>(rows: readonly T[], visibleCount: number, tailSkip: number): T[] {
  const skip = Math.max(0, Math.floor(tailSkip));
  const count = Math.max(0, Math.floor(visibleCount)) - skip;
  if (count <= 0 || rows.length === 0) return [];
  const end = Math.max(0, rows.length - skip);
  const start = Math.max(0, end - count);
  return rows.slice(start, end);
}

/** ローカルにまだ表示窓より古い行が残っているか。 */
export function canExpandLocalWindow(visibleCount: number, total: number): boolean {
  return visibleCount < total;
}

/** 1 ページぶん拡張した表示件数（総数を超えない）。 */
export function expandedWindowCount(
  visibleCount: number,
  total: number,
  pageSize = INITIAL_HISTORY_PAGE_SIZE,
): number {
  return Math.min(total, Math.max(0, visibleCount) + pageSize);
}

/** 可視下端から内容の最下部までの距離（px）。内容が画面に収まる場合は 0 以下。 */
export function distanceFromBottom(scrollTop: number, scrollHeight: number, clientHeight: number): number {
  if (!Number.isFinite(scrollTop) || !Number.isFinite(scrollHeight) || !Number.isFinite(clientHeight)) return 0;
  return scrollHeight - clientHeight - scrollTop;
}

/** 末尾付近にいるか（末尾側を外している間は最新行が最下段にないので常に false）。 */
export function isNearBottom(
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number,
  tailSkip: number,
): boolean {
  return tailSkip === 0 && distanceFromBottom(scrollTop, scrollHeight, clientHeight) < NEAR_BOTTOM_THRESHOLD_PX;
}

/** 最下段（許容距離以内）にいるか。 */
export function isAtBottom(
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number,
  tailSkip: number,
): boolean {
  return tailSkip === 0 && distanceFromBottom(scrollTop, scrollHeight, clientHeight) <= USER_AT_BOTTOM_TOLERANCE_PX;
}

/** 「最新へ」ボタンを出してよいか（上へ遡っているときだけ。読み込み中・空のときは出さない）。 */
export function allowsJumpToLatest(opts: {
  nearBottom: boolean;
  hasRows: boolean;
  hidesHistory: boolean;
}): boolean {
  return !opts.nearBottom && opts.hasRows && !opts.hidesHistory;
}

/** 可視上端が過去メッセージの先読み範囲（最上部から 1.5 画面以内）にあるか。 */
export function isInHistoryPrefetchZone(scrollTop: number, clientHeight: number): boolean {
  return scrollTop < Math.max(HISTORY_TOP_THRESHOLD_PX, clientHeight * HISTORY_PREFETCH_SCREENS);
}

/** 可視下端が末尾側の足し直し先読み範囲（載せている行の下端から 1.5 画面以内）にあるか。 */
export function isInTailPrefetchZone(bottomDistance: number, clientHeight: number): boolean {
  return bottomDistance < Math.max(HISTORY_TOP_THRESHOLD_PX, clientHeight * HISTORY_PREFETCH_SCREENS);
}

/** 表示窓の内容が可視領域を埋めていないか（スクロールできず遡り読み込みが発火しない状態）。 */
export function isContentUnderfilled(scrollHeight: number, clientHeight: number): boolean {
  return clientHeight > 0 && scrollHeight > 0 && scrollHeight <= clientHeight + 1;
}

/** 利用者のスクロールで過去メッセージを 1 ページ足すか（iPhone `ChatScrollDecision.shouldExpandHistory` 準拠）。 */
export function shouldExpandHistory(opts: {
  inPrefetchZone: boolean;
  isAtTop: boolean;
  nearBottom: boolean;
  userHasScrolled: boolean;
  isRestoring: boolean;
  hidesHistory: boolean;
}): boolean {
  return (
    opts.inPrefetchZone
    && opts.userHasScrolled
    && !opts.isRestoring
    && !opts.hidesHistory
    && (!opts.nearBottom || opts.isAtTop)
  );
}

export interface WindowTrimResult {
  visibleCount: number;
  tailSkip: number;
  trimmedHead: number;
  trimmedTail: number;
}

/**
 * 載せている行数が上限を超えていたら、可視範囲から遠い側を外した件数を返す。
 * 最新を追っているときは 1 ページへ戻す。変更不要なら `undefined`。
 */
export function computeWindowTrim(opts: {
  visibleCount: number;
  tailSkip: number;
  total: number;
  followsBottom: boolean;
  /** 可視上端の行が現在の表示窓の先頭から何番目か（0 始まり）。 */
  visibleAnchorIndex: number;
  /** 現在の表示窓の行数。 */
  mountedCount: number;
}): WindowTrimResult | undefined {
  const { visibleCount, tailSkip, total, followsBottom, visibleAnchorIndex, mountedCount } = opts;
  const clampedVisible = Math.min(Math.max(visibleCount, 0), total);
  const clampedSkip = Math.min(Math.max(tailSkip, 0), clampedVisible);
  const actualMounted = Math.min(mountedCount, clampedVisible - clampedSkip);

  if (followsBottom && clampedSkip === 0) {
    if (actualMounted <= FOLLOWING_SHRINK_THRESHOLD) return undefined;
    const nextVisible = Math.min(total, INITIAL_HISTORY_PAGE_SIZE);
    const trimmedHead = clampedVisible - nextVisible;
    if (trimmedHead <= 0) return undefined;
    return { visibleCount: nextVisible, tailSkip: 0, trimmedHead, trimmedTail: 0 };
  }

  if (actualMounted <= MOUNTED_SOFT_LIMIT) return undefined;

  const excess = actualMounted - MOUNTED_TRIM_TARGET;
  const safeAnchor = Math.min(Math.max(0, visibleAnchorIndex), Math.max(0, actualMounted - 1));
  // 可視行の前後 1 ページ分は残して外す（外した直後に足し直さない遊び）。
  const guardRows = INITIAL_HISTORY_PAGE_SIZE;
  const headTrimmable = Math.max(0, safeAnchor - guardRows);
  const tailTrimmable = Math.max(0, actualMounted - 1 - safeAnchor - guardRows);

  let trimmedHead = 0;
  let trimmedTail = 0;
  if (tailTrimmable >= headTrimmable) {
    trimmedTail = Math.min(excess, tailTrimmable);
    trimmedHead = Math.min(excess - trimmedTail, headTrimmable);
  } else {
    trimmedHead = Math.min(excess, headTrimmable);
    trimmedTail = Math.min(excess - trimmedHead, tailTrimmable);
  }
  if (trimmedHead === 0 && trimmedTail === 0) return undefined;

  return {
    visibleCount: clampedVisible - trimmedHead,
    tailSkip: clampedSkip + trimmedTail,
    trimmedHead,
    trimmedTail,
  };
}

/**
 * 記録した読み位置が、復元後の表示窓に含まれるならそのまま返し、含まれなければ `undefined`（最下段へ）。
 */
export function resolveRestorablePosition<T>(
  saved: ChatReadingPosition | undefined,
  rows: readonly T[],
  keyOf: (row: T) => string,
): { position: ChatReadingPosition; visibleCount: number; tailSkip: number } | undefined {
  if (!saved || rows.length === 0) return undefined;
  const visibleCount = Math.min(
    Math.max(saved.visibleCount, INITIAL_HISTORY_PAGE_SIZE),
    Math.max(rows.length, INITIAL_HISTORY_PAGE_SIZE),
  );
  const tailSkip = Math.min(Math.max(0, saved.tailSkip), Math.max(0, visibleCount - 1));
  const windowRows = sliceHistoryWindow(rows, visibleCount, tailSkip);
  if (!windowRows.some(row => keyOf(row) === saved.rowKey)) return undefined;
  return { position: saved, visibleCount, tailSkip };
}
