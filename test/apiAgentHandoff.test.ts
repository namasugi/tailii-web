import { describe, expect, test, vi } from "vitest";
import { initialApiAgentConfig } from "../src/domain/apiAgent";
import {
  estimateApiAgentHandoff, handoffWork, returnToPlanWork, sufficientHandoffBudget, withHandoffEstimate,
} from "../src/domain/apiAgentHandoff";
import { type SessionListItem } from "../src/domain/sessionFilters";
import { isApiAgentHandoffMessage, type ApiAgentHandoffEstimate } from "../src/protocol/apiAgentHandoff";
import type { ControlMessage } from "../src/protocol/messages";

const sessionId = "98cc4122-019a-4cf5-aa55-020565ae2eca";
const item: SessionListItem = {
  key: `claude:${sessionId}`, sessionId, sessionName: "cs-test", agent: "claude", cwd: "/work", title: "対象の会話",
  live: true, peerLive: false, peerBridged: false, busy: false, turn: false, worktree: false,
  api: false, unread: false, pinned: false, running: 0,
};
const estimate: ApiAgentHandoffEstimate = { type: "api_agent_handoff_estimate_response", id: "estimate", v: 2,
  ok: true, supportsRouteGuard: true, contextTokens: 500, suggestedPermissionMode: "plan", estimatedUsd: 3.21 };
const ready = { type: "api_agent_prepare_response", v: 2, id: "prepare", state: "ready" } as const;

function channel() {
  const request = vi.fn<(message: ControlMessage) => Promise<ControlMessage>>();
  return { request, channel: { socket: { makeId: () => "id", request }, version: 2 } };
}

describe("API 作業の経路切り替え", () => {
  test("古いホストは見積もりの応答があっても切り替えられない", async () => {
    const { request, channel: wire } = channel();
    request.mockResolvedValueOnce({ ...estimate, supportsRouteGuard: undefined });
    await expect(estimateApiAgentHandoff(wire, item, initialApiAgentConfig.model)).rejects.toThrow("このホストでは");
    expect(request.mock.calls.map(([message]) => message.type)).toEqual(["api_agent_handoff_estimate_request"]);
  });

  test("見積から権限を引き継ぎ、予算は概算の 1.5 倍を 0.5 USD 刻みで提案する", () => {
    const config = withHandoffEstimate(initialApiAgentConfig, estimate);
    expect(config.permissionMode).toBe("plan");
    expect(config.budget.turnUsd).toBe(5);
    expect(sufficientHandoffBudget(config, estimate)).toBe(true);
    expect(sufficientHandoffBudget(initialApiAgentConfig, estimate)).toBe(false);
  });

  test("SDK を準備し、見積が有効なときだけ同じ会話IDと既存の権限で引き継ぐ", async () => {
    const config = withHandoffEstimate(initialApiAgentConfig, estimate);
    const { request, channel: wire } = channel();
    request.mockResolvedValueOnce(ready).mockResolvedValueOnce(estimate)
      .mockResolvedValueOnce({ type: "api_agent_handoff_result", id: "switch", v: 2, ok: true, session: "cs-test" });
    expect(await handoffWork(item, config, estimate, () => {})(wire, () => true)).toEqual({ state: "changed", route: "api", session: "cs-test" });
    expect(request.mock.calls.map(([message]) => message.type)).toEqual([
      "api_agent_prepare_request", "api_agent_handoff_estimate_request", "api_agent_handoff",
    ]);
    expect(request.mock.calls[2]![0]).toMatchObject({ conversationId: sessionId, cwd: item.cwd, config,
      name: item.sessionName, webRouteGuard: true });
    expect(request.mock.calls[2]![0]).not.toHaveProperty("confirmTailiiBotProvider");
  });

  test("更新後の見積が変わったら新しい確認を求め、引き継ぎを送らない", async () => {
    const config = withHandoffEstimate(initialApiAgentConfig, estimate);
    const { request, channel: wire } = channel();
    request.mockResolvedValueOnce(ready).mockResolvedValueOnce({ ...estimate, contextTokens: 900 });
    expect(await handoffWork(item, config, estimate, () => {})(wire, () => true)).toMatchObject({ state: "rejected" });
    expect(request).toHaveBeenCalledTimes(2);
    expect(await handoffWork(item, { ...config, permissionMode: "acceptEdits" }, estimate, () => {})(wire, () => true))
      .toMatchObject({ state: "rejected" });
    expect(request).toHaveBeenCalledTimes(2);
  });

  test("停止中は会話IDで定額に戻せる。通信が切れたら結果不明として再送しない", async () => {
    const { request, channel: wire } = channel();
    request.mockRejectedValueOnce(new Error("disconnected"));
    const result = await returnToPlanWork({ ...item, api: true, live: false, sessionName: undefined })(wire, () => true);
    expect(result.state).toBe("unknown");
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0]![0]).toMatchObject({ type: "api_agent_return", expectedConversationId: sessionId });
    expect(isApiAgentHandoffMessage(request.mock.calls[0]![0] as Record<string, unknown>)).toBe(true);
  });
});
