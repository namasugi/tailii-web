import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { For, Portal, Show } from "@solidjs/web";
import { t } from "../i18n/locale";
import type { ServeProcessInfo } from "../protocol/workspaceWire";
import type { WebPreviewStore } from "../stores/webPreviewStore";
import { ApiIcon } from "./ApiIcon";
import { registerTopLayerDialog, unregisterTopLayerDialog } from "./Sheet";
import { SignalSpinner, UiIcon } from "./UiIcon";
import "./webPreview.css";

export { createWebPreviewStore } from "../stores/webPreviewStore";

export interface WebPreviewOverlayProps {
  store: WebPreviewStore;
  projectCwd?: string;
  onMinimize: () => void;
}

function buildIframeSrc(rawUrl: string, reloadKey: number): string {
  if (!reloadKey || rawUrl.startsWith("data:")) return rawUrl;
  try {
    const base = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1";
    const parsed = new URL(rawUrl, base);
    parsed.searchParams.set("_tailii_r", String(reloadKey));
    return rawUrl.startsWith("/") ? `${parsed.pathname}${parsed.search}${parsed.hash}` : parsed.toString();
  } catch {
    return rawUrl;
  }
}

function isWithinProject(cwd: string | undefined, projectCwd: string | undefined): boolean {
  if (!cwd || !projectCwd) return false;
  const root = projectCwd.replace(/\/+$/, "");
  return cwd === root || cwd.startsWith(`${root}/`);
}

export function WebPreviewOverlay(props: WebPreviewOverlayProps) {
  const [urlInput, setUrlInput] = createSignal("");
  const [showServers, setShowServers] = createSignal(false);
  const [dialog, setDialog] = createSignal<HTMLDialogElement>();
  const [motion, setMotion] = createSignal<"enter" | "minimize">();
  let minimizeTimer: number | undefined;

  const selected = () => props.store.selected();
  const hasAny = () => props.store.previews().length > 0;
  const visible = () => props.store.presented();

  function cancelMinimize(): void {
    if (minimizeTimer !== undefined) {
      window.clearTimeout(minimizeTimer);
      minimizeTimer = undefined;
    }
    if (motion() === "minimize") setMotion(undefined);
  }

  function triggerMinimize(): void {
    const el = dialog();
    const reduced = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!el || !el.open || reduced) {
      cancelMinimize();
      props.onMinimize();
      return;
    }
    if (motion() === "minimize") return;
    setMotion("minimize");
    window.clearTimeout(minimizeTimer);
    minimizeTimer = window.setTimeout(() => {
      minimizeTimer = undefined;
      props.onMinimize();
    }, 185);
  }

  // <dialog>.showModal() で他の <Sheet> より手前のトップレイヤーに表示し、
  // 最小化時はアニメーション後に dialog.close() して DOM 上の <iframe> を維持する。
  createEffect(() => ({ isVisible: visible(), el: dialog(), selectedId: selected()?.id }), ({ isVisible, el }) => {
    if (!el || !el.isConnected) return;
    if (isVisible) {
      cancelMinimize();
      if (!el.open) {
        setMotion("enter");
        el.showModal();
        registerTopLayerDialog(el);
      }
    } else if (el.open) {
      cancelMinimize();
      unregisterTopLayerDialog(el);
      el.close();
    }
  });

  onCleanup(() => {
    cancelMinimize();
    const el = dialog();
    if (el) {
      unregisterTopLayerDialog(el);
      if (el.open) el.close();
    }
  });

  const counterText = () => {
    const list = props.store.previews();
    if (list.length <= 1) return undefined;
    const idx = list.findIndex(item => item.id === selected()?.id);
    return idx >= 0 ? `${idx + 1}/${list.length}` : undefined;
  };

  const groupedServers = createMemo(() => {
    const all = props.store.servers();
    const project: ServeProcessInfo[] = [];
    const others: ServeProcessInfo[] = [];
    for (const server of all) {
      if (isWithinProject(server.cwd, props.projectCwd)) project.push(server);
      else others.push(server);
    }
    return { project, others };
  });

  function renderServerRow(server: ServeProcessInfo, inProject: boolean) {
    const title = server.title?.trim();
    return (
      <li class="wp-server-row" data-project={inProject ? "true" : undefined}>
        <button type="button" class="wp-server-open" onClick={() => {
          setShowServers(false);
          const url = `http://127.0.0.1:${server.port}/`;
          setUrlInput(url);
          props.store.open(url, "url", title);
        }}>
          <Show when={title}>
            <strong class="wp-server-title">{title}</strong>
          </Show>
          <span class="wp-server-meta">
            <span class="wp-server-port mono" data-secondary={title ? "true" : undefined}>
              <i class="wp-live-dot" aria-hidden="true" />
              localhost:{server.port}
            </span>
            <Show when={server.command}>
              <span class="wp-server-cmd mono">{server.command}</span>
            </Show>
          </span>
          <Show when={server.commandLine && server.commandLine !== server.command}>
            <small class="wp-server-cmdline mono muted">{server.commandLine}</small>
          </Show>
          <Show when={server.cwd}><small class="mono muted">{server.cwd}</small></Show>
        </button>
        <button type="button" class="icon-button wp-server-stop" aria-label={t("停止", "Stop")} title={t("停止", "Stop")}
          onClick={() => void props.store.stopServer(server.pid, server.port)}>
          <ApiIcon name="player-stop" size={16} />
        </button>
      </li>
    );
  }

  return (
    <Show when={visible() || hasAny()}>
      <Portal>
        <dialog
          ref={setDialog}
          class="wp-overlay"
          aria-label={selected()?.label ?? "Web"}
          data-presented={visible() ? "true" : "false"}
          data-motion={motion()}
          inert={motion() === "minimize" ? true : undefined}
          onAnimationEnd={(event) => {
            if (event.target === event.currentTarget && event.animationName === "wp-restore-in" && motion() === "enter") {
              setMotion(undefined);
            }
          }}
          onCancel={event => {
            event.preventDefault();
            triggerMinimize();
          }}
        >
          <header class="wp-header">
            <button type="button" class="icon-button" aria-label={t("最小化", "Minimize")} title={t("最小化", "Minimize")}
              onClick={triggerMinimize}>
              <ApiIcon name="chevron-down" size={20} />
            </button>
            <div class="wp-title-group">
              <h2>{selected()?.label ?? "Web"}</h2>
              <Show when={counterText()}>{text => <small class="mono muted">{text()}</small>}</Show>
            </div>
            <div class="wp-actions">
              <Show when={props.store.previews().length > 1}>
                <button type="button" class="icon-button" aria-label={t("前へ", "Previous")} onClick={() => props.store.step(-1)}>
                  <UiIcon name="chevron-left" size={18} />
                </button>
                <button type="button" class="icon-button" aria-label={t("次へ", "Next")} onClick={() => props.store.step(1)}>
                  <ApiIcon name="chevron-right" size={18} />
                </button>
              </Show>
              <button type="button" class="icon-button wp-servers-btn" aria-label={t("Webサーバー", "Web servers")}
                aria-pressed={showServers() ? "true" : "false"} title={t("Webサーバー", "Web servers")}
                onClick={() => {
                  const next = !showServers();
                  setShowServers(next);
                  if (next) void props.store.refreshServers();
                }}>
                <ApiIcon name="terminal-2" size={18} />
              </button>
              <button type="button" class="icon-button wp-route-btn" aria-label={t("ホスト経由", "Route via host")}
                aria-pressed={props.store.routeViaHost() ? "true" : "false"}
                title={props.store.routeViaHost() ? t("ホスト経由: ON", "Route via host: ON") : t("ホスト経由: OFF", "Route via host: OFF")}
                onClick={() => props.store.toggleRouteViaHost()}>
                <ApiIcon name="route" size={18} />
                <span class="wp-route-dot" aria-hidden="true" />
              </button>
              <Show when={selected()}>
                <button type="button" class="icon-button" aria-label={t("再読み込み", "Reload")} title={t("再読み込み", "Reload")}
                  onClick={() => props.store.reloadSelected()}>
                  <ApiIcon name="refresh" size={18} />
                </button>
              </Show>
              <Show when={selected()?.externalUrl}>
                {url => (
                  <a class="icon-button" href={url()} target="_blank" rel="noopener noreferrer"
                    aria-label={t("外部タブ", "Open in new tab")} title={t("外部タブ", "Open in new tab")}>
                    <ApiIcon name="external-link" size={18} />
                  </a>
                )}
              </Show>
              <button type="button" class="icon-button" aria-label={t("閉じる", "Close")} title={t("閉じる", "Close")}
                onClick={() => {
                  cancelMinimize();
                  const cur = selected();
                  if (cur) props.store.closePreview(cur.id);
                  else triggerMinimize();
                }}>
                <ApiIcon name="x" size={18} />
              </button>
            </div>
          </header>

          <form class="wp-address-bar" novalidate onSubmit={event => {
            event.preventDefault();
            const raw = urlInput().trim();
            if (!raw) return;
            setShowServers(false);
            props.store.open(raw, "url");
          }}>
            <UiIcon name="globe" size={15} class="wp-addr-icon" />
            <input
              type="text"
              inputmode="url"
              autocapitalize="off"
              autocorrect="off"
              spellcheck={false}
              placeholder="URL / localhost:5173"
              aria-label="URL"
              value={urlInput()}
              onInput={e => setUrlInput(e.currentTarget.value)}
            />
            <button type="submit" class="icon-button wp-addr-go" aria-label={t("開く", "Open")} title={t("開く", "Open")}>
              <ApiIcon name="arrow-right" size={18} />
            </button>
          </form>

          <Show when={props.store.previews().length > 1}>
            <div class="wp-tabs" role="tablist" aria-label={t("タブ", "Tabs")}>
              <For each={props.store.previews()}>{item => (
                <div class="wp-tab" data-active={item.id === selected()?.id ? "true" : undefined}>
                  <button type="button" role="tab" aria-selected={item.id === selected()?.id ? "true" : "false"}
                    onClick={() => { setShowServers(false); props.store.select(item.id); }}>
                    {item.label}
                  </button>
                  <button type="button" class="wp-tab-close" aria-label={t(`${item.label} を閉じる`, `Close ${item.label}`)}
                    onClick={() => props.store.closePreview(item.id)}>
                    <ApiIcon name="x" size={12} />
                  </button>
                </div>
              )}</For>
            </div>
          </Show>

          <div class="wp-body">
            <Show when={showServers() || !hasAny()}>
              <section class="wp-servers" aria-label={t("Webサーバー", "Web servers")}>
                <div class="wp-servers-head">
                  <h3 class="mono">SERVERS</h3>
                  <button type="button" class="icon-button" aria-label={t("更新", "Refresh")} title={t("更新", "Refresh")}
                    disabled={props.store.loadingServers()}
                    onClick={() => void props.store.refreshServers()}>
                    <ApiIcon name="refresh" size={17} />
                  </button>
                </div>
                <Show when={props.store.serverError()}>{err => <p class="error-message">{err()}</p>}</Show>
                <Show when={props.store.loadingServers()} fallback={
                  <Show when={props.store.servers().length > 0} fallback={
                    <ul class="wp-server-list"><li class="empty-state">{t("サーバーなし", "No servers")}</li></ul>
                  }>
                    <Show when={groupedServers().project.length > 0}>
                      <h4 class="wp-server-group-title">{t("この会話のプロジェクト", "This project")}</h4>
                      <ul class="wp-server-list">
                        <For each={groupedServers().project}>{server => renderServerRow(server, true)}</For>
                      </ul>
                    </Show>
                    <Show when={groupedServers().others.length > 0}>
                      <Show when={groupedServers().project.length > 0}>
                        <h4 class="wp-server-group-title">{t("その他", "Others")}</h4>
                      </Show>
                      <ul class="wp-server-list">
                        <For each={groupedServers().others}>{server => renderServerRow(server, false)}</For>
                      </ul>
                    </Show>
                  </Show>
                }>
                  <div class="wp-servers-loading" role="status" aria-label={t("読み込み中", "Loading")}><SignalSpinner size={22} /></div>
                </Show>
              </section>
            </Show>

            <div class="wp-frames" data-hidden={showServers() ? "true" : undefined}>
              <For each={props.store.previews()}>{item => (
                <div class="wp-frame-slot" data-active={item.id === selected()?.id ? "true" : "false"}>
                  <Show when={item.phase === "loading"}>
                    <div class="wp-status" role="status" aria-label={t("接続中", "Connecting")}>
                      <div class="wp-loading-line" />
                      <SignalSpinner size={26} />
                    </div>
                  </Show>
                  <Show when={item.phase === "error"}>
                    <div class="wp-error-box">
                      <ApiIcon name="plug-connected-x" size={28} />
                      <p class="error-message" role="alert">{item.error}</p>
                      <button type="button" class="action-button wp-retry-btn" onClick={() => props.store.reloadSelected()}>
                        <ApiIcon name="refresh" size={15} /><span>{t("再試行", "Retry")}</span>
                      </button>
                    </div>
                  </Show>
                  <Show when={item.phase === "ready" && item.iframeUrl}>
                    {url => (
                      <iframe
                        class="wp-iframe"
                        title={item.label}
                        src={buildIframeSrc(url(), item.reloadKey)}
                        sandbox="allow-scripts allow-forms allow-popups allow-modals allow-downloads"
                      />
                    )}
                  </Show>
                </div>
              )}</For>
            </div>
          </div>
        </dialog>
      </Portal>
    </Show>
  );
}
