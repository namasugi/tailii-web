import { createSignal } from "solid-js";
import { t } from "../i18n/locale";
import type {
  AuthFlowSnapshot,
  AuthFlowTarget,
  AuthMcpHost,
  AuthMcpServerInfo,
  AuthProviderStatus,
} from "../protocol/messages";
import type { WsClient } from "../protocol/wsClient";
import { createDemoAuthStatus } from "../protocol/demoData";

export interface AuthStoreDeps {
  socket: () => WsClient | undefined;
  version: () => number;
  demo: () => boolean;
}

export interface AuthStore {
  providers: () => AuthProviderStatus[];
  mcpServers: () => AuthMcpServerInfo[];
  mcpErrors: () => Partial<Record<AuthMcpHost, string>> | undefined;
  fetchedAt: () => string | undefined;
  loading: () => boolean;
  loadError: () => string | undefined;
  activeFlow: () => AuthFlowSnapshot | undefined;
  submitting: () => boolean;
  actionError: () => string | undefined;
  needsAttentionCount: () => number;
  refresh: (includeMcp?: boolean) => Promise<void>;
  startFlow: (target: AuthFlowTarget) => Promise<void>;
  submitInput: (input: string) => Promise<boolean>;
  cancelFlow: () => Promise<void>;
  clearFinishedFlow: () => void;
  logoutMcp: (host: AuthMcpHost, serverName: string) => Promise<void>;
  ingestEvent: (flow: AuthFlowSnapshot) => void;
  reset: () => void;
}

export function createAuthStore(deps: AuthStoreDeps): AuthStore {
  const [providers, setProviders] = createSignal<AuthProviderStatus[]>([]);
  const [mcpServers, setMcpServers] = createSignal<AuthMcpServerInfo[]>([]);
  const [mcpErrors, setMcpErrors] = createSignal<Partial<Record<AuthMcpHost, string>> | undefined>();
  const [fetchedAt, setFetchedAt] = createSignal<string | undefined>();
  const [loading, setLoading] = createSignal(false);
  const [loadError, setLoadError] = createSignal<string | undefined>();
  const [activeFlow, setActiveFlow] = createSignal<AuthFlowSnapshot | undefined>();
  const [submitting, setSubmitting] = createSignal(false);
  const [actionError, setActionError] = createSignal<string | undefined>();
  let demoFlowSeq = 0;
  let epoch = 0;
  let refreshSeq = 0;
  const dismissedFlowIds = new Set<string>();
  const reauthFlowIds = new Set<string>();

  function rememberDismissed(flowId: string): void {
    dismissedFlowIds.add(flowId);
    if (dismissedFlowIds.size > 32) {
      const oldest = dismissedFlowIds.values().next().value;
      if (oldest) dismissedFlowIds.delete(oldest);
    }
  }

  function isTerminalPhase(phase: AuthFlowSnapshot["phase"]): boolean {
    return phase === "succeeded" || phase === "failed" || phase === "cancelled";
  }

  function isRunningPhase(phase: AuthFlowSnapshot["phase"]): boolean {
    return phase === "starting" || phase === "awaiting_user" || phase === "verifying";
  }

  /** 同一フローで incoming が current より古いスナップショットか判定する（verifying -> awaiting_user 再入力遷移は許可）。 */
  function isStaleUpdate(current: AuthFlowSnapshot, incoming: AuthFlowSnapshot): boolean {
    if (current.flowId !== incoming.flowId) return false;
    if (current.seq !== undefined && incoming.seq !== undefined) {
      return incoming.seq < current.seq;
    }
    // seq 未対応ホスト向けフォールバック: 終端状態からの逆戻りと starting への逆戻りのみ拒否する
    if (isTerminalPhase(current.phase) && !isTerminalPhase(incoming.phase)) return true;
    if (current.phase !== "starting" && incoming.phase === "starting") return true;
    return false;
  }

  // SolidJS 2.0 + Vitest SSR 環境でもリアクティブに評価されるよう素の関数にする
  const needsAttentionCount = () => {
    const providerNeeds = providers().filter((p) => p.available && !p.loggedIn && !p.error).length;
    const mcpNeeds = mcpServers().filter((s) => s.canLogin && s.status === "needs_auth").length;
    return providerNeeds + mcpNeeds;
  };

  function seedDemo(): void {
    epoch += 1;
    refreshSeq += 1;
    dismissedFlowIds.clear();
    reauthFlowIds.clear();
    const snap = createDemoAuthStatus();
    setProviders(snap.providers);
    setMcpServers(snap.mcpServers);
    setMcpErrors(undefined);
    setFetchedAt(snap.fetchedAt);
    setLoading(false);
    setLoadError(undefined);
    setActiveFlow(undefined);
    setSubmitting(false);
    setActionError(undefined);
  }

  async function refresh(includeMcp = true): Promise<void> {
    if (deps.demo()) {
      seedDemo();
      return;
    }
    const client = deps.socket();
    if (!client) {
      setLoadError(t("ホストに接続していません。", "Not connected to host."));
      return;
    }
    const curEpoch = epoch;
    const seq = ++refreshSeq;
    setLoading(true);
    setLoadError(undefined);
    try {
      const response = await client.request(
        { type: "auth_status_request", v: deps.version(), id: client.makeId(), includeMcp },
        25_000,
        { accept: (msg) => msg.type === "auth_status_response" },
      );
      if (curEpoch !== epoch || seq !== refreshSeq) return;
      if (response.type !== "auth_status_response") {
        setLoadError(t("認証状態を取得できませんでした。", "Could not fetch authentication status."));
        return;
      }
      setProviders(response.providers);
      setMcpServers(response.mcpServers);
      setMcpErrors(response.mcpErrors);
      setFetchedAt(response.fetchedAt);
      if (response.activeFlow) {
        setActiveFlow(response.activeFlow);
      } else {
        const cur = activeFlow();
        if (cur && isRunningPhase(cur.phase)) {
          const targetDone = cur.target.kind === "provider"
            ? response.providers.some((p) => p.provider === (cur.target as Extract<AuthFlowTarget, { kind: "provider" }>).provider && p.loggedIn)
            : response.mcpServers.some((s) => {
                const target = cur.target as Extract<AuthFlowTarget, { kind: "mcp" }>;
                return s.host === target.host && s.name === target.serverName && s.status === "connected";
              });
          const wasAlreadyAuthed = reauthFlowIds.has(cur.flowId);
          reauthFlowIds.delete(cur.flowId);
          if (targetDone && !wasAlreadyAuthed) {
            setActiveFlow({
              ...cur,
              phase: "succeeded",
              message: t("認証が完了しました。", "Authentication succeeded."),
              error: undefined,
            });
          } else {
            setActiveFlow({
              ...cur,
              phase: "failed",
              error: wasAlreadyAuthed
                ? t(
                    "接続が切断されたため再認証の結果を確認できませんでした。必要なら再度実行してください。",
                    "Could not confirm the re-authentication result after disconnecting. Please try again if needed.",
                  )
                : t(
                    "接続が切断されたため認証フローを確認できませんでした。必要なら再度開始してください。",
                    "Could not resume the authentication flow after disconnecting. Please start again if needed.",
                  ),
            });
          }
        }
      }
    } catch (error) {
      if (curEpoch !== epoch || seq !== refreshSeq) return;
      setLoadError(error instanceof Error ? error.message : t("認証状態を取得できませんでした。", "Could not fetch authentication status."));
    } finally {
      if (curEpoch === epoch && seq === refreshSeq) setLoading(false);
    }
  }

  async function startFlow(target: AuthFlowTarget): Promise<void> {
    setActionError(undefined);
    if (deps.demo()) {
      const flowId = `demo-auth-${++demoFlowSeq}`;
      if (target.kind === "provider" && target.provider === "codex") {
        setActiveFlow({
          flowId,
          target,
          phase: "awaiting_user",
          inputKind: "device_code",
          authUrl: "https://auth.openai.com/codex/device",
          userCode: "DEMO-429X",
          message: t("リンクを開き、下のワンタイムコードを入力してください。", "Open the link and enter the one-time code below."),
        });
      } else if (target.kind === "provider" && target.provider === "agy") {
        setActiveFlow({
          flowId,
          target,
          phase: "awaiting_user",
          inputKind: "code",
          authUrl: "https://accounts.google.com/o/oauth2/auth?client_id=demo&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback",
          message: t("リンクで認証し、表示されたコード（またはリダイレクト URL）を貼り付けて送信してください。", "Sign in at the link, then paste the code or redirect URL below."),
        });
      } else if (target.kind === "provider") {
        setActiveFlow({
          flowId,
          target,
          phase: "awaiting_user",
          inputKind: "code",
          authUrl: "https://claude.ai/oauth/authorize?demo=1",
          message: t("リンクで認証し、表示されたコードを貼り付けて送信してください。", "Sign in at the link, then paste the code below."),
        });
      } else {
        setActiveFlow({
          flowId,
          target,
          phase: "awaiting_user",
          inputKind: "callback_url",
          authUrl: `https://auth.example.com/oauth/authorize?server=${encodeURIComponent(target.serverName)}`,
          message: t("リンクで認証し、リダイレクト先の URL を貼り付けて送信してください。", "Authorize at the link, then paste the redirect URL below."),
        });
      }
      return;
    }

    const client = deps.socket();
    if (!client) {
      setActionError(t("ホストに接続していません。", "Not connected to host."));
      return;
    }
    const alreadyAuthedAtStart = target.kind === "provider"
      ? providers().some((p) => p.provider === target.provider && p.loggedIn)
      : mcpServers().some((s) => s.host === target.host && s.name === target.serverName && s.status === "connected");
    const curEpoch = epoch;
    setSubmitting(true);
    try {
      const response = await client.request(
        { type: "auth_flow_start_request", v: deps.version(), id: client.makeId(), target },
        15_000,
        { accept: (msg) => msg.type === "auth_flow_start_response" },
      );
      if (curEpoch !== epoch) return;
      if (response.type !== "auth_flow_start_response" || !response.ok || !response.flow) {
        setActionError(
          response.type === "auth_flow_start_response" && response.error
            ? response.error
            : t("認証を開始できませんでした。", "Could not start authentication."),
        );
        return;
      }
      const incoming = response.flow;
      if (alreadyAuthedAtStart) reauthFlowIds.add(incoming.flowId);
      if (dismissedFlowIds.has(incoming.flowId)) return;
      const cur = activeFlow();
      // 同期イベントで既に進んだ同一フローを古い start_response で巻き戻さない
      if (cur && cur.flowId === incoming.flowId && (isStaleUpdate(cur, incoming) || (cur.seq !== undefined && incoming.seq !== undefined && cur.seq >= incoming.seq) || (cur.authUrl && !incoming.authUrl))) {
        return;
      }
      setActiveFlow(incoming);
    } catch (error) {
      if (curEpoch !== epoch) return;
      setActionError(error instanceof Error ? error.message : t("認証を開始できませんでした。", "Could not start authentication."));
    } finally {
      if (curEpoch === epoch) setSubmitting(false);
    }
  }

  async function submitInput(rawInput: string): Promise<boolean> {
    const flow = activeFlow();
    if (!flow) return false;
    const trimmed = rawInput.trim();
    if (!trimmed) {
      setActionError(t("コードまたは URL を入力してください。", "Enter a code or redirect URL."));
      return false;
    }
    setActionError(undefined);
    if (deps.demo()) {
      setActiveFlow({ ...flow, phase: "succeeded", message: t("認証が完了しました（デモ）。", "Authenticated (demo).") });
      if (flow.target.kind === "mcp") {
        const { host, serverName } = flow.target;
        setMcpServers((prev) => prev.map((s) =>
          s.host === host && s.name === serverName
            ? { ...s, status: "connected", detail: t("✔ 接続済み", "✔ Connected") }
            : s,
        ));
      } else {
        const provider = flow.target.provider;
        setProviders((prev) => prev.map((p) =>
          p.provider === provider ? { ...p, loggedIn: true, account: p.account ?? "d***@example.com" } : p,
        ));
      }
      return true;
    }

    const client = deps.socket();
    if (!client) {
      setActionError(t("ホストに接続していません。", "Not connected to host."));
      return false;
    }
    const curEpoch = epoch;
    setSubmitting(true);
    try {
      const response = await client.request(
        { type: "auth_flow_submit_request", v: deps.version(), id: client.makeId(), flowId: flow.flowId, input: trimmed },
        15_000,
        { accept: (msg) => msg.type === "auth_flow_submit_response" },
      );
      if (curEpoch !== epoch) return false;
      if (response.type !== "auth_flow_submit_response" || !response.ok) {
        setActionError(
          response.type === "auth_flow_submit_response" && response.error
            ? response.error
            : t("送信に失敗しました。", "Failed to submit input."),
        );
        return false;
      }
      return true;
    } catch (error) {
      if (curEpoch !== epoch) return false;
      setActionError(error instanceof Error ? error.message : t("送信に失敗しました。", "Failed to submit input."));
      return false;
    } finally {
      if (curEpoch === epoch) setSubmitting(false);
    }
  }

  async function cancelFlow(): Promise<void> {
    const flow = activeFlow();
    if (!flow) return;
    const targetFlowId = flow.flowId;
    rememberDismissed(targetFlowId);
    setActionError(undefined);
    if (deps.demo()) {
      if (activeFlow()?.flowId === targetFlowId) setActiveFlow(undefined);
      return;
    }
    const client = deps.socket();
    if (!client) {
      if (activeFlow()?.flowId === targetFlowId) setActiveFlow(undefined);
      return;
    }
    const curEpoch = epoch;
    try {
      await client.request(
        { type: "auth_flow_cancel_request", v: deps.version(), id: client.makeId(), flowId: targetFlowId },
        10_000,
        { accept: (msg) => msg.type === "auth_flow_cancel_response" },
      );
    } catch {
      // ignore cancel errors and clear UI state
    } finally {
      if (curEpoch === epoch && activeFlow()?.flowId === targetFlowId) {
        setActiveFlow(undefined);
      }
    }
  }

  function clearFinishedFlow(): void {
    const flow = activeFlow();
    if (!flow) return;
    if (flow.phase === "succeeded" || flow.phase === "failed" || flow.phase === "cancelled") {
      rememberDismissed(flow.flowId);
      setActiveFlow(undefined);
      setActionError(undefined);
    }
  }

  async function logoutMcp(host: AuthMcpHost, serverName: string): Promise<void> {
    setActionError(undefined);
    if (deps.demo()) {
      setMcpServers((prev) => prev.map((s) =>
        s.host === host && s.name === serverName
          ? { ...s, status: "needs_auth", detail: t("! 認証が必要", "! Needs authentication") }
          : s,
      ));
      return;
    }
    const client = deps.socket();
    if (!client) {
      setActionError(t("ホストに接続していません。", "Not connected to host."));
      return;
    }
    const curEpoch = epoch;
    setSubmitting(true);
    try {
      const response = await client.request(
        { type: "auth_mcp_logout_request", v: deps.version(), id: client.makeId(), host, serverName },
        15_000,
        { accept: (msg) => msg.type === "auth_mcp_logout_response" },
      );
      if (curEpoch !== epoch) return;
      if (response.type !== "auth_mcp_logout_response" || !response.ok) {
        setActionError(
          response.type === "auth_mcp_logout_response" && response.error
            ? response.error
            : t("MCP の認証解除に失敗しました。", "Failed to log out MCP server."),
        );
        return;
      }
      await refresh(true);
    } catch (error) {
      if (curEpoch !== epoch) return;
      setActionError(error instanceof Error ? error.message : t("MCP の認証解除に失敗しました。", "Failed to log out MCP server."));
    } finally {
      if (curEpoch === epoch) setSubmitting(false);
    }
  }

  function ingestEvent(flow: AuthFlowSnapshot): void {
    if (dismissedFlowIds.has(flow.flowId)) return;
    const current = activeFlow();
    if (current && current.flowId !== flow.flowId && (flow.phase === "cancelled" || flow.phase === "failed")) {
      return;
    }
    if (current && current.flowId === flow.flowId && isStaleUpdate(current, flow)) {
      return;
    }
    setActiveFlow(flow);
    if (flow.error) setActionError(flow.error);
    if (flow.phase === "succeeded") {
      setActionError(undefined);
      void refresh(true);
    }
  }

  function reset(): void {
    epoch += 1;
    refreshSeq += 1;
    dismissedFlowIds.clear();
    setProviders([]);
    setMcpServers([]);
    setMcpErrors(undefined);
    setFetchedAt(undefined);
    setLoading(false);
    setLoadError(undefined);
    setActiveFlow(undefined);
    setSubmitting(false);
    setActionError(undefined);
  }

  return {
    providers,
    mcpServers,
    mcpErrors,
    fetchedAt,
    loading,
    loadError,
    activeFlow,
    submitting,
    actionError,
    needsAttentionCount,
    refresh,
    startFlow,
    submitInput,
    cancelFlow,
    clearFinishedFlow,
    logoutMcp,
    ingestEvent,
    reset,
  };
}
