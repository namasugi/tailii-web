import { PassThrough, type Writable } from "node:stream";
import { finished } from "node:stream/promises";
import type { EngineStreams } from "./wsServer.js";

type RelayOptions = {
  sendLine: (line: string) => void | Promise<void>;
  createOutput: (send: RelayOptions["sendLine"]) => Writable;
  start: (session: string, streams: EngineStreams) => Promise<void>;
  signal: AbortSignal;
};

type Channel = {
  name: string;
  input: PassThrough;
  controller: AbortController;
  pending: Map<string, "open" | "sent">;
};

type Attachment = { id: string; name: string; agent: string; conversationId?: string; api: boolean;
  acknowledged: boolean; listId?: string };

const reservedSessions = new Set(["hub", "hub-spawn", "gw-spawn", "engine-relay"]);

function sessionName(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}$/.test(value)
    && !reservedSessions.has(value.toLowerCase());
}

function wireObject(line: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch { return undefined; }
}

export function createApprovalRelay(options: RelayOptions) {
  let attaching: Attachment | undefined;
  let active: Channel | undefined;
  const children = new Set<Promise<void>>();

  function emit(record: Record<string, unknown>): void {
    void Promise.resolve(options.sendLine(JSON.stringify(record))).catch(() => undefined);
  }

  function close(): void {
    const channel = active;
    active = undefined;
    if (!channel) return;
    channel.pending.clear();
    channel.controller.abort();
    channel.input.end();
  }

  options.signal.addEventListener("abort", () => { attaching = undefined; close(); }, { once: true });

  function open(name: string): void {
    if (options.signal.aborted) return;
    const channel: Channel = { name, input: new PassThrough(), controller: new AbortController(), pending: new Map() };
    active = channel;
    const output = options.createOutput(line => {
      const record = wireObject(line);
      if (!record || active !== channel || typeof record.id !== "string" || !record.id || record.id.length > 256) return;
      if (record.type === "approval_request" && typeof record.tool === "string" && typeof record.summary === "string"
          && typeof record.cwd === "string") {
        if (channel.pending.has(record.id) || channel.pending.size >= 64) return;
        channel.pending.set(record.id, "open");
      } else if (record.type === "approval_decision_result" && channel.pending.get(record.id) === "sent"
          && (record.status === "applied" || record.status === "stale")) {
        channel.pending.delete(record.id);
      } else return;
      return options.sendLine(JSON.stringify({ ...record, v: 1, session: channel.name }));
    });
    const outputClosed = finished(output, { cleanup: true }).catch(() => undefined);
    channel.input.on("error", () => { if (active === channel) close(); });
    const child = Promise.resolve().then(() => {
      if (channel.controller.signal.aborted) return;
      return options.start(name, { input: channel.input, output, signal: channel.controller.signal });
    }).catch(() => undefined).then(async () => {
      output.end();
      await outputClosed;
      if (active === channel) {
        close();
        emit({ type: "web_approval_closed", v: 1, session: name });
      }
      channel.input.destroy();
      children.delete(child);
    });
    children.add(child);
  }

  function observeEngine(line: string): void {
    const record = wireObject(line);
    if (!record) return;
    if (record.type === "remote_pending_cleared" && record.kind === "approval" && active
        && record.session === active.name && typeof record.id === "string" && active.pending.get(record.id) === "open") {
      active.pending.delete(record.id);
    }
    const target = attaching;
    if (!target || record.id !== (target.acknowledged ? target.listId : target.id) || typeof record.id !== "string") return;
    if (record.type === "error") {
      attaching = undefined;
      return;
    }
    if (record.type !== "session_list_response" || !Array.isArray(record.sessions)) return;
    const runtime = record.sessions.find(row => row?.name === target.name);
    const identity = runtime?.providerSessionId ?? runtime?.claudeSessionId;
    const conflict = runtime && ((runtime.agent !== undefined && runtime.agent !== target.agent)
      || (runtime.executionRoute !== undefined && (runtime.executionRoute === "api") !== target.api)
      || (identity !== undefined && target.conversationId !== undefined && identity !== target.conversationId));
    if (target.acknowledged) {
      target.listId = undefined;
      if (!runtime && typeof record.nextCursor === "string") return;
    } else if (runtime?.alive === true && !conflict && ((identity === undefined
        && (target.conversationId !== undefined || runtime.agent === undefined))
        || (runtime.agent === undefined && target.agent !== "claude") || (target.api && runtime.executionRoute === undefined))) {
      // 通常の端末 reattach は識別子を省略する。対応する一覧応答まで broker は起動しない。
      target.acknowledged = true;
      return;
    }
    attaching = undefined;
    if (runtime?.alive === true && !conflict && (runtime.agent ?? "claude") === target.agent
        && (runtime.executionRoute === "api") === target.api
        && (target.conversationId === undefined || identity === target.conversationId)) open(target.name);
  }

  function fromBrowser(line: string): boolean {
    const record = wireObject(line);
    if (!record) return false;
    if (record.type === "session_reattach" || (record.type === "session_start" && record.deferSubscribe !== true)) {
      close();
      attaching = record.type === "session_reattach" && sessionName(record.name) && typeof record.id === "string"
        && (record.webAgent === "claude" || record.webAgent === "codex" || record.webAgent === "agy")
        && (record.webConversationId === undefined || typeof record.webConversationId === "string")
        && (record.webExecutionRoute === undefined || (record.webExecutionRoute === "api" && record.webAgent === "claude"))
        ? { id: record.id, name: record.name, agent: record.webAgent, conversationId: record.webConversationId,
          api: record.webExecutionRoute === "api", acknowledged: false } : undefined;
    } else if (record.type === "session_list_request" && attaching?.acknowledged && record.webAttachId === attaching.id
        && typeof record.id === "string") {
      attaching.listId = record.id;
    } else if (record.type === "session_idle_hint") {
      if (attaching?.name === record.name) attaching = undefined;
      if (active?.name === record.name) close();
    } else if (record.type === "approval_decision") {
      const channel = active;
      const { id, session, decision } = record;
      if (typeof id === "string" && id.length <= 256 && channel && session === channel.name
          && channel.pending.get(id) === "open" && (decision === "allow" || decision === "deny")) {
        channel.pending.set(id, "sent");
        channel.input.write(JSON.stringify({ type: "approval_decision", v: 1, id, decision }) + "\n");
      } else if (typeof id === "string" && id.length <= 256) {
        emit({ type: "error", v: 1, id, code: "approval_unavailable", message: "この会話の承認は有効ではありません。" });
      }
      return true;
    }
    return false;
  }

  return { observeEngine, fromBrowser, drained: () => Promise.all(children) };
}
