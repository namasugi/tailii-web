import { For, Show } from "@solidjs/web";
import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { t } from "../i18n/locale";
import type {
  AuthFlowSnapshot,
  AuthFlowTarget,
  AuthMcpHost,
  AuthMcpServerInfo,
  AuthProviderId,
  AuthProviderStatus,
} from "../protocol/messages";
import type { AuthStore } from "../stores/authStore";
import { ApiIcon } from "./ApiIcon";
import { SessionAgentMark, agentLabel } from "./SessionListSection";
import { Sheet, topSheetElement } from "./Sheet";
import { UiIcon } from "./UiIcon";
import "./authSheet.css";

export interface AuthSheetProps {
  open: boolean;
  store: AuthStore;
  connected: boolean;
  demo: boolean;
  onClose: () => void;
}

type McpFilter = "all" | "needs_auth" | "claude" | "codex";

function targetTitle(target: AuthFlowTarget): string {
  if (target.kind === "provider") return agentLabel(target.provider);
  return target.serverName;
}

function targetPrefix(target: AuthFlowTarget): string {
  if (target.kind === "provider") {
    return target.provider === "claude" ? "CL" : target.provider === "codex" ? "CX" : "AG";
  }
  return target.host === "claude" ? "CL·MCP" : "CX·MCP";
}

function safeHttpUrl(url?: string): string | undefined {
  if (!url) return undefined;
  return /^https?:\/\//i.test(url) ? url : undefined;
}

function phaseStamp(phase: AuthFlowSnapshot["phase"]): string {
  switch (phase) {
    case "starting": return "INIT";
    case "awaiting_user": return "GATE";
    case "verifying": return "SYNC";
    case "succeeded": return t("済", "OK");
    case "failed": return "ERR";
    case "cancelled": return "STOP";
  }
}

function mcpStatusTone(status: AuthMcpServerInfo["status"]): { key: string; label: string } {
  switch (status) {
    case "connected": return { key: "ok", label: "OK" };
    case "needs_auth": return { key: "warn", label: "LOCK" };
    case "failed": return { key: "err", label: "ERR" };
    case "pending_approval": return { key: "muted", label: "WAIT" };
    case "unsupported": return { key: "muted", label: "—" };
    default: return { key: "muted", label: "?" };
  }
}

function formatExpiry(iso?: string): string | undefined {
  if (!iso) return undefined;
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return undefined;
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${m}/${d}`;
}

export function AuthSheet(props: AuthSheetProps) {
  const [mcpFilter, setMcpFilter] = createSignal<McpFilter>("all");
  const [mcpQuery, setMcpQuery] = createSignal("");
  const [codeInput, setCodeInput] = createSignal("");
  const [copiedKey, setCopiedKey] = createSignal<string>();
  const [copyStatus, setCopyStatus] = createSignal<{ tone: "ok" | "err"; message: string; fallbackValue?: string }>();
  const [confirmLogout, setConfirmLogout] = createSignal<{ host: AuthMcpHost; name: string }>();
  const [confirmReauth, setConfirmReauth] = createSignal<AuthProviderId>();

  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(copyTimer));

  createEffect(
    () => ({ isOpen: props.open, canOperate: props.demo || props.connected }),
    ({ isOpen, canOperate }) => {
      if (!isOpen) {
        setConfirmLogout(undefined);
        setConfirmReauth(undefined);
        return;
      }
      if (canOperate) {
        void props.store.refresh(true);
      }
    },
  );

  createEffect(() => props.store.activeFlow()?.flowId, () => {
    setCodeInput("");
  });

  const canOperate = () => props.demo || props.connected;
  const activeFlow = () => props.store.activeFlow();
  const isFlowRunning = () => {
    const p = activeFlow()?.phase;
    return p === "starting" || p === "awaiting_user" || p === "verifying";
  };

  const loggedInCount = createMemo(() => props.store.providers().filter((p) => p.loggedIn).length);
  const availableCount = createMemo(() => props.store.providers().filter((p) => p.available).length || props.store.providers().length || 3);
  const mcpNeedsCount = createMemo(() =>
    props.store.mcpServers().filter((s) => s.canLogin && s.status === "needs_auth").length,
  );

  const filteredMcp = createMemo(() => {
    const filter = mcpFilter();
    const needle = mcpQuery().trim().toLowerCase();
    return props.store.mcpServers()
      .filter((item) => {
        if (filter === "needs_auth" && !(item.canLogin && item.status === "needs_auth")) return false;
        if (filter === "claude" && item.host !== "claude") return false;
        if (filter === "codex" && item.host !== "codex") return false;
        if (needle && !item.name.toLowerCase().includes(needle) && !(item.url ?? "").toLowerCase().includes(needle)) {
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        const score = (s: AuthMcpServerInfo) =>
          s.status === "needs_auth" && s.canLogin ? 0
            : s.status === "failed" && s.canLogin ? 1
              : s.status === "connected" ? 2
                : s.canLogin ? 3 : 4;
        return score(a) - score(b) || a.name.localeCompare(b.name);
      });
  });

  function copyText(key: string, value: string): void {
    const onSuccess = () => {
      setCopiedKey(key);
      setCopyStatus({ tone: "ok", message: t("コピーしました。", "Copied to clipboard.") });
      clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        setCopiedKey(undefined);
        setCopyStatus(undefined);
      }, 2200);
    };
    const onFailure = () => {
      setCopiedKey(undefined);
      setCopyStatus({
        tone: "err",
        message: t("自動コピーできませんでした。下の欄から選択してコピーしてください。", "Could not copy automatically. Select and copy from the field below."),
        fallbackValue: value,
      });
      clearTimeout(copyTimer);
    };
    const fallbackCopy = (): boolean => {
      const host = topSheetElement() ?? document.body;
      const area = document.createElement("textarea");
      try {
        area.value = value;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        host.appendChild(area);
        area.focus({ preventScroll: true });
        area.select();
        return document.execCommand("copy");
      } catch {
        return false;
      } finally {
        area.remove();
      }
    };
    const clipboard = navigator.clipboard;
    if (clipboard?.writeText) {
      void clipboard.writeText(value).then(onSuccess).catch(() => {
        if (fallbackCopy()) onSuccess();
        else onFailure();
      });
      return;
    }
    if (fallbackCopy()) onSuccess();
    else onFailure();
  }

  async function submitFlowForm(event: Event): Promise<void> {
    event.preventDefault();
    const ok = await props.store.submitInput(codeInput());
    if (ok) setCodeInput("");
  }

  async function startProvider(provider: AuthProviderId): Promise<void> {
    setConfirmLogout(undefined);
    setConfirmReauth(undefined);
    await props.store.startFlow({ kind: "provider", provider, ...(provider === "claude" ? { mode: "claudeai" } : {}) });
  }

  async function startMcp(server: AuthMcpServerInfo): Promise<void> {
    setConfirmLogout(undefined);
    setConfirmReauth(undefined);
    await props.store.startFlow({ kind: "mcp", host: server.host, serverName: server.name });
  }

  async function executeMcpLogout(): Promise<void> {
    const target = confirmLogout();
    if (!target) return;
    setConfirmLogout(undefined);
    await props.store.logoutMcp(target.host, target.name);
  }

  return (
    <Show when={props.open}>
      <Sheet
        class="auth-sheet"
        title={t("認証", "Auth")}
        swipeToDismiss
        swipeDownToDismiss="header"
        actions={
          <button
            type="button"
            class="icon-button"
            disabled={!canOperate() || props.store.loading()}
            aria-label={t("状態を更新", "Refresh status")}
            title={t("状態を更新", "Refresh status")}
            onClick={() => void props.store.refresh(true)}
          >
            <ApiIcon name={props.store.loading() ? "loader-2" : "refresh"} size={18} class={props.store.loading() ? "auth-spin" : undefined} />
          </button>
        }
        onClose={props.onClose}
      >
        <div class="auth-body">
          {/* Sleek Swiss-Tokyo Typographic Hero */}
          <header class="auth-hero">
            <div class="auth-hero-kanji" aria-hidden="true">鍵</div>
            <svg class="auth-hero-grid" viewBox="0 0 320 48" preserveAspectRatio="none" aria-hidden="true">
              <path
                d="M0 36H168L178 16H214L224 36H252V24H266V36H320"
                fill="none"
                stroke="currentColor"
                stroke-width="1.25"
                vector-effect="non-scaling-stroke"
              />
            </svg>
            <div class="auth-hero-overlay">
              <span class="mono auth-hero-kicker">ACCESS // OAUTH</span>
              <div class="auth-hero-metrics mono">
                <span class="auth-metric" data-tone={loggedInCount() >= availableCount() ? "ok" : "warn"}>
                  <b>{loggedInCount()}</b><small>/{props.store.providers().length || 3}</small>
                </span>
                <Show when={mcpNeedsCount() > 0}>
                  <span class="auth-metric-tag" data-tone="hot">MCP {mcpNeedsCount()}</span>
                </Show>
                <Show when={!canOperate()}>
                  <span class="auth-metric-tag" data-tone="muted">OFFLINE</span>
                </Show>
              </div>
            </div>
          </header>

          <Show when={props.store.loadError()}>
            {(err) => <p class="error-message auth-alert" role="alert">{err()}</p>}
          </Show>
          <Show when={props.store.actionError()}>
            {(err) => <p class="error-message auth-alert" role="alert">{err()}</p>}
          </Show>
          <div class="visually-hidden" aria-live="polite" role="status">
            {copyStatus()?.message ?? ""}
          </div>
          <Show when={copyStatus()?.tone === "err" ? copyStatus() : undefined}>
            {(st) => (
              <div class="auth-copy-fallback-box" role="alert">
                <p class="error-message">{st().message}</p>
                <Show when={st().fallbackValue}>
                  {(val) => (
                    <input
                      type="text"
                      readonly
                      class="mono auth-copy-fallback"
                      aria-label={t("手動コピー用の値", "Value for manual copy")}
                      value={val()}
                      onFocus={(e) => e.currentTarget.select()}
                      onClick={(e) => e.currentTarget.select()}
                    />
                  )}
                </Show>
              </div>
            )}
          </Show>

          {/* 進行中・直近の認証フロー：説明文ではなくアイコン＋モーション図解 */}
          <Show when={activeFlow()}>
            {(flow) => {
              const safeUrl = () => safeHttpUrl(flow().authUrl);
              return (
                <section class="auth-flow-deck" data-phase={flow().phase} aria-live="polite">
                  <div class="auth-flow-bar">
                    <span class="auth-flow-tag mono">{targetPrefix(flow().target)}</span>
                    <strong class="auth-flow-name">{targetTitle(flow().target)}</strong>
                    <span class="auth-flow-stamp mono" data-phase={flow().phase} aria-hidden="true">{phaseStamp(flow().phase)}</span>
                    <Show when={isFlowRunning()} fallback={
                      <button type="button" class="auth-flow-x" aria-label={t("閉じる", "Dismiss")} onClick={() => props.store.clearFinishedFlow()}>
                        <ApiIcon name="x" size={15} />
                      </button>
                    }>
                      <button type="button" class="auth-flow-x" data-danger="true" aria-label={t("キャンセル", "Cancel")} onClick={() => void props.store.cancelFlow()}>
                        <ApiIcon name="x" size={15} />
                      </button>
                    </Show>
                  </div>

                  {/* Kinetic 2-node signal diagram */}
                  <Show when={isFlowRunning()}>
                    <div class="auth-kinetic-pipe" data-stage={flow().phase} aria-hidden="true">
                      <span class="auth-pipe-node" data-active={flow().phase === "awaiting_user" ? "true" : undefined}>
                        <UiIcon name="globe" size={14} />
                      </span>
                      <span class="auth-pipe-track"><i /></span>
                      <span class="auth-pipe-node" data-active={flow().phase === "verifying" ? "true" : undefined}>
                        <Show when={flow().inputKind === "device_code"} fallback={<ApiIcon name="terminal-2" size={14} />}>
                          <ApiIcon name="bolt" size={14} />
                        </Show>
                      </span>
                      <Show when={flow().inputKind === "callback_url"}>
                        <span class="auth-pipe-relay mono">127.0.0.1 ⇄</span>
                      </Show>
                    </div>
                  </Show>

                  <Show when={flow().phase === "succeeded"}>
                    <div class="auth-seal-done" role="status">
                      <span class="auth-hanko-stamp" aria-hidden="true">済</span>
                      <span class="mono">{t("認証完了", "VERIFIED")}</span>
                    </div>
                  </Show>

                  <Show when={flow().phase === "starting" || flow().phase === "verifying"}>
                    <div class="auth-flow-pulse-bar" aria-label={flow().phase === "starting" ? t("準備中", "Starting") : t("検証中", "Verifying")}>
                      <span /><span /><span /><span /><span />
                    </div>
                  </Show>

                  <Show when={safeUrl() && isFlowRunning()}>
                    <div class="auth-url-deck">
                      <a class="auth-open-blade" href={safeUrl()} target="_blank" rel="noopener noreferrer">
                        <span class="auth-open-label">
                          <UiIcon name="globe" size={15} />
                          <span>{t("認証ページを開く", "OPEN GATE")}</span>
                        </span>
                        <span class="auth-open-cap" aria-hidden="true">
                          <ApiIcon name="arrow-up-right" size={17} />
                        </span>
                      </a>
                      <button
                        type="button"
                        class="auth-icon-square"
                        data-copied={copiedKey() === "url" ? "true" : undefined}
                        aria-label={t("URL をコピー", "Copy URL")}
                        title={t("URL をコピー", "Copy URL")}
                        onClick={() => { const u = safeUrl(); if (u) copyText("url", u); }}
                      >
                        <ApiIcon name={copiedKey() === "url" ? "check" : "copy"} size={15} />
                      </button>
                    </div>
                  </Show>

                  {/* Mechanical split-tile Device Code (Codex) */}
                  <Show when={flow().inputKind === "device_code" && flow().userCode && isFlowRunning()}>
                    <div class="auth-device-strip">
                      <div class="auth-code-tiles mono" aria-label={flow().userCode}>
                        <For each={[...(flow().userCode ?? "")]}>
                          {(ch) => (
                            <span class="auth-code-cell" data-sep={ch === "-" ? "true" : undefined}>{ch}</span>
                          )}
                        </For>
                      </div>
                      <button
                        type="button"
                        class="auth-icon-square"
                        data-copied={copiedKey() === "code" ? "true" : undefined}
                        aria-label={t("コードをコピー", "Copy code")}
                        title={t("コードをコピー", "Copy code")}
                        onClick={() => { const c = flow().userCode; if (c) copyText("code", c); }}
                      >
                        <ApiIcon name={copiedKey() === "code" ? "check" : "copy"} size={16} />
                      </button>
                    </div>
                  </Show>

                  {/* Minimal input blade (Claude / agy / MCP): verifying 中も誤コード再入力が可能（L-1） */}
                  <Show when={(flow().inputKind === "code" || flow().inputKind === "callback_url") && (flow().phase === "awaiting_user" || flow().phase === "verifying")}>
                    <form class="auth-submit-blade" onSubmit={(e) => void submitFlowForm(e)}>
                      <input
                        type="text"
                        class="mono"
                        value={codeInput()}
                        disabled={props.store.submitting()}
                        autocapitalize="off"
                        autocomplete="off"
                        spellcheck="false"
                        aria-label={flow().inputKind === "callback_url" ? t("コールバック URL", "Callback URL") : t("コードまたは URL", "Code or URL")}
                        placeholder={flow().inputKind === "callback_url" ? "http://localhost:... / callback URL" : "CODE / URL"}
                        onInput={(e) => setCodeInput(e.currentTarget.value)}
                      />
                      <button
                        type="submit"
                        class="auth-send-cut"
                        disabled={props.store.submitting() || !codeInput().trim()}
                        aria-label={t("送信", "Submit")}
                      >
                        <ApiIcon name={props.store.submitting() ? "loader-2" : "arrow-right"} size={17} class={props.store.submitting() ? "auth-spin" : undefined} />
                      </button>
                    </form>
                  </Show>
                </section>
              );
            }}
          </Show>

          {/* 01: Agent Accounts */}
          <section class="auth-section" aria-labelledby="auth-providers-heading">
            <div class="auth-section-head">
              <h3 id="auth-providers-heading">
                <span class="mono auth-index" aria-hidden="true">01</span>
                <span>AGENTS</span>
              </h3>
              <span class="mono auth-count">{loggedInCount()}/{props.store.providers().length || 3}</span>
            </div>

            <ul class="auth-blade-list">
              <For each={props.store.providers()} fallback={
                <li class="auth-empty mono">{props.store.loading() ? "SCANNING…" : "—"}</li>
              }>
                {(provider: AuthProviderStatus) => {
                  const tone = () => !provider.available ? "muted" : provider.loggedIn ? "ok" : provider.error ? "err" : "warn";
                  const stamp = () => !provider.available ? "—" : provider.loggedIn ? "OK" : provider.error ? "ERR" : "LOCK";
                  const isConfirmingReauth = () => confirmReauth() === provider.provider;
                  return (
                  <li class="auth-blade" data-agent={provider.provider} data-state={!provider.available ? "off" : provider.loggedIn ? "ok" : provider.error ? "err" : "lock"}>
                    <div class="auth-blade-main">
                      <SessionAgentMark agent={provider.provider} />
                      <div class="auth-blade-copy">
                        <div class="auth-blade-top">
                          <strong>{agentLabel(provider.provider)}</strong>
                          <span class="auth-stamp mono" data-tone={tone()}>
                            {stamp()}
                          </span>
                        </div>
                        <Show when={provider.available && (provider.account || provider.method || provider.plan || provider.expiresAt)}>
                          <p class="auth-blade-meta mono">
                            {[
                              provider.account,
                              provider.method,
                              provider.plan,
                              formatExpiry(provider.expiresAt),
                            ].filter(Boolean).join(" · ")}
                          </p>
                        </Show>
                        <Show when={provider.error}>
                          {(err) => <p class="auth-blade-err">{err()}</p>}
                        </Show>
                      </div>
                    </div>
                    <Show when={provider.available}>
                      <div class="auth-mcp-ops">
                        <Show when={isConfirmingReauth()} fallback={
                          <button
                            type="button"
                            class="auth-trigger-blade"
                            data-primary={!provider.loggedIn && !provider.error ? "true" : undefined}
                            disabled={!canOperate() || props.store.submitting()}
                            aria-label={provider.loggedIn ? t(`${agentLabel(provider.provider)} を再ログイン`, `Re-auth ${agentLabel(provider.provider)}`) : t(`${agentLabel(provider.provider)} にログイン`, `Sign in ${agentLabel(provider.provider)}`)}
                            onClick={() => {
                              if (provider.loggedIn) {
                                setConfirmLogout(undefined);
                                setConfirmReauth(provider.provider);
                              } else {
                                void startProvider(provider.provider);
                              }
                            }}
                          >
                            <span class="auth-trigger-label">{provider.loggedIn ? t("再認証", "RE") : t("認証", "IN")}</span>
                            <span class="auth-trigger-cap" aria-hidden="true">
                              <ApiIcon name={provider.loggedIn ? "refresh" : "arrow-up-right"} size={13} />
                            </span>
                          </button>
                        }>
                          <button
                            type="button"
                            class="auth-trigger-blade"
                            data-primary="true"
                            disabled={!canOperate() || props.store.submitting()}
                            aria-label={t(`${agentLabel(provider.provider)} の再認証を開始`, `Confirm re-auth ${agentLabel(provider.provider)}`)}
                            onClick={() => void startProvider(provider.provider)}
                          >
                            <span class="auth-trigger-label">{t("開始", "GO")}</span>
                            <span class="auth-trigger-cap" aria-hidden="true">
                              <ApiIcon name="arrow-up-right" size={13} />
                            </span>
                          </button>
                          <button
                            type="button"
                            class="auth-icon-square auth-icon-sm"
                            aria-label={t("戻る", "Back")}
                            onClick={() => setConfirmReauth(undefined)}
                          >
                            <ApiIcon name="x" size={14} />
                          </button>
                        </Show>
                      </div>
                    </Show>
                  </li>
                  );
                }}
              </For>
            </ul>
          </section>

          {/* 02: MCP Matrix */}
          <section class="auth-section" aria-labelledby="auth-mcp-heading">
            <div class="auth-section-head">
              <h3 id="auth-mcp-heading">
                <span class="mono auth-index" aria-hidden="true">02</span>
                <span>MCP</span>
              </h3>
              <span class="mono auth-count">{props.store.mcpServers().length}</span>
            </div>

            <Show when={props.store.mcpErrors()?.claude}>
              {(err) => <p class="auth-blade-err">CL: {err()}</p>}
            </Show>
            <Show when={props.store.mcpErrors()?.codex}>
              {(err) => <p class="auth-blade-err">CX: {err()}</p>}
            </Show>

            <div class="auth-filter-strip" role="group" aria-label={t("MCP 絞り込み", "Filter MCP")}>
              <button type="button" aria-pressed={mcpFilter() === "all" ? "true" : "false"} onClick={() => setMcpFilter("all")}>
                ALL
              </button>
              <button type="button" aria-pressed={mcpFilter() === "needs_auth" ? "true" : "false"} onClick={() => setMcpFilter("needs_auth")}>
                LOCK
                <Show when={mcpNeedsCount() > 0}><em class="mono">{mcpNeedsCount()}</em></Show>
              </button>
              <button type="button" aria-pressed={mcpFilter() === "claude" ? "true" : "false"} onClick={() => setMcpFilter("claude")}>
                CL
              </button>
              <button type="button" aria-pressed={mcpFilter() === "codex" ? "true" : "false"} onClick={() => setMcpFilter("codex")}>
                CX
              </button>
            </div>

            <Show when={props.store.mcpServers().length > 4}>
              <div class="auth-mcp-search">
                <ApiIcon name="search" size={14} />
                <input
                  type="search"
                  class="mono"
                  value={mcpQuery()}
                  placeholder="FILTER…"
                  aria-label={t("MCP サーバー検索", "Search MCP")}
                  onInput={(e) => setMcpQuery(e.currentTarget.value)}
                />
              </div>
            </Show>

            <ul class="auth-blade-list">
              <For each={filteredMcp()} fallback={
                <li class="auth-empty mono">{props.store.loading() ? "SCANNING…" : "—"}</li>
              }>
                {(server) => {
                  const tone = () => mcpStatusTone(server.status);
                  const isConfirming = () =>
                    confirmLogout()?.host === server.host && confirmLogout()?.name === server.name;
                  return (
                    <li class="auth-mcp-blade" data-status={tone().key}>
                      <div class="auth-blade-main">
                        <span class="auth-host-mark mono" data-host={server.host}>
                          {server.host === "claude" ? "CL" : "CX"}
                        </span>
                        <div class="auth-blade-copy">
                          <div class="auth-blade-top">
                            <strong title={server.name}>{server.name}</strong>
                            <span class="auth-stamp mono" data-tone={tone().key}>{tone().label}</span>
                          </div>
                          <Show when={server.url}>
                            {(url) => <p class="auth-blade-meta mono" title={url()}>{url().replace(/^https?:\/\//u, "")}</p>}
                          </Show>
                        </div>
                      </div>
                      <Show when={server.canLogin}>
                        <div class="auth-mcp-ops">
                          <Show when={isConfirming()} fallback={
                            <>
                              <button
                                type="button"
                                class="auth-trigger-blade"
                                data-primary={server.status === "needs_auth" ? "true" : undefined}
                                disabled={!canOperate() || props.store.submitting()}
                                aria-label={server.status === "connected" ? t(`${server.name} を再認証`, `Re-auth ${server.name}`) : t(`${server.name} を認証`, `Authenticate ${server.name}`)}
                                onClick={() => void startMcp(server)}
                              >
                                <span class="auth-trigger-label">{server.status === "connected" ? t("再認証", "RE") : t("認証", "IN")}</span>
                                <span class="auth-trigger-cap" aria-hidden="true">
                                  <ApiIcon name={server.status === "connected" ? "refresh" : "arrow-up-right"} size={13} />
                                </span>
                              </button>
                              <Show when={server.status === "connected"}>
                                <button
                                  type="button"
                                  class="auth-icon-square auth-icon-sm"
                                  disabled={!canOperate() || props.store.submitting()}
                                  aria-label={t(`${server.name} の認証解除`, `Clear ${server.name}`)}
                                  onClick={() => setConfirmLogout({ host: server.host, name: server.name })}
                                >
                                  <ApiIcon name="x" size={13} />
                                </button>
                              </Show>
                            </>
                          }>
                            <button
                              type="button"
                              class="auth-trigger-blade"
                              data-danger="true"
                              disabled={!canOperate() || props.store.submitting()}
                              aria-label={t(`${server.name} の認証を解除する`, `Confirm clear ${server.name}`)}
                              onClick={() => void executeMcpLogout()}
                            >
                              {t("解除", "CLR")}
                            </button>
                            <button type="button" class="auth-icon-square auth-icon-sm" aria-label={t("戻る", "Back")} onClick={() => setConfirmLogout(undefined)}>
                              <ApiIcon name="x" size={13} />
                            </button>
                          </Show>
                        </div>
                      </Show>
                    </li>
                  );
                }}
              </For>
            </ul>
          </section>
        </div>
      </Sheet>
    </Show>
  );
}
