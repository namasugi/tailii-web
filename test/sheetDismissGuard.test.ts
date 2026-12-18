import { describe, expect, it } from "vitest";
import {
  bindSheetCancelGuard,
  createSheetCancelGuard,
  isBackdropOutsideSheet,
  type SheetCancelGuardScheduler,
} from "../src/components/sheetDismissGuard";

function createManualScheduler() {
  let nextId = 1;
  const tasks = new Map<number, () => void>();
  const scheduler: SheetCancelGuardScheduler = {
    schedule: (fn) => {
      const id = nextId++;
      tasks.set(id, fn);
      return id;
    },
    cancel: (handle) => {
      tasks.delete(handle);
    },
  };
  const flush = () => {
    const pending = [...tasks.values()];
    tasks.clear();
    for (const fn of pending) fn();
  };
  return { scheduler, flush, pendingCount: () => tasks.size };
}

describe("isBackdropOutsideSheet", () => {
  const fullWidthRect = { left: 0, right: 390, top: 80, bottom: 520, width: 390 };
  const desktopRect = { left: 260, right: 940, top: 0, bottom: 800, width: 680 };
  const tabletNarrowRect = { left: 154, right: 614, top: 0, bottom: 480, width: 460 };
  const bottomSheetRect = { left: 0, right: 390, top: 240, bottom: 520, width: 390 };

  it("dialog 以外のイベントターゲットは常に背景外とみなさない", () => {
    expect(isBackdropOutsideSheet({
      targetIsDialog: false,
      clientX: 10,
      clientY: 10,
      rect: desktopRect,
      viewportWidth: 1200,
      keyboardOpen: false,
      isBottomAnchored: false,
    })).toBe(false);
  });

  it("キーボード表示中は rect.bottom より下のタップを背景閉じ扱いしない", () => {
    // 全幅シートの下（仮想キーボード領域）
    expect(isBackdropOutsideSheet({
      targetIsDialog: true,
      clientX: 195,
      clientY: 650,
      rect: fullWidthRect,
      viewportWidth: 390,
      keyboardOpen: true,
      isBottomAnchored: false,
    })).toBe(false);

    // タブレット等で横余白があるシートでも、rect.bottom より下（キーボード端）なら閉じない
    expect(isBackdropOutsideSheet({
      targetIsDialog: true,
      clientX: 40,
      clientY: 640,
      rect: tabletNarrowRect,
      viewportWidth: 768,
      keyboardOpen: true,
      isBottomAnchored: false,
    })).toBe(false);

    // 下寄せシートでも rect.bottom より下（キーボード領域）なら閉じない
    expect(isBackdropOutsideSheet({
      targetIsDialog: true,
      clientX: 195,
      clientY: 650,
      rect: bottomSheetRect,
      viewportWidth: 390,
      keyboardOpen: true,
      isBottomAnchored: true,
    })).toBe(false);
  });

  it("キーボード表示中の全幅通常シートでは rect.top より上のタップも背景閉じ扱いしない（offsetTop 1フレーム遅延対策）", () => {
    expect(isBackdropOutsideSheet({
      targetIsDialog: true,
      clientX: 195,
      clientY: 20,
      rect: fullWidthRect,
      viewportWidth: 390,
      keyboardOpen: true,
      isBottomAnchored: false,
    })).toBe(false);

    // 1px の丸め誤差を含む全幅シート
    expect(isBackdropOutsideSheet({
      targetIsDialog: true,
      clientX: 195,
      clientY: 20,
      rect: { left: 1, right: 389, top: 80, bottom: 520, width: 388 },
      viewportWidth: 390,
      keyboardOpen: true,
      isBottomAnchored: false,
    })).toBe(false);
  });

  it("下寄せシートではキーボード表示中でも rect.top より上の背景タップで閉じる", () => {
    expect(isBackdropOutsideSheet({
      targetIsDialog: true,
      clientX: 195,
      clientY: 120,
      rect: bottomSheetRect,
      viewportWidth: 390,
      keyboardOpen: true,
      isBottomAnchored: true,
    })).toBe(true);
  });

  it("デスクトップの左右背景クリックは従来どおり閉じる", () => {
    expect(isBackdropOutsideSheet({
      targetIsDialog: true,
      clientX: 120,
      clientY: 400,
      rect: desktopRect,
      viewportWidth: 1200,
      keyboardOpen: false,
      isBottomAnchored: false,
    })).toBe(true);

    expect(isBackdropOutsideSheet({
      targetIsDialog: true,
      clientX: 1080,
      clientY: 400,
      rect: desktopRect,
      viewportWidth: 1200,
      keyboardOpen: true,
      isBottomAnchored: false,
    })).toBe(true);

    // シート内部クリックは閉じない
    expect(isBackdropOutsideSheet({
      targetIsDialog: true,
      clientX: 500,
      clientY: 400,
      rect: desktopRect,
      viewportWidth: 1200,
      keyboardOpen: false,
      isBottomAnchored: false,
    })).toBe(false);
  });

  it("キーボードが閉じているときは上下の背景タップで通常どおり閉じる", () => {
    expect(isBackdropOutsideSheet({
      targetIsDialog: true,
      clientX: 195,
      clientY: 20,
      rect: fullWidthRect,
      viewportWidth: 390,
      keyboardOpen: false,
      isBottomAnchored: false,
    })).toBe(true);

    expect(isBackdropOutsideSheet({
      targetIsDialog: true,
      clientX: 195,
      clientY: 650,
      rect: fullWidthRect,
      viewportWidth: 390,
      keyboardOpen: false,
      isBottomAnchored: false,
    })).toBe(true);
  });
});

describe("createSheetCancelGuard / bindSheetCancelGuard", () => {
  it("IME 変換中（compositionstart 〜 compositionend）の cancel を抑止する", () => {
    const { scheduler, flush } = createManualScheduler();
    const guard = createSheetCancelGuard(scheduler);

    expect(guard.shouldSuppressCancel()).toBe(false);

    guard.onCompositionStart();
    expect(guard.shouldSuppressCancel()).toBe(true);

    // compositionend 直後（Safari などで cancel が直後に続くケース）も次フレームまで抑止
    guard.onCompositionEnd();
    expect(guard.shouldSuppressCancel()).toBe(true);

    // 次フレーム以降は通常の Escape で閉じられる
    flush();
    expect(guard.shouldSuppressCancel()).toBe(false);

    guard.dispose();
  });

  it("compositionend の直後に Escape keydown -> cancel が来る順序（WebKit 等）でも閉じない", () => {
    const { scheduler, flush } = createManualScheduler();
    const guard = createSheetCancelGuard(scheduler);

    guard.onCompositionStart();
    guard.onCompositionEnd();
    guard.onKeyDown({ key: "Escape", isComposing: false, keyCode: 27 });
    expect(guard.shouldSuppressCancel()).toBe(true);

    flush();
    // 変換終了後の2回目の通常 Escape は閉じる
    guard.onKeyDown({ key: "Escape", isComposing: false, keyCode: 27 });
    expect(guard.shouldSuppressCancel()).toBe(false);

    guard.dispose();
  });

  it("keydown で isComposing: true または keyCode: 229 の Escape を検知したら cancel を抑止する", () => {
    const { scheduler, flush } = createManualScheduler();
    const guard = createSheetCancelGuard(scheduler);

    guard.onKeyDown({ key: "Escape", isComposing: true, keyCode: 27 });
    expect(guard.shouldSuppressCancel()).toBe(true);
    flush();
    expect(guard.shouldSuppressCancel()).toBe(false);

    guard.onKeyDown({ key: "Escape", isComposing: false, keyCode: 229 });
    expect(guard.shouldSuppressCancel()).toBe(true);
    flush();
    expect(guard.shouldSuppressCancel()).toBe(false);

    guard.onKeyDown({ key: "Process", isComposing: false, keyCode: 229 });
    expect(guard.shouldSuppressCancel()).toBe(true);
    flush();
    expect(guard.shouldSuppressCancel()).toBe(false);

    guard.dispose();
  });

  it("非変換中の通常 Escape では cancel を抑止しない", () => {
    const { scheduler } = createManualScheduler();
    const guard = createSheetCancelGuard(scheduler);

    guard.onKeyDown({ key: "Escape", isComposing: false, keyCode: 27 });
    expect(guard.shouldSuppressCancel()).toBe(false);

    guard.dispose();
  });

  it("compositionend が欠落しても focusout でガードが解除され後続の cancel を抑止しない", () => {
    const { scheduler, pendingCount } = createManualScheduler();
    const guard = createSheetCancelGuard(scheduler);

    guard.onCompositionStart();
    expect(guard.shouldSuppressCancel()).toBe(true);

    // compositionend なしで focusout が来た場合は即座にリセットする
    guard.onFocusOut();
    expect(guard.shouldSuppressCancel()).toBe(false);
    expect(pendingCount()).toBe(0);

    // compositionend 後のスケジュール済みクリアも focusout でキャンセルされる
    guard.onCompositionStart();
    guard.onCompositionEnd();
    expect(pendingCount()).toBe(1);
    guard.onFocusOut();
    expect(guard.shouldSuppressCancel()).toBe(false);
    expect(pendingCount()).toBe(0);

    guard.dispose();
  });

  it("compositionend が欠落した後に明示的な非変換 Escape が来たら固着を解除する", () => {
    const { scheduler } = createManualScheduler();
    const guard = createSheetCancelGuard(scheduler);

    guard.onCompositionStart();
    expect(guard.shouldSuppressCancel()).toBe(true);

    guard.onKeyDown({ key: "Escape", isComposing: false, keyCode: 27 });
    expect(guard.shouldSuppressCancel()).toBe(false);

    guard.dispose();
  });

  it("bindSheetCancelGuard はキャプチャ登録し focusout 解除および dispose でリスナーと予定タスクを解除する", () => {
    const { scheduler, pendingCount } = createManualScheduler();
    const listeners = new Map<string, Set<EventListener>>();
    const target = {
      addEventListener(type: string, listener: EventListener) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(listener);
      },
      removeEventListener(type: string, listener: EventListener) {
        listeners.get(type)?.delete(listener);
      },
    };
    const emit = (type: string, event: Record<string, unknown> = {}) => {
      for (const listener of listeners.get(type) ?? []) {
        listener(event as unknown as Event);
      }
    };

    const guard = bindSheetCancelGuard(target, scheduler);
    emit("compositionstart");
    expect(guard.shouldSuppressCancel()).toBe(true);
    emit("focusout");
    expect(guard.shouldSuppressCancel()).toBe(false);

    emit("compositionstart");
    emit("compositionend");
    expect(pendingCount()).toBe(1);

    guard.dispose();
    expect(pendingCount()).toBe(0);
    expect(guard.shouldSuppressCancel()).toBe(false);
    expect(listeners.get("compositionstart")?.size ?? 0).toBe(0);
    expect(listeners.get("compositionend")?.size ?? 0).toBe(0);
    expect(listeners.get("focusout")?.size ?? 0).toBe(0);
    expect(listeners.get("keydown")?.size ?? 0).toBe(0);
  });
});
