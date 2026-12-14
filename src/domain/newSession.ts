import { t } from "../i18n/locale";
import type { SessionInfo } from "../protocol/messages";
import { validApiAgentConfig, type ApiAgentConfig } from "../protocol/apiAgentWire";
import { WireRequestError, type WsClient } from "../protocol/wsClient";
import { ensureApiAgentReady } from "./apiAgent";
import { normalizeSessionList, type SessionListItem } from "./sessionFilters";

export type NewSessionAgent = SessionListItem["agent"];

export interface NewSessionDraft {
  cwd: string;
  agent: NewSessionAgent;
  model?: string;
  title?: string;
  apiAgent?: ApiAgentConfig;
}

export interface NewSessionModel {
  id: string;
  label: string;
}

export interface NewSessionModels {
  choices: NewSessionModel[];
  defaultLabel?: string;
}

export interface NewSessionChannel {
  socket: Pick<WsClient, "makeId" | "request">;
  version: number;
}

export class SessionCreationUnconfirmed extends Error {
  constructor(message = t(
    "起動結果を確認できませんでした。会話一覧で作成されたか確認してください。",
    "Could not confirm session startup. Check the session list to see if it was created.",
  )) {
    super(message);
  }
}

// host-ts/src/codex/threadStart.ts と同じ待機時間。Codex は起動時に AGENTS.md を読む。
const codexSessionStartTimeout = 390_000;

export function isSessionFolder(path: string): boolean {
  return !path.includes("\0") && (path.startsWith("/") || path === "~" || path.startsWith("~/"));
}

export function parentSessionFolder(path: string): string | undefined {
  if (!isSessionFolder(path)) return undefined;
  const folder = path.replace(/\/+$/, "");
  if (!folder || folder === "~") return undefined;
  return folder.slice(0, folder.lastIndexOf("/")) || "/";
}

function isChildName(name: string): boolean {
  return name !== "" && name !== "." && name !== ".." && !name.includes("/") && !name.includes("\0");
}

export function childSessionFolder(path: string, name: string): string {
  return `${path.replace(/\/+$/, "")}/${name}`;
}

export async function browseSessionFolders({ socket, version }: NewSessionChannel, path: string): Promise<string[]> {
  if (!isSessionFolder(path)) throw new Error(t("ホスト上のフォルダのパスを入力してください。", "Enter a folder path on the host."));
  const response = await socket.request({ type: "browse_request", v: version, id: socket.makeId(), path }, undefined, {
    accept: (message) => message.type === "browse_response" && message.path === path,
  });
  if (response.type !== "browse_response" || response.path !== path) {
    throw new Error(t("作業フォルダの応答を確認できませんでした。", "Could not verify the working folder response."));
  }
  return [...new Set(response.entries.filter(isChildName))];
}

export async function loadSessionModels({ socket, version }: NewSessionChannel, agent: NewSessionAgent): Promise<NewSessionModels> {
  const request = { v: version, id: socket.makeId() };
  if (agent === "agy") {
    const response = await socket.request({ ...request, type: "agy_draft_models_request" }, undefined, {
      accept: (message) => message.type === "agy_draft_models_response",
    });
    if (response.type !== "agy_draft_models_response") throw new Error(t("モデル一覧を確認できませんでした。", "Could not load the model list."));
    if (response.error) throw new Error(response.error);
    return {
      choices: response.models.map(({ modelId, name }) => ({ id: modelId, label: name })),
      defaultLabel: response.models.find(({ modelId }) => modelId === response.currentModelId)?.name,
    };
  }

  const message = agent === "codex"
    ? { ...request, type: "codex_model_list_request" as const }
    : { ...request, type: "claude_model_list_request" as const };
  const expectedType = agent === "codex" ? "codex_model_list_response" : "claude_model_list_response";
  const response = await socket.request(message, undefined, {
    accept: (message) => message.type === expectedType,
  });
  if (response.type !== expectedType) throw new Error(t("モデル一覧を確認できませんでした。", "Could not load the model list."));
  return {
    choices: response.models.map(({ id, displayName }) => ({ id, label: displayName })),
    defaultLabel: response.models.find(({ isDefault }) => isDefault)?.displayName,
  };
}

export function newSessionName(): string {
  // getRandomValues は HTTP で開いた場合も使える。
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(12));
  return `web-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function createdSessionItem(runtime: SessionInfo, draft: NewSessionDraft): SessionListItem {
  const [item] = normalizeSessionList([], [{
    ...runtime,
    agent: runtime.agent ?? draft.agent,
    displayTitle: runtime.displayTitle || draft.title?.trim() || t("新しい会話", "New conversation"),
  }]);
  if (!item || item.agent !== draft.agent || item.api !== !!draft.apiAgent) {
    throw new SessionCreationUnconfirmed(t(
      "起動した会話の実行方法を確認できませんでした。会話一覧を確認してください。",
      "Could not confirm the execution mode of the started conversation. Check the session list.",
    ));
  }
  return { ...item, updatedAt: runtime.updatedAt ?? Math.floor(Date.now() / 1000) };
}

export async function startNewSession(
  channel: NewSessionChannel, draft: NewSessionDraft, name: string,
  options: { reportPreparation?: (text: string) => void; current?: () => boolean; resumeSessionId?: string } = {},
): Promise<SessionListItem> {
  if (!isSessionFolder(draft.cwd)) throw new Error(t("ホスト上のフォルダのパスを入力してください。", "Enter a folder path on the host."));
  if (draft.apiAgent) {
    if (draft.agent !== "claude" || !validApiAgentConfig(draft.apiAgent)) {
      throw new Error(t("API 作業の設定を確認してください。", "Please check your API agent configuration."));
    }
    await ensureApiAgentReady(channel, options.reportPreparation, options.current);
    if (options.current && !options.current()) {
      throw new Error(t("ホストとの接続が変わりました。もう一度お試しください。", "Host connection changed. Please try again."));
    }
  }
  const { socket, version } = channel;
  const timeout = draft.agent === "codex" ? codexSessionStartTimeout : 60_000;
  try {
    const response = await socket.request({
      type: "session_start", v: version, id: socket.makeId(), cwd: draft.cwd,
      name, agentType: draft.agent, title: draft.title?.trim() || undefined, deferSubscribe: true,
      ...(options.resumeSessionId ? { resumeSessionId: options.resumeSessionId } : {}),
      ...(draft.apiAgent ? { executionRoute: "api", apiAgent: draft.apiAgent } :
        draft.agent === "codex" ? { codexModel: draft.model } : { model: draft.model }),
    }, timeout, { accept: (message) => message.type === "session_list_response" });
    const runtime = response.type === "session_list_response"
      ? response.sessions.find((entry) => entry.name === (response.adoptedName ?? name)) : undefined;
    if (!runtime || (options.resumeSessionId && (runtime.providerSessionId ?? runtime.claudeSessionId) !== options.resumeSessionId)) {
      throw new SessionCreationUnconfirmed();
    }
    return createdSessionItem(runtime, draft);
  } catch (error) {
    if (error instanceof WireRequestError) {
      switch (error.code) {
        case "codex_start_uncertain":
          throw new SessionCreationUnconfirmed(error.message || undefined);
        case "codex_terminal_failed":
        case "session_prepare_heartbeat_failed":
        case "internal_error":
          throw new SessionCreationUnconfirmed(t(
            `${error.message} 会話一覧を確認してください。`,
            `${error.message} Please check the session list.`,
          ));
        default:
          throw error;
      }
    }
    if (error instanceof SessionCreationUnconfirmed) throw error;
    throw new SessionCreationUnconfirmed();
  }
}

export const demoSessionHome = "/demo";

export const demoSessionModels: Record<NewSessionAgent, NewSessionModels> = {
  claude: {
    choices: [
      { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
      { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
      { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
    ],
    defaultLabel: "Claude Sonnet 5.5",
  },
  codex: {
    choices: [
      { id: "gpt-6.2-sol", label: "GPT-6.2 Sol" },
      { id: "gpt-6.1-codex", label: "GPT-6.1 Codex" },
    ],
    defaultLabel: "GPT-6.2 Sol",
  },
  agy: {
    choices: [
      { id: "gemini-3.1-pro", label: "Gemini 3.1 Pro" },
      { id: "gemini-3-flash", label: "Gemini 3 Flash" },
    ],
    defaultLabel: "Gemini 3.1 Pro",
  },
};

function resolveDemoFolder(path: string): string {
  const parts: string[] = [];
  for (const part of path.replace(/^~(?=\/|$)/, demoSessionHome).split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return "/" + parts.join("/");
}

export function browseDemoSessionFolders(path: string, folders: readonly string[]): string[] {
  const base = resolveDemoFolder(path).replace(/\/$/, "") + "/";
  const entries = [demoSessionHome, ...folders].flatMap((folder) => {
    if (!folder.startsWith(base)) return [];
    const [name] = folder.slice(base.length).split("/");
    return name && !name.startsWith(".") ? [name] : [];
  });
  return [...new Set(entries)].sort();
}

export function createDemoSession(draft: NewSessionDraft, name: string): SessionListItem {
  if (!isSessionFolder(draft.cwd)) throw new Error(t("作業フォルダのパスを入力してください。", "Enter a working folder path."));
  return createdSessionItem({
    name: `demo-${name}`, cwd: resolveDemoFolder(draft.cwd), alive: true, agent: draft.agent,
    ...(draft.apiAgent ? { executionRoute: "api" } : {}),
  }, draft);
}
