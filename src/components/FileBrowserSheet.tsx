import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { For, Show } from "@solidjs/web";
import { t } from "../i18n/locale";
import { formatAttachmentBytes } from "../domain/chatAttachments";
import type { FileEntry } from "../protocol/workspaceWire";
import {
  classifyFileName, joinHostPath, MAX_FILE_BROWSER_TABS, parentDirPath, relativeToRoot,
  type FileBrowserStore,
} from "../stores/fileBrowserStore";
import { basenameFromPath, type ImageGalleryItem } from "../stores/imagePreviewStore";
import { ApiIcon } from "./ApiIcon";
import { Sheet } from "./Sheet";
import { SignalSpinner, UiIcon } from "./UiIcon";
import "./fileBrowser.css";

const INITIAL_VISIBLE_LINES = 500;
const LINES_STEP = 1000;

export interface FileBrowserSheetProps {
  store: FileBrowserStore;
  onMinimize: () => void;
  onOpenImages: (items: ImageGalleryItem[], index: number, tabId?: string) => void;
  onOpenMedia: (path: string, playlist: { path: string; name: string; kind: "video" | "audio" }[]) => void;
  onOpenHtml: (path: string) => void;
  onInsertPath?: (path: string) => void;
}

function renderMarkdownBlocks(markdown: string) {
  const lines = markdown.replaceAll("\r\n", "\n").split("\n");
  const blocks: ({ kind: "h"; level: number; text: string } | { kind: "code"; text: string } | { kind: "li"; text: string } | { kind: "p"; text: string })[] = [];
  let inCode = false;
  let codeLines: string[] = [];
  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      if (inCode) {
        blocks.push({ kind: "code", text: codeLines.join("\n") });
        codeLines = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({ kind: "h", level: heading[1]!.length, text: heading[2]! });
    } else if (/^[-*+]\s+/.test(line.trim())) {
      blocks.push({ kind: "li", text: line.trim().replace(/^[-*+]\s+/, "") });
    } else if (line.trim()) {
      blocks.push({ kind: "p", text: line });
    }
  }
  if (inCode && codeLines.length) blocks.push({ kind: "code", text: codeLines.join("\n") });
  return blocks;
}

function EntryKindIcon(props: { kind: string; size?: number }) {
  const size = () => props.size ?? 16;
  switch (props.kind) {
    case "dir": return <ApiIcon name="folder" size={size()} />;
    case "image": return <ApiIcon name="photo" size={size()} />;
    case "video": return <UiIcon name="video" size={size()} />;
    case "audio": return <UiIcon name="audio" size={size()} />;
    case "html": return <UiIcon name="file-html" size={size()} />;
    case "markdown": return <UiIcon name="markdown" size={size()} />;
    default: return <ApiIcon name="file-text" size={size()} />;
  }
}

function FilePreviewImage(props: { url: string; path: string; onExpand: () => void }) {
  const [failed, setFailed] = createSignal(false);
  createEffect(() => props.url, () => {
    setFailed(false);
  });
  return (
    <div class="fb-image-box">
      <Show when={!failed()} fallback={<ApiIcon name="photo" size={28} />}>
        <img src={props.url} alt={basenameFromPath(props.path)} onError={() => setFailed(true)} />
      </Show>
      <button type="button" class="action-button fb-icon-label-btn" onClick={props.onExpand}>
        <UiIcon name="expand" size={15} /><span>{t("拡大", "Expand")}</span>
      </button>
    </div>
  );
}

export function FileBrowserSheet(props: FileBrowserSheetProps) {
  const [copiedMsg, setCopiedMsg] = createSignal<string>();
  const [visibleLines, setVisibleLines] = createSignal(INITIAL_VISIBLE_LINES);
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  let scrollLineRaf: number | undefined;
  let previewScroller: HTMLDivElement | undefined;

  const tab = () => props.store.activeTab();
  const preview = () => tab()?.preview;
  const previewContent = () => preview()?.content;
  const codeLines = createMemo(() => {
    const content = previewContent();
    return content !== undefined ? content.replaceAll("\r\n", "\n").split("\n") : [];
  });
  const markdownBlocks = createMemo(() => {
    const cur = preview();
    if (!cur || cur.kind !== "text" || cur.content === undefined || cur.rawMarkdown || classifyFileName(cur.path) !== "markdown") {
      return [];
    }
    return renderMarkdownBlocks(cur.content);
  });

  onCleanup(() => {
    clearTimeout(searchTimer);
    clearTimeout(copyTimer);
    if (scrollLineRaf !== undefined) cancelAnimationFrame(scrollLineRaf);
  });

  createEffect(
    () => `${tab()?.id ?? ""}\0${preview()?.path ?? ""}\0${preview()?.line ?? ""}`,
    () => {
      setVisibleLines(Math.max(INITIAL_VISIBLE_LINES, (preview()?.line ?? 0) + 80));
    },
  );

  createEffect(() => {
    const current = preview();
    return current && !current.loading ? current.line : undefined;
  }, (line) => {
    if (!line) return;
    if (line > visibleLines()) setVisibleLines(line + 80);
    if (scrollLineRaf !== undefined) cancelAnimationFrame(scrollLineRaf);
    scrollLineRaf = requestAnimationFrame(() => {
      scrollLineRaf = undefined;
      const target = previewScroller?.querySelector<HTMLElement>(`[data-line="${line}"]`);
      target?.scrollIntoView({ block: "center" });
    });
  });

  function notifyCopy(text: string): void {
    clearTimeout(copyTimer);
    setCopiedMsg(text);
    copyTimer = setTimeout(() => setCopiedMsg(undefined), 1500);
  }

  async function copyText(value: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(value);
      notifyCopy(t("コピー", "Copied"));
    } catch {
      notifyCopy(t("失敗", "Failed"));
    }
  }

  function handleEntryOpen(entry: FileEntry): void {
    const current = tab();
    if (!current) return;
    const isSearch = !!current.searchQuery.trim() && !!current.searchResults;
    const fullPath = isSearch ? joinHostPath(current.rootPath, entry.name) : joinHostPath(current.currentPath, entry.name);
    if (entry.kind === "dir") {
      void props.store.loadDirectory(current.id, fullPath);
      return;
    }
    const category = classifyFileName(entry.name);
    if (category === "image") {
      const siblings = props.store.siblingImages(current);
      const list = siblings.some(item => item.path === fullPath)
        ? siblings
        : [{ path: fullPath, name: basenameFromPath(fullPath) }];
      const items: ImageGalleryItem[] = list.map(item => ({
        id: `file:${item.path}`,
        title: item.name,
        path: item.path,
      }));
      const idx = Math.max(0, items.findIndex(item => item.path === fullPath));
      props.onOpenImages(items, idx, `files:${current.currentPath}`);
      return;
    }
    if (category === "video" || category === "audio") {
      const playlist = props.store.siblingMedia(current);
      const effective = playlist.some(item => item.path === fullPath)
        ? playlist
        : [{ path: fullPath, name: basenameFromPath(fullPath), kind: category }];
      props.onOpenMedia(fullPath, effective);
      return;
    }
    void props.store.loadFile(current.id, fullPath, undefined, entry.kind === "symlink");
  }

  function breadcrumbs(): { label: string; path: string }[] {
    const current = tab();
    if (!current) return [];
    const parts = current.currentPath.split("/").filter(Boolean);
    const crumbs = [{ label: "/", path: "/" }];
    let acc = "";
    for (const part of parts) {
      acc += `/${part}`;
      crumbs.push({ label: part, path: acc });
    }
    return crumbs.slice(-4);
  }

  return (
    <Sheet
      title={preview() ? basenameFromPath(preview()!.path) : basenameFromPath(tab()?.currentPath)}
      class="file-browser-sheet"
      swipeToDismiss="header"
      swipeDownToDismiss="header"
      onClose={() => {
        if (props.store.tabs().length > 1) props.onMinimize();
        else props.store.closeAll();
      }}
      header={(dismiss) => (
        <>
          <button type="button" class="icon-button" aria-label={t("最小化", "Minimize")} title={t("最小化", "Minimize")} onClick={() => props.onMinimize()}>
            <ApiIcon name="chevron-down" size={20} />
          </button>
          <Show when={preview()}>
            <button type="button" class="icon-button" aria-label={t("一覧に戻る", "Back to list")} title={t("戻る", "Back")}
              onClick={() => { const cur = tab(); if (cur) props.store.closePreview(cur.id); }}>
              <ApiIcon name="arrow-left" size={18} />
            </button>
          </Show>
          <h2 class="fb-header-title">
            {preview() ? basenameFromPath(preview()!.path) : basenameFromPath(tab()?.currentPath ?? "/")}
          </h2>
          <div class="sheet-actions">
            <Show when={!preview() && tab()}>
              {current => <>
                <button type="button" class="icon-button fb-hidden-btn" aria-label={t("隠しファイル切替", "Toggle hidden files")}
                  aria-pressed={current().showHidden ? "true" : "false"}
                  title={current().showHidden ? t("隠しファイルを非表示", "Hide hidden files") : t("隠しファイルを表示", "Show hidden files")}
                  onClick={() => props.store.toggleHidden(current().id)}>
                  <UiIcon name={current().showHidden ? "eye" : "eye-off"} size={18} />
                </button>
                <button type="button" class="icon-button" aria-label={t("再読み込み", "Reload")} title={t("再読み込み", "Reload")}
                  onClick={() => void props.store.loadDirectory(current().id, current().currentPath)}>
                  <ApiIcon name="refresh" size={18} />
                </button>
              </>}
            </Show>
            <Show when={preview()}>
              {current => (
                <button type="button" class="icon-button" aria-label={t("保存", "Download")} title={t("保存", "Download")}
                  onClick={() => void props.store.downloadFile(current().path)}>
                  <ApiIcon name="download" size={18} />
                </button>
              )}
            </Show>
            <button type="button" class="icon-button" aria-label={t("閉じる", "Close")} title={t("閉じる", "Close")} onClick={() => {
              const current = tab();
              if (current && props.store.tabs().length > 1) props.store.closeTab(current.id);
              else dismiss();
            }}>
              <ApiIcon name="x" size={18} />
            </button>
          </div>
        </>
      )}
    >
      <Show when={tab()}>
        {current => (
          <div class="fb-shell">
            <Show when={props.store.tabs().length > 1 || props.store.tabs().length < MAX_FILE_BROWSER_TABS}>
              <div class="fb-tabs" role="tablist" aria-label={t("タブ", "Tabs")} data-sheet-no-swipe="">
                <For each={props.store.tabs()}>{item => (
                  <div class="fb-tab" data-active={item.id === current().id ? "true" : undefined}>
                    <button type="button" role="tab" aria-selected={item.id === current().id ? "true" : "false"}
                      onClick={() => { clearTimeout(searchTimer); props.store.selectTab(item.id); }}>
                      {basenameFromPath(item.preview?.path ?? item.currentPath)}
                    </button>
                    <Show when={props.store.tabs().length > 1}>
                      <button type="button" class="fb-tab-close" aria-label={t("タブを閉じる", "Close tab")}
                        onClick={() => props.store.closeTab(item.id)}>
                        <ApiIcon name="x" size={12} />
                      </button>
                    </Show>
                  </div>
                )}</For>
                <Show when={props.store.tabs().length < MAX_FILE_BROWSER_TABS}>
                  <button type="button" class="fb-tab-add" aria-label={t("新しいタブ", "New tab")}
                    onClick={() => props.store.open(current().rootPath, { path: current().currentPath, newTab: true })}>
                    <ApiIcon name="plus" size={15} />
                  </button>
                </Show>
              </div>
            </Show>

            <Show when={copiedMsg()}>
              {msg => (
                <div class="fb-toast" role="status">
                  <ApiIcon name="check" size={13} />
                  <span>{msg()}</span>
                </div>
              )}
            </Show>

            <Show when={current().preview} fallback={
              <>
                <div class="fb-toolbar">
                  <button type="button" class="action-button fb-up" disabled={current().currentPath === "/"}
                    aria-label={t("親フォルダへ", "Parent folder")} onClick={() => void props.store.loadDirectory(current().id, parentDirPath(current().currentPath))}>
                    <UiIcon name="arrow-up" size={16} />
                  </button>
                  <nav class="fb-breadcrumbs mono" aria-label={t("パス", "Path")} data-sheet-no-swipe="">
                    <For each={breadcrumbs()}>{crumb => (
                      <button type="button" onClick={() => void props.store.loadDirectory(current().id, crumb.path)}>
                        {crumb.label}
                      </button>
                    )}</For>
                  </nav>
                </div>
                <div class="fb-search">
                  <ApiIcon name="search" size={15} class="fb-search-icon" />
                  <input
                    type="search"
                    placeholder={t("検索", "Search")}
                    aria-label={t("ファイル検索", "Search files")}
                    value={current().searchQuery}
                    onInput={event => {
                      const val = event.currentTarget.value;
                      const tabId = current().id;
                      props.store.setSearchQuery(tabId, val);
                      clearTimeout(searchTimer);
                      searchTimer = setTimeout(() => void props.store.search(tabId, val), 250);
                    }}
                  />
                  <Show when={current().searching}><SignalSpinner size={14} /></Show>
                </div>
                <Show when={current().error}>{error => <p class="error-message fb-err" role="alert">{error()}</p>}</Show>
                <Show when={current().loading} fallback={
                  <ul class="fb-list">
                    <For each={props.store.visibleEntries(current())} fallback={<li class="empty-state">{t("空", "Empty")}</li>}>
                      {entry => {
                        const isSearch = () => !!current().searchQuery.trim() && !!current().searchResults;
                        const fullPath = () => isSearch() ? joinHostPath(current().rootPath, entry.name) : joinHostPath(current().currentPath, entry.name);
                        const relPath = () => relativeToRoot(current().rootPath, fullPath());
                        const cat = () => entry.kind === "dir" ? "dir" : classifyFileName(entry.name);
                        return (
                          <li class="fb-row">
                            <button type="button" class="fb-entry-open" onClick={() => handleEntryOpen(entry)}>
                              <span class="fb-kind-icon" data-kind={cat()}>
                                <EntryKindIcon kind={cat()} size={16} />
                              </span>
                              <span class="fb-entry-name">{entry.name}</span>
                              <Show when={entry.gitStatus}>
                                {status => <span class="fb-git-badge mono">{status()}</span>}
                              </Show>
                              <Show when={entry.kind === "file"}>
                                <small class="mono muted">{formatAttachmentBytes(entry.size)}</small>
                              </Show>
                            </button>
                            <div class="fb-row-actions">
                              <Show when={cat() === "html"}>
                                <button type="button" class="fb-mini-btn" aria-label={t("ブラウザで開く", "Open in browser")} title={t("ブラウザで開く", "Open in browser")}
                                  onClick={() => props.onOpenHtml(fullPath())}>
                                  <UiIcon name="globe" size={15} />
                                </button>
                              </Show>
                              <Show when={props.onInsertPath}>
                                <button type="button" class="fb-mini-btn" aria-label={t("パスを挿入", "Insert path")} title={t("パスを挿入", "Insert path")}
                                  onClick={() => { props.onInsertPath?.(fullPath()); notifyCopy(t("挿入", "Inserted")); }}>
                                  <ApiIcon name="plus" size={15} />
                                </button>
                              </Show>
                              <button type="button" class="fb-mini-btn" aria-label={t("パスをコピー", "Copy path")} title={t("コピー", "Copy")}
                                onClick={() => void copyText(relPath())}>
                                <ApiIcon name="copy" size={15} />
                              </button>
                            </div>
                          </li>
                        );
                      }}
                    </For>
                  </ul>
                }>
                  <div class="fb-loading" role="status" aria-label={t("読み込み中", "Loading")}><SignalSpinner size={24} /></div>
                </Show>
              </>
            }>
              {file => (
                <div class="fb-preview" ref={previewScroller}>
                  <div class="fb-preview-bar">
                    <span class="mono muted fb-preview-path" title={file().path}>{relativeToRoot(current().rootPath, file().path)}</span>
                    <div class="fb-preview-actions">
                      <Show when={classifyFileName(file().path) === "markdown" && file().kind === "text"}>
                        <button type="button" class="icon-button fb-tool-icon" aria-label={t("Markdown 表示切替", "Toggle Markdown view")}
                          aria-pressed={!file().rawMarkdown ? "true" : "false"}
                          title={file().rawMarkdown ? t("描画", "Rendered") : t("ソース", "Source")}
                          onClick={() => props.store.toggleRawMarkdown(current().id)}>
                          <Show when={file().rawMarkdown} fallback={<ApiIcon name="code" size={16} />}>
                            <UiIcon name="markdown" size={16} />
                          </Show>
                        </button>
                      </Show>
                      <Show when={file().kind === "text"}>
                        <button type="button" class="icon-button fb-tool-icon" aria-label={t("折返し切替", "Toggle line wrap")}
                          aria-pressed={file().wrapLines ? "true" : "false"} title={t("折返し", "Wrap lines")}
                          onClick={() => props.store.toggleWrapLines(current().id)}>
                          <UiIcon name="wrap" size={16} />
                        </button>
                      </Show>
                      <Show when={classifyFileName(file().path) === "html"}>
                        <button type="button" class="icon-button fb-tool-icon" aria-label={t("ブラウザで開く", "Open in browser")} title={t("ブラウザで開く", "Open in browser")}
                          onClick={() => props.onOpenHtml(file().path)}>
                          <UiIcon name="globe" size={16} />
                        </button>
                      </Show>
                      <button type="button" class="icon-button fb-tool-icon" aria-label={t("パスをコピー", "Copy path")} title={t("パスをコピー", "Copy path")}
                        onClick={() => void copyText(file().path)}>
                        <ApiIcon name="copy" size={16} />
                      </button>
                    </div>
                  </div>
                  <Show when={file().loading} fallback={
                    <>
                      <Show when={file().error}><p class="error-message fb-err" role="alert">{file().error}</p></Show>
                      <Show when={file().kind === "text" && file().content !== undefined}>
                        <Show when={classifyFileName(file().path) === "markdown" && !file().rawMarkdown} fallback={
                          <div class="fb-code-wrap" data-wrap={file().wrapLines ? "true" : undefined}>
                            <For each={codeLines().slice(0, visibleLines())} keyed={false}>{(lineText, idx) => (
                              <div class="fb-code-line" data-line={idx + 1} data-highlight={file().line === idx + 1 ? "true" : undefined}>
                                <span class="fb-line-no mono">{idx + 1}</span>
                                <code class="mono">{lineText() || " "}</code>
                              </div>
                            )}</For>
                            <Show when={codeLines().length > visibleLines()}>
                              <div class="fb-more-lines">
                                <button type="button" class="action-button mono"
                                  onClick={() => setVisibleLines(n => n + LINES_STEP)}>
                                  {t(
                                    `+ ${Math.min(LINES_STEP, codeLines().length - visibleLines())} 行 (${codeLines().length - visibleLines()} 残り)`,
                                    `+ ${Math.min(LINES_STEP, codeLines().length - visibleLines())} lines (${codeLines().length - visibleLines()} left)`,
                                  )}
                                </button>
                              </div>
                            </Show>
                          </div>
                        }>
                          <article class="fb-markdown">
                            <For each={markdownBlocks()}>{block => (
                              block.kind === "h" ? <h3 data-level={block.level}>{block.text}</h3>
                                : block.kind === "code" ? <pre class="mono">{block.text}</pre>
                                  : block.kind === "li" ? <p class="fb-md-li">• {block.text}</p>
                                    : <p>{block.text}</p>
                            )}</For>
                          </article>
                        </Show>
                        <Show when={file().truncated}>
                          <p class="muted mono fb-truncated">{t("256 KB まで", "Up to 256 KB")}</p>
                        </Show>
                      </Show>
                      <Show when={file().kind === "image" ? file().imageUrl : undefined}>
                        {url => (
                          <FilePreviewImage
                            url={url()}
                            path={file().path}
                            onExpand={() => {
                              props.onOpenImages([{ id: `file:${file().path}`, title: basenameFromPath(file().path), path: file().path, thumbnailUrl: file().imageUrl }], 0);
                            }}
                          />
                        )}
                      </Show>
                      <Show when={file().kind === "binary" || file().kind === "tooLarge"}>
                        <div class="fb-binary-card">
                          <span class="fb-binary-icon">
                            <EntryKindIcon kind={classifyFileName(file().path)} size={28} />
                          </span>
                          <p><strong>{basenameFromPath(file().path)}</strong></p>
                          <Show when={file().size !== undefined}><p class="muted mono">{formatAttachmentBytes(file().size!)}</p></Show>
                          <div class="fb-binary-actions">
                            <Show when={classifyFileName(file().path) === "video" || classifyFileName(file().path) === "audio"}>
                              <button type="button" class="action-button fb-icon-label-btn" onClick={() => {
                                const cat = classifyFileName(file().path) as "video" | "audio";
                                props.onOpenMedia(file().path, [{ path: file().path, name: basenameFromPath(file().path), kind: cat }]);
                              }}>
                                <ApiIcon name="player-play-filled" size={14} /><span>{t("再生", "Play")}</span>
                              </button>
                            </Show>
                            <button type="button" class="action-button fb-icon-label-btn" onClick={() => void props.store.downloadFile(file().path)}>
                              <ApiIcon name="download" size={15} /><span>{t("保存", "Download")}</span>
                            </button>
                          </div>
                        </div>
                      </Show>
                    </>
                  }>
                    <div class="fb-loading" role="status" aria-label={t("読み込み中", "Loading")}><SignalSpinner size={24} /></div>
                  </Show>
                </div>
              )}
            </Show>
          </div>
        )}
      </Show>
    </Sheet>
  );
}
