import { createSignal } from "solid-js";
import { t } from "../i18n/locale";
import { readStored, writeStored, type BrowserStorage, type SessionListItem } from "../domain/sessionFilters";
import type { ControlMessage } from "../protocol/messages";
import type { CodexPermissionSnapshot, CodexTurnSettings } from "../protocol/sessionSettingsWire";
import type { WsClient } from "../protocol/wsClient";

function localizedOption<const K extends string>(key: K, ja: string, en: string): readonly [K, string] {
  const pair = [key, ja] as unknown as [K, string];
  Object.defineProperty(pair, "1", {
    get: () => t(ja, en),
    enumerable: true,
  });
  return pair;
}

export const claudeModes = [
  localizedOption("default", "通常", "Default"),
  localizedOption("acceptEdits", "編集を自動許可", "Auto-accept edits"),
  localizedOption("plan", "プラン", "Plan"),
  localizedOption("auto", "自動", "Auto"),
] as const;
export const codexModes = [
  localizedOption("default", "通常", "Default"),
  localizedOption("plan", "プラン", "Plan"),
] as const;
export const codexSandboxes = [
  localizedOption("read-only", "読み取り専用", "Read-only"),
  localizedOption("workspace-write", "編集可", "Editable"),
] as const;
export const codexApprovals = [
  localizedOption("untrusted", "信頼済み以外は確認", "Ask unless trusted"),
  localizedOption("on-request", "必要時に確認", "Ask on request"),
] as const;
export const claudeEfforts = ["low", "medium", "high", "xhigh", "max"] as const;
export const codexEfforts = ["minimal", "low", "medium", "high", "xhigh"] as const;

const efforts: Record<string, readonly [string, string]> = {
  minimal: ["最小", "Minimal"],
  low: ["低", "Low"],
  medium: ["中", "Medium"],
  high: ["高", "High"],
  xhigh: ["最高", "Extra high"],
  max: ["最大", "Max"],
};
export const effortTitle = (effort: string) => {
  if (!Object.hasOwn(efforts, effort)) return effort;
  const pair = efforts[effort]!;
  return t(pair[0], pair[1]);
};

type Setting = readonly [value: string, label: string];
function hasOption(options: readonly Setting[], value: unknown): boolean {
  return options.some(([option]) => option === value);
}

function normalizeCodex(value: unknown): CodexTurnSettings {
  if (!value || typeof value !== "object") return {};
  const { sandbox, approvalPolicy, collaborationMode, effort } = value as CodexTurnSettings;
  return {
    ...(hasOption(codexSandboxes, sandbox) ? { sandbox } : {}),
    ...(hasOption(codexApprovals, approvalPolicy) ? { approvalPolicy } : {}),
    ...(hasOption(codexModes, collaborationMode) ? { collaborationMode } : {}),
    ...(codexEfforts.some(option => option === effort) ? { effort } : {}),
  };
}

export function codexOptionsForTurn(config: CodexTurnSettings, sandboxLocked: boolean): CodexTurnSettings {
  const { sandbox, approvalPolicy, ...turn } = normalizeCodex(config);
  return sandboxLocked ? turn : { ...turn, ...(sandbox ? { sandbox } : {}), ...(approvalPolicy ? { approvalPolicy } : {}) };
}

export function agyEffortsForModel(models: { modelId: string; supportedEfforts?: string[] }[],
  currentModelId: string | undefined, sessionEfforts: string[] | undefined): string[] {
  const current = models.find(model => model.modelId === currentModelId);
  if (current?.supportedEfforts?.length) return current.supportedEfforts;
  if (current && models.some(model => model.supportedEfforts?.length)) return [];
  return sessionEfforts ?? [];
}

type Options = { storage?: BrowserStorage; endpoint?: () => string };
type Session = { item: SessionListItem; name?: string; demo: boolean; storageKey: string };
const defaultDemoCodex = { sandbox: "workspace-write", collaborationMode: "default", effort: "high" } as const;
const settingKey = "tailii.web.codexSettings.v1:";

export function createSessionSettingsStore(
  socket: () => WsClient | undefined,
  version: () => number,
  ready: () => boolean,
  send: (text: string) => Promise<boolean>,
  options: Options,
) {
  let session: Session | undefined;
  let epoch = 0;
  let openCount = 0;
  const memory = new Map<string, CodexTurnSettings>();
  const [item, setItem] = createSignal<SessionListItem>();
  const [codex, setCodex] = createSignal<CodexTurnSettings>({});
  const [confirmed, setConfirmed] = createSignal<CodexPermissionSnapshot>();
  const [remoteMode, setRemoteMode] = createSignal<string>();
  const [remoteEffort, setRemoteEffort] = createSignal<string>();
  const [requestedEffort, setRequestedEffort] = createSignal<string>();
  const [agyModes, setAgyModes] = createSignal<Setting[]>([]);
  const [agyEfforts, setAgyEfforts] = createSignal<string[]>([]);
  const [pending, setPending] = createSignal(false);
  const [error, setError] = createSignal<string>();
  const supported = () => item() !== undefined && !item()?.api;
  const sandboxLocked = () => {
    const actual = confirmed();
    return Boolean(item()?.taskId) || (actual?.state === "confirmed" && (
      actual.profileKind === "custom" || actual.profileKind === "tailiiStorageProtection" || actual.sandboxType === "externalSandbox"
    ));
  };

  function disconnected() {
    epoch++;
    setPending(false);
    setConfirmed(undefined);
    setRemoteMode(undefined);
    setRemoteEffort(undefined);
    setRequestedEffort(undefined);
    setAgyModes([]);
    setAgyEfforts([]);
    setError(undefined);
  }

  function leave() {
    disconnected();
    session = undefined;
    openCount = 0;
    setItem(undefined);
    setCodex({});
  }

  function select(next: SessionListItem, demo: boolean) {
    leave();
    session = { item: next, demo, name: next.sessionName,
      storageKey: settingKey + JSON.stringify([options.endpoint?.() ?? (demo ? "demo" : "host"), next.key]) };
    setItem(next);
    setCodex(normalizeCodex(memory.get(session.storageKey)
      ?? readStored(options.storage, session.storageKey, demo ? defaultDemoCodex : {})));
    if (demo && next.agent === "claude") {
      setRemoteMode("default");
      setRemoteEffort("high");
    }
    if (demo && next.agent === "agy") {
      setAgyModes([localizedOption("fast", "通常", "Default"), localizedOption("plan", "プラン", "Plan")]);
      setAgyEfforts(["low", "high"]);
      setRemoteMode("fast");
      setRemoteEffort("high");
    }
  }

  type Connection = { owner: Session; client: WsClient; name: string; valid: () => boolean };
  function connection(): Connection | undefined {
    const owner = session;
    const client = socket();
    const name = owner?.name;
    if (!owner || !client || !name || !ready()) return;
    const revision = epoch;
    return { owner, client, name, valid: () => session === owner && revision === epoch && socket() === client && ready() };
  }

  async function refresh() {
    const current = connection();
    if (!current || current.owner.item.api || pending() || current.owner.item.agent === "codex") return;
    const { owner, client, name, valid } = current;
    const id = client.makeId();
    const v = version();
    setPending(true);
    setError(undefined);
    try {
      if (owner.item.agent === "claude") {
        const reply = await client.request({ type: "mode_get", id, v, session: name }, undefined,
          { accept: value => value.type === "mode_set_response" });
        if (valid() && reply.type === "mode_set_response") setRemoteMode(reply.mode);
      } else {
        const reply = await client.request({ type: "agy_model_list_request", id, v, session: name }, undefined,
          { accept: value => value.type === "agy_model_list_response" && value.session === name });
        if (valid() && reply.type === "agy_model_list_response") {
          setAgyModes(reply.modes?.map(({ modeId, name: title }) => [modeId, title]) ?? []);
          setAgyEfforts(agyEffortsForModel(reply.models, reply.currentModelId, reply.efforts));
          setRemoteEffort(reply.currentEffort);
          setRemoteMode(reply.currentModeId);
        }
      }
    } catch {
      if (valid()) setError(t("現在の会話設定を取得できませんでした。", "Could not fetch current session settings."));
    } finally {
      if (valid()) setPending(false);
    }
  }

  function attached(name: string) {
    if (!session) return;
    session.name = name;
    if (openCount) void refresh();
  }

  function open() {
    openCount++;
    void refresh();
    return () => { openCount = Math.max(0, openCount - 1); };
  }

  function receive(event: ControlMessage) {
    if (!session || session.item.api) return;
    if (event.type === "codex_confirmed_permissions" && session.item.agent === "codex" && event.session === session.name) {
      setConfirmed(event);
    } else if (event.type === "chat_output" && event.streamId === "pc:effort" && event.role === "system"
      && event.eof && session.item.agent === "claude" && claudeEfforts.some(option => option === event.text)) {
      setRemoteEffort(event.text);
      setRequestedEffort(undefined);
    }
  }

  function configureCodex(field: keyof CodexTurnSettings, value: string) {
    if (session?.item.agent !== "codex" || session.item.api || !ready()) return;
    if (sandboxLocked() && (field === "sandbox" || field === "approvalPolicy")) return;
    const next = normalizeCodex({ ...codex(), [field]: value });
    setCodex(next);
    memory.set(session.storageKey, next);
    writeStored(options.storage, session.storageKey, next);
  }

  async function configureRemote(field: "mode" | "effort", value: string) {
    const owner = session;
    if (!owner || owner.item.api || owner.item.agent === "codex" || pending() || !ready()) return;
    const claude = owner.item.agent === "claude";
    if (field === "mode" && !hasOption(claude ? claudeModes : agyModes(), value)) return;
    if (field === "effort" && !(claude ? claudeEfforts as readonly string[] : agyEfforts()).includes(value)) return;
    if (owner.demo) {
      if (field === "mode") setRemoteMode(value);
      else setRemoteEffort(value);
      return;
    }
    const current = connection();
    if (!current) return;
    const { client, name, valid } = current;
    const id = client.makeId();
    const v = version();
    setPending(true);
    setError(undefined);
    try {
      if (claude && field === "effort") {
        setRequestedEffort(value);
        if (!await send("/effort " + value)) throw new Error(t("考える深さを変更できませんでした。", "Could not change reasoning effort."));
      } else if (claude) {
        const reply = await client.request({ type: "mode_set", id, v, session: name, mode: value }, 25_000,
          { accept: event => event.type === "mode_set_response" });
        if (valid() && reply.type === "mode_set_response") {
          setRemoteMode(reply.mode);
          if (reply.mode !== value) throw new Error(t("指定したモードへの変更を確認できませんでした。", "Could not confirm switch to the selected mode."));
        }
      } else {
        const request = field === "mode" ? { type: "agy_mode_set_request" as const, modeId: value }
          : { type: "agy_effort_set_request" as const, effort: value };
        const reply = await client.request({ ...request, id, v, session: name }, 25_000,
          { accept: event => event.type === `agy_${field}_set_response` && "session" in event && event.session === name });
        if (!valid()) return;
        if (reply.type !== "agy_mode_set_response" && reply.type !== "agy_effort_set_response") return;
        if (!reply.ok) throw new Error(reply.error || t("会話設定を変更できませんでした。", "Could not update session settings."));
        if (field === "mode") setRemoteMode(value);
        else setRemoteEffort(value);
      }
    } catch (cause) {
      if (valid()) {
        if (claude && field === "effort") setRequestedEffort(undefined);
        setError(cause instanceof Error ? cause.message : t("会話設定を変更できませんでした。", "Could not update session settings."));
      }
    } finally {
      if (valid()) setPending(false);
    }
  }

  const codexTurn = () => session?.item.agent === "codex" && !session.item.api
    ? codexOptionsForTurn(memory.get(session.storageKey) ?? codex(), sandboxLocked()) : {};
  return { supported, ready, codex, confirmed, sandboxLocked, remoteMode, remoteEffort, requestedEffort,
    agyModes, agyEfforts, pending, error, select, leave, disconnected, attached, receive, open, refresh,
    configureCodex, configureRemote, codexTurn };
}
