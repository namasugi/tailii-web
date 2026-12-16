type Browser = Pick<Window, "addEventListener" | "removeEventListener"> & {
  history: Pick<History, "state" | "pushState" | "go">;
  location: Pick<Location, "href">;
};
type Dismiss = (immediate?: boolean) => boolean;

interface ConversationEntry {
  tailiiConversation: string;
  depth: number;
}

export function createConversationHistory(browser: Browser, hide: () => void) {
  const documentId = Math.random().toString(36);
  let sequence = 0;
  let navigation: { id: string; url: string } | undefined;
  let visible = false;
  let restore: (() => boolean) | undefined;
  const sheets = new Map<number, Dismiss>();
  const pendingSheets = new Set<() => void>();
  let pendingOpen: (() => void) | undefined;
  let backTimer: ReturnType<typeof setTimeout> | undefined;

  function depth(state: unknown): number {
    if (!navigation || navigation.url !== browser.location.href || !state || typeof state !== "object") return 0;
    const entry = state as Partial<ConversationEntry>;
    return entry.tailiiConversation === navigation.id && typeof entry.depth === "number"
      && Number.isSafeInteger(entry.depth) && entry.depth > 0 ? entry.depth : 0;
  }

  function currentDepth(): number {
    try {
      return depth(browser.history.state);
    } catch {
      return 0;
    }
  }

  function push(id: string, level: number): boolean {
    try {
      // URL と元のエントリの state はそのまま残す。会話 ID は履歴に保存しない。
      browser.history.pushState({ tailiiConversation: id, depth: level } satisfies ConversationEntry, "");
      return true;
    } catch {
      return false;
    }
  }

  function pushRoot(): number {
    const id = `${documentId}:${++sequence}`;
    navigation = push(id, 1) ? { id, url: browser.location.href } : undefined;
    return navigation ? 1 : 0;
  }

  function flushPending(): void {
    const next = pendingOpen;
    pendingOpen = undefined;
    next?.();
    for (const register of pendingSheets) register();
    pendingSheets.clear();
  }

  function backToVisible(): void {
    if (backTimer !== undefined) return;
    const delta = Math.max(visible ? 1 : 0, ...sheets.keys()) - currentDepth();
    if (delta >= 0) return;
    try {
      // go() は非同期で、ブラウザーに拒否された場合はイベントが来ないことがある。
      backTimer = setTimeout(() => {
        backTimer = undefined;
        flushPending();
      }, 500);
      browser.history.go(delta);
    } catch {
      clearTimeout(backTimer);
      backTimer = undefined;
      flushPending();
    }
  }

  function hideConversation(): void {
    if (!visible) return;
    visible = false;
    // 親と一緒に消えるシートは自身の後始末で登録を外す。
    // 2 列の一覧から開いた設定などは会話を閉じたあとも履歴に残る。
    hide();
  }

  function onPop(event: PopStateEvent): void {
    clearTimeout(backTimer);
    backTimer = undefined;
    const level = depth(event.state);
    for (const [sheetLevel, dismiss] of [...sheets].reverse()) {
      if (sheetLevel <= level) break;
      sheets.delete(sheetLevel);
      dismiss(true);
    }
    if (!level) {
      hideConversation();
    } else if (!visible && restore) {
      visible = true;
      if (!restore()) {
        visible = false;
        restore = undefined;
      }
    }
    // 閉じたシートや明示的に閉じた会話への「進む」は表示中の位置に戻す。
    backToVisible();
    if (backTimer === undefined) flushPending();
  }

  function open(show: () => void, reopen: () => boolean): void {
    if (backTimer !== undefined) {
      pendingOpen = () => open(show, reopen);
      return;
    }
    if (!currentDepth()) pushRoot();
    restore = reopen;
    visible = true;
    show();
  }

  function close(): void {
    pendingOpen = undefined;
    restore = undefined;
    hideConversation();
    backToVisible();
  }

  function registerSheet(dismiss: Dismiss): () => void {
    let level = 0;
    const register = () => {
      const parent = currentDepth();
      if (visible || sheets.size) {
        if (parent && navigation && push(navigation.id, parent + 1)) level = parent + 1;
      } else {
        restore = undefined;
        // go() が拒否されて残った既存の位置は、新しいシートにも使える。
        level = parent || pushRoot();
      }
      if (level) sheets.set(level, dismiss);
    };
    if (backTimer === undefined) register();
    else pendingSheets.add(register);
    return () => {
      pendingSheets.delete(register);
      if (sheets.get(level) !== dismiss) return;
      sheets.delete(level);
      backToVisible();
    };
  }

  function listen(): () => void {
    browser.addEventListener("popstate", onPop);
    return () => {
      browser.removeEventListener("popstate", onPop);
      clearTimeout(backTimer);
      backTimer = undefined;
      navigation = undefined;
      pendingOpen = undefined;
      pendingSheets.clear();
      sheets.clear();
    };
  }

  return { open, close, registerSheet, listen };
}
