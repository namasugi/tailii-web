// webVersion.ts — 開いている画面と、動いている Web サーバーの版の食い違いを直す
//
// Web サーバーが新しい版へ入れ替わっても、開いたままのタブは前の版の画面のまま動く。
// 版が違うと分かったら読み込み直す。入力の途中の文は保存していないので、文が入っている間は待つ。

declare const __TAILII_WEB_VERSION__: string | undefined;

/** この画面をビルドしたときの版。開発サーバーとテストでは undefined（食い違いを見ない）。 */
export const clientVersion: string | undefined =
  typeof __TAILII_WEB_VERSION__ === "string" ? __TAILII_WEB_VERSION__ : undefined;

const reloadedKey = "tailii.web.reloadedFor";
const RETRY_MS = 30_000;

export interface ReloadEnvironment {
  clientVersion: string | undefined;
  /** 入力の途中の文があるか。 */
  hasUnsavedInput: () => boolean;
  isHidden: () => boolean;
  reload: () => void;
  storage: Pick<Storage, "getItem" | "setItem"> | undefined;
  onVisibilityChange: (listener: () => void) => () => void;
  setTimeout: (callback: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
}

function browserEnvironment(): ReloadEnvironment {
  let storage: Storage | undefined;
  try { storage = globalThis.sessionStorage; } catch { storage = undefined; }
  return {
    clientVersion,
    hasUnsavedInput: () => [...document.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>(
      "textarea, input[type='text'], input:not([type])",
    )].some(field => field.value.trim() !== ""),
    isHidden: () => document.visibilityState === "hidden",
    reload: () => location.reload(),
    storage,
    onVisibilityChange: (listener) => {
      document.addEventListener("visibilitychange", listener);
      return () => document.removeEventListener("visibilitychange", listener);
    },
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
}

/**
 * サーバーの版を受け取るたびに呼ぶ。画面の版と違えば読み込み直す。
 * - 同じ版へ向けた読み込み直しは 1 回だけ（古い画面が配られ続けても繰り返さない）。
 * - 入力の途中の文があって画面が見えている間は待ち、文が無くなるか画面が隠れたときに読み込み直す。
 */
export function createVersionReloader(environment: ReloadEnvironment = browserEnvironment()) {
  let wanted: string | undefined;
  let timer: unknown;
  let stopWatching: (() => void) | undefined;

  function settle(): void {
    environment.clearTimeout(timer);
    timer = undefined;
    stopWatching?.();
    stopWatching = undefined;
  }

  function attempt(): void {
    if (wanted === undefined) return;
    if (environment.hasUnsavedInput() && !environment.isHidden()) {
      stopWatching ??= environment.onVisibilityChange(attempt);
      environment.clearTimeout(timer);
      timer = environment.setTimeout(attempt, RETRY_MS);
      return;
    }
    const version = wanted;
    wanted = undefined;
    settle();
    try { environment.storage?.setItem(reloadedKey, version); } catch { /* 保存できなくても読み込み直す。 */ }
    environment.reload();
  }

  return {
    /** 読み込み直しを待っているか。 */
    pending: () => wanted !== undefined,
    observe(serverVersion: string | undefined): void {
      if (!environment.clientVersion || !serverVersion || serverVersion === environment.clientVersion) {
        wanted = undefined;
        settle();
        return;
      }
      let already: string | null | undefined;
      try { already = environment.storage?.getItem(reloadedKey); } catch { already = undefined; }
      if (already === serverVersion) return;
      wanted = serverVersion;
      attempt();
    },
    dispose: () => { wanted = undefined; settle(); },
  };
}
