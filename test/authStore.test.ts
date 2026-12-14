import { describe, expect, it, vi } from "vitest";
import { decodeWireMessage, type WsClient } from "../src/protocol/wsClient";
import { createAuthStore } from "../src/stores/authStore";
import type { ControlMessage } from "../src/protocol/messages";

describe("authStore & wire messages", () => {
  it("decodes auth wire messages strictly", () => {
    const status = decodeWireMessage(JSON.stringify({
      type: "auth_status_response",
      v: 2,
      id: "w1",
      providers: [{ provider: "claude", available: true, loggedIn: true, account: "a***@example.com" }],
      mcpServers: [{ host: "claude", name: "notion", status: "needs_auth", canLogin: true }],
      fetchedAt: "2026-12-14T12:00:00Z",
    }));
    expect(status?.type).toBe("auth_status_response");

    const evt = decodeWireMessage(JSON.stringify({
      type: "auth_flow_event",
      v: 2,
      flow: {
        flowId: "auth-1",
        target: { kind: "provider", provider: "codex" },
        phase: "awaiting_user",
        inputKind: "device_code",
        authUrl: "https://auth.openai.com/codex/device",
        userCode: "AB12-CD34",
      },
    }));
    expect(evt?.type).toBe("auth_flow_event");

    // Rejects malformed auth_flow_event without flow.target
    expect(decodeWireMessage(JSON.stringify({
      type: "auth_flow_event",
      v: 2,
      flow: { flowId: "auth-1", phase: "starting", inputKind: "none" },
    }))).toBeUndefined();
  });

  it("supports demo mode status, flow start, submit, and MCP logout", async () => {
    const store = createAuthStore({
      socket: () => undefined,
      version: () => 2,
      demo: () => true,
    });

    await store.refresh();
    expect(store.providers().length).toBe(3);
    expect(store.needsAttentionCount()).toBe(3); // agy signed out + 2 claude MCP needs_auth

    await store.startFlow({ kind: "mcp", host: "claude", serverName: "plugin:docs:notion" });
    expect(store.activeFlow()?.phase).toBe("awaiting_user");
    expect(store.activeFlow()?.inputKind).toBe("callback_url");

    const ok = await store.submitInput("http://localhost:54321/callback?code=demo");
    expect(ok).toBe(true);
    expect(store.activeFlow()?.phase).toBe("succeeded");
    expect(store.mcpServers().find((s) => s.name === "plugin:docs:notion")?.status).toBe("connected");

    await store.logoutMcp("claude", "plugin:docs:notion");
    expect(store.mcpServers().find((s) => s.name === "plugin:docs:notion")?.status).toBe("needs_auth");
  });

  it("handles live host requests and pushes auth_flow_event updates", async () => {
    const sent: ControlMessage[] = [];
    const fakeClient = {
      makeId: () => `id-${sent.length + 1}`,
      request: vi.fn(async (msg: ControlMessage) => {
        sent.push(msg);
        if (msg.type === "auth_status_request") {
          return {
            type: "auth_status_response",
            v: 2,
            id: msg.id,
            providers: [{ provider: "agy", available: true, loggedIn: false }],
            mcpServers: [],
            fetchedAt: "2026-12-14T12:00:00Z",
          } satisfies ControlMessage;
        }
        if (msg.type === "auth_flow_start_request") {
          return {
            type: "auth_flow_start_response",
            v: 2,
            id: msg.id,
            ok: true,
            flow: {
              flowId: "flow-99",
              target: msg.target,
              phase: "starting",
              inputKind: "code",
            },
          } satisfies ControlMessage;
        }
        if (msg.type === "auth_flow_submit_request") {
          return { type: "auth_flow_submit_response", v: 2, id: msg.id, ok: true } satisfies ControlMessage;
        }
        throw new Error(`unexpected ${msg.type}`);
      }),
    } as unknown as WsClient;

    const store = createAuthStore({
      socket: () => fakeClient,
      version: () => 2,
      demo: () => false,
    });

    await store.refresh();
    expect(store.providers()[0]?.loggedIn).toBe(false);

    await store.startFlow({ kind: "provider", provider: "agy" });
    expect(store.activeFlow()?.flowId).toBe("flow-99");

    store.ingestEvent({
      flowId: "flow-99",
      seq: 2,
      target: { kind: "provider", provider: "agy" },
      phase: "awaiting_user",
      inputKind: "code",
      authUrl: "https://accounts.google.com/o/oauth2/auth?demo=1",
    });
    expect(store.activeFlow()?.authUrl).toBe("https://accounts.google.com/o/oauth2/auth?demo=1");

    // verifying -> awaiting_user 再入力遷移（M-1）を許可しつつ、seq が古いイベントは無視する
    store.ingestEvent({
      flowId: "flow-99",
      seq: 3,
      target: { kind: "provider", provider: "agy" },
      phase: "verifying",
      inputKind: "code",
      authUrl: "https://accounts.google.com/o/oauth2/auth?demo=1",
    });
    expect(store.activeFlow()?.phase).toBe("verifying");

    store.ingestEvent({
      flowId: "flow-99",
      seq: 4,
      target: { kind: "provider", provider: "agy" },
      phase: "awaiting_user",
      inputKind: "code",
      authUrl: "https://accounts.google.com/o/oauth2/auth?demo=1",
      error: "retry",
    });
    expect(store.activeFlow()?.phase).toBe("awaiting_user");

    // seq 3 (古い) は拒否される
    store.ingestEvent({
      flowId: "flow-99",
      seq: 3,
      target: { kind: "provider", provider: "agy" },
      phase: "verifying",
      inputKind: "code",
    });
    expect(store.activeFlow()?.phase).toBe("awaiting_user");

    const ok = await store.submitInput("code-xyz");
    expect(ok).toBe(true);
    expect(sent.some((m) => m.type === "auth_flow_submit_request")).toBe(true);
  });

  it("excludes provider status-check errors from needsAttentionCount (M-1) and surfaces reconnect outcome when activeFlow disappears (H-1)", async () => {
    let loggedInNow = false;
    let flowSeq = 0;
    const fakeClient = {
      makeId: () => `id-${++flowSeq}`,
      request: vi.fn(async (msg: ControlMessage) => {
        if (msg.type === "auth_status_request") {
          return {
            type: "auth_status_response",
            v: 2,
            id: msg.id,
            providers: [
              { provider: "claude", available: true, loggedIn: false, error: "認証状態の確認がタイムアウトしました。" },
              { provider: "codex", available: true, loggedIn: loggedInNow },
            ],
            mcpServers: [],
            fetchedAt: "2026-12-14T12:00:00Z",
          } satisfies ControlMessage;
        }
        if (msg.type === "auth_flow_start_request") {
          return {
            type: "auth_flow_start_response",
            v: 2,
            id: msg.id,
            ok: true,
            flow: { flowId: `flow-h1-${++flowSeq}`, target: msg.target, phase: "awaiting_user", inputKind: "device_code" },
          } satisfies ControlMessage;
        }
        throw new Error(`unexpected ${msg.type}`);
      }),
    } as unknown as WsClient;

    const store = createAuthStore({
      socket: () => fakeClient,
      version: () => 2,
      demo: () => false,
    });

    // M-1: claude (error) is NOT counted in needsAttentionCount; only codex (!loggedIn && !error) counts
    await store.refresh();
    expect(store.needsAttentionCount()).toBe(1);

    // H-1: running flow disappears on refresh while still logged out -> explicit failed notice (not silently erased)
    await store.startFlow({ kind: "provider", provider: "codex" });
    expect(store.activeFlow()?.phase).toBe("awaiting_user");
    await store.refresh();
    expect(store.activeFlow()?.phase).toBe("failed");
    expect(store.activeFlow()?.error).toBeTruthy();

    // H-1: running flow finishes on host while disconnected -> refresh sees codex loggedIn -> marks succeeded
    await store.startFlow({ kind: "provider", provider: "codex" });
    loggedInNow = true;
    await store.refresh();
    expect(store.activeFlow()?.phase).toBe("succeeded");

    // N-2: re-auth started while already logged in -> if activeFlow disappears on reconnect, do NOT falsely report succeeded
    await store.startFlow({ kind: "provider", provider: "codex" });
    await store.refresh();
    expect(store.activeFlow()?.phase).toBe("failed");
    expect(store.activeFlow()?.error).toContain("再認証");
  });
});
