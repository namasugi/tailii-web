// webVersion.ts — 開いている画面と、動いている Web サーバーの版の食い違いを直す
//
// Web サーバーが新しい版へ入れ替わっても、開いたままのタブは前の版の画面のまま動く。
// 版が違うと分かったら読み込み直す。入力の途中の文は保存していないので、文が入っている間は待つ。

declare const __TAILII_WEB_VERSION__: string | undefined;
declare const __TAILII_WEB_BUILD_ID__: string | undefined;

/** この画面をビルドしたときの版。開発サーバーとテストでは undefined（食い違いを見ない）。 */
export const clientVersion: string | undefined =
  typeof __TAILII_WEB_VERSION__ === "string" ? __TAILII_WEB_VERSION__ : undefined;

/** この画面のビルド識別子。同一 version の再ビルドも PWA 復帰時に検知する。 */
export const clientBuildId: string | undefined =
  typeof __TAILII_WEB_BUILD_ID__ === "string" ? __TAILII_WEB_BUILD_ID__ : undefined;

const reloadedKey = "tailii.web.reloadedFor";
const preloadReloadKey = "tailii.web.preloadReloadAt";
const RETRY_MS = 30_000;

export interface ReloadEnvironment {
  clientVersion: string | undefined;
  clientBuildId?: string | undefined;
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
    clientBuildId,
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
    observe(serverVersion: string | undefined, serverBuildId?: string): void {
      const versionChanged = Boolean(environment.clientVersion && serverVersion && serverVersion !== environment.clientVersion);
      const buildChanged = Boolean(environment.clientBuildId && serverBuildId && serverBuildId !== environment.clientBuildId);
      if (!versionChanged && !buildChanged) {
        wanted = undefined;
        settle();
        return;
      }
      const targetToken = serverBuildId || serverVersion;
      if (!targetToken) return;
      let already: string | null | undefined;
      try { already = environment.storage?.getItem(reloadedKey); } catch { already = undefined; }
      if (already === targetToken) return;
      wanted = targetToken;
      attempt();
    },
    dispose: () => { wanted = undefined; settle(); },
  };
}

/**
 * PWA の前面復帰時（visibilitychange / bfcache pageshow）に `/health` を no-store で照会し、
 * 新しいビルドへ切り替わっていればリロードする。また動的チャンクの 404（`vite:preloadError`）でも 1 回だけ復帰する。
 */
export function installPwaUpdateHooks(
  observe: (serverVersion: string | undefined, serverBuildId?: string) => void,
): () => void {
  if (typeof window === "undefined" || typeof document === "undefined") return () => {};
  let inFlight = false;
  let lastCheckAt = 0;

  const checkHealth = () => {
    if (!clientVersion && !clientBuildId) return;
    const now = Date.now();
    if (inFlight || now - lastCheckAt < 5_000) return;
    inFlight = true;
    lastCheckAt = now;
    void fetch("/health", { cache: "no-store" })
      .then(res => res.ok ? res.json() : undefined)
      .then((data: { version?: unknown; buildId?: unknown } | undefined) => {
        if (!data) return;
        const version = typeof data.version === "string" ? data.version : undefined;
        const buildId = typeof data.buildId === "string" ? data.buildId : undefined;
        observe(version, buildId);
      })
      .catch(() => undefined)
      .finally(() => { inFlight = false; });
  };

  const onVisibility = () => {
    if (document.visibilityState === "visible") checkHealth();
  };
  const onPageShow = (event: PageTransitionEvent) => {
    if (event.persisted) checkHealth();
  };
  const onPreloadError = (event: Event) => {
    // オフライン時の読み込み失敗でページ全体を飛ばさない。
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    // 更新直後に古い遅延読み込みチャンクが 404 になった場合、10 秒に 1 回を上限に最新へリロードする。
    let canReload = false;
    try {
      const prev = Number(sessionStorage.getItem(preloadReloadKey) ?? "0");
      if (Date.now() - prev < 10_000) return;
      sessionStorage.setItem(preloadReloadKey, String(Date.now()));
      canReload = true;
    } catch {
      // sessionStorage が使えない環境では無限ループを避け、/health 照会で更新確認できたときだけ切り替える。
      checkHealth();
      return;
    }
    if (!canReload) return;
    event.preventDefault();
    location.reload();
  };

  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("pageshow", onPageShow);
  window.addEventListener("vite:preloadError", onPreloadError);
  return () => {
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("pageshow", onPageShow);
    window.removeEventListener("vite:preloadError", onPreloadError);
  };
}
