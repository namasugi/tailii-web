import { afterEach, describe, expect, it, vi } from "vitest";
import { directApiRequest, directApiSettings, directApiUsage, type DirectApiConversation } from "../src/domain/directApi";
import type { DirectApiJobReply } from "../src/protocol/directApiWire";
import type { ControlMessage } from "../src/protocol/messages";
import { decodeWireMessage, WsClient, type SocketLike } from "../src/protocol/wsClient";
import type { DirectApiArchive } from "../src/stores/directApiArchive";
import { directApiThumbnail, identifyDirectApiFile } from "../src/stores/directApiFiles";
import { createDirectApiStore, newDirectApiConversation, type DirectApiSnapshot } from "../src/stores/directApiStore";

type Job = Extract<ControlMessage, { type: "api_delegate_job_request" }>;
type JobReply = Pick<DirectApiJobReply, "state" | "result" | "error">;
const source = { mode: "environment", environmentVariable: "TAILII_TEST_EXECUTION_KEY" } as const;
const completed: JobReply = { state: "succeeded", result: {
  text: "模擬応答", model: "claude-sonnet-5-5", inputTokens: 5, outputTokens: 9, estimatedCostUsd: .001, stopReason: "end_turn",
} };

function memoryArchive(): DirectApiArchive {
  const records = new Map<string, DirectApiConversation>();
  return {
    async list(scope) {
      return structuredClone([...records].filter(([key]) => key.startsWith(scope + ":")).map(([, thread]) => thread));
    },
    async update(scope, id, operation) {
      const key = scope + ":" + id;
      const next = structuredClone(operation(records.get(key)));
      records.set(key, next);
      return next;
    },
    async remove(scope, id, check) {
      const key = scope + ":" + id;
      const found = records.get(key);
      if (found && !check(found)) return false;
      records.delete(key);
      return true;
    },
  };
}

function fakeHost(archive: DirectApiArchive, onJob: (job: Job) => JobReply | void, options: { ready?: boolean; supported?: boolean } = {}) {
  const requests: ControlMessage[] = [];
  let snapshot: DirectApiSnapshot | undefined;
  const socket: SocketLike = {
    readyState: 1, onopen: null, onclose: null, onerror: null, onmessage: null,
    close() {}, send(frame) {
      const request = JSON.parse(frame) as ControlMessage;
      requests.push(request);
      let response: ControlMessage | undefined;
      if (request.type === "api_delegate_options_request") {
        response = { type: "api_delegate_options_response", v: 2, id: request.id, supported: true,
          supportsJobs: options.supported === false ? undefined : true, supportsAttachments: true, supportsHistory: true, supportsOpenAI: true,
          hostApiKeys: { claude: true, openai: true, supportsKeySources: true },
          jobHostApiKeys: { claude: options.ready !== false, openai: true } };
      } else if (request.type === "api_delegate_job_request") {
        const reply = onJob(request);
        if (reply) response = { type: "api_delegate_job_response", v: 2, id: request.id, jobId: request.jobId, ...reply };
      }
      if (response) this.onmessage?.(new MessageEvent("message", { data: JSON.stringify(response) }));
    },
  };
  const url = "ws://localhost/ws";
  const client = new WsClient({ url, createSocket: () => socket });
  client.connect();
  socket.onopen?.(new Event("open"));
  socket.onmessage?.(new MessageEvent("message", { data: '{"type":"channel_hello","v":2,"maxVersion":2}' }));
  const store = createDirectApiStore(value => { snapshot = value; }, archive, async value => value);
  store.configure(url, false, client, 2);
  return {
    ...store, client, current: () => snapshot!, jobs: () => requests.filter((item): item is Job => item.type === "api_delegate_job_request"),
    options: () => requests.find(item => item.type === "api_delegate_options_request"),
    close() { store.dispose(); client.disconnect(); },
  };
}

afterEach(() => vi.useRealTimers());

describe("直接APIのジョブと履歴", () => {
  it("送信前にジョブIDを保存し、同じ会話への二重送信と切断後の再実行を防ぐ", async () => {
    vi.useFakeTimers();
    const archive = memoryArchive();
    const host = fakeHost(archive, () => {});
    const thread = newDirectApiConversation("claude", "元の会話");
    const settings = { ...thread.settings, model: "claude-sonnet-5-5", keySource: source };
    const sent = host.submit(thread, settings, "引き継いだ依頼文", []);
    await expect(host.submit(thread, settings, "重複", [])).rejects.toThrow("応答");
    const threadId = await sent;
    const saved = host.current().conversations[0]!;
    const running = saved.turns[0]!;
    expect(saved).toMatchObject({ id: threadId, sourceTitle: "元の会話", turns: [{ state: "running", prompt: "引き継いだ依頼文" }] });
    expect(host.options()).toMatchObject({ includeJobs: true, keySources: { claudeExecution: source } });
    expect(host.jobs()).toEqual([expect.objectContaining({ action: "start", jobId: running.jobId,
      request: expect.objectContaining({ apiKey: "", useHostApiKey: true, model: settings.model, keySource: source, history: [] }) })]);
    expect(JSON.stringify(saved)).not.toContain("apiKey");
    await expect(host.removeConversation(saved)).rejects.toThrow("終了");
    host.close();

    const resumed = fakeHost(archive, () => completed);
    await resumed.checkStatus();
    await vi.advanceTimersByTimeAsync(100);
    expect(resumed.jobs().map(({ action, jobId }) => [action, jobId])).toEqual([["status", running.jobId]]);
    const finished = resumed.current().conversations[0]!;
    expect(finished.turns[0]).toMatchObject({ state: "succeeded", result: completed.result });
    expect(directApiUsage(finished.turns)).toEqual({ confirmed: 1, cost: .001, unknown: 0 });
    await resumed.submit(finished, settings, "続き", []);
    expect(resumed.jobs().at(-1)).toMatchObject({ action: "start", request: { history: [{ prompt: running.prompt, response: "模擬応答" }] } });
    resumed.configure("ws://second.local/ws", false, resumed.client, 2);
    await resumed.checkStatus();
    expect(resumed.current().conversations).toEqual([]);
    resumed.close();
  });

  it("早いunknownを保留し、確定後の手動照会で成功結果を復元できる", async () => {
    vi.useFakeTimers();
    let ready = false;
    const host = fakeHost(memoryArchive(), job => job.action === "start" ? { state: "running" }
      : ready ? completed : { state: "unknown", error: "outcome_unknown" });
    const thread = newDirectApiConversation("claude");
    await host.submit(thread, { ...thread.settings, model: "claude-sonnet-5-5" }, "依頼", []);
    await vi.advanceTimersByTimeAsync(100);
    expect(host.current().conversations[0]?.turns[0]?.state).toBe("running");
    await vi.advanceTimersByTimeAsync(45_000);
    const saved = host.current().conversations[0]!;
    expect(saved.turns[0]?.state).toBe("unknown");
    ready = true;
    await host.checkStatus(saved, saved.turns[0]!);
    expect(host.current().conversations[0]?.turns[0]?.state).toBe("succeeded");
    expect(host.jobs().filter(job => job.action === "start")).toHaveLength(1);
    await host.removeConversation(host.current().conversations[0]!);
    expect(host.current().conversations).toEqual([]);
    host.close();
  });

  it("未対応ホストやHubで取得できないキーではstartを送らない", async () => {
    const draft = newDirectApiConversation("claude");
    const settings = { ...draft.settings, model: "claude-sonnet-5-5", keySource: source };
    for (const options of [{ supported: false }, { ready: false }]) {
      const host = fakeHost(memoryArchive(), () => {}, options);
      await expect(host.submit(draft, settings, "依頼", [])).rejects.toThrow();
      expect(host.jobs()).toEqual([]);
      host.close();
    }
  });

  it("結果型と転送先を検証し、不正なモデル結果や原本パスを取り込まない", () => {
    const good = { type: "api_delegate_job_response", v: 2, id: "request", jobId: "a".repeat(32), ...completed };
    expect(decodeWireMessage(JSON.stringify(good))).toEqual(good);
    expect(decodeWireMessage(JSON.stringify({ ...good, jobId: "a" }))).toBeUndefined();
    expect(decodeWireMessage(JSON.stringify({ ...good, result: { ...good.result, estimatedCostUsd: "0" } }))).toBeUndefined();
    expect(decodeWireMessage(JSON.stringify({ type: "web_api_upload_response", v: 2, id: "request", uploadId: "a".repeat(32),
      path: "/different/location/web-api-" + "a".repeat(32) + ".txt" }))).toBeUndefined();
  });

  it("明示された画像モデルと今回選んだ画像を送り、以前の画像を引き継がない", async () => {
    const original = { path: "/host/.tailii/uploads/web-api-" + "a".repeat(32) + ".png", name: "参照.png", kind: "image" as const };
    const settings = { ...directApiSettings("openai"), model: "gpt-image-2.5-flare-2026-09-08" };
    const thread = newDirectApiConversation("openai");
    thread.turns.push({ jobId: "b".repeat(32), createdAt: Date.now(), topic: 0, state: "succeeded", model: settings.model,
      prompt: "先の依頼", result: { ...completed.result!, model: settings.model }, attachments: [original] });
    const request = directApiRequest(thread, settings, "配色を変える", [{ ...original, name: "今回の参照.png" }]);
    expect(request.model).toBe(settings.model);
    expect(request.attachments).toEqual([{ path: original.path, name: "今回の参照.png" }]);
    expect(request.history).toMatchObject([{ prompt: "先の依頼", attachments: undefined }]);
    const id = "api-image-00000000-0000-0000-0000-000000000000";
    const thumbnail = "iVBORw0KGgo=";
    const image = { id, path: "/host/.tailii/api-delegate-jobs/" + "a".repeat(64) + "/" + id + ".jpeg",
      mime: "image/jpeg" as const, width: 1024, height: 1024, thumbnail };
    expect(directApiThumbnail(image)).toBe("data:image/png;base64," + thumbnail);
    expect((await identifyDirectApiFile(new File(["%PDF-1.6"], "資料.pdf"))).kind).toBe("pdf");
    expect((await identifyDirectApiFile(new File(["添付するノート"], "note.txt"))).kind).toBe("text");
  });
});
