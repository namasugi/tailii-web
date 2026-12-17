// updateBridge.ts — Web クライアントの自動更新を、ホストの見張り役と画面の間でつなぐ
//
// 見張り役は `tailii web`（tailii-host）。このサーバーは次の 3 つだけをする。
//   - 見張り役が書く状態のファイルを読み、画面へ `web_update_status` で知らせる。
//   - 画面の「更新」と自動更新のスイッチを受ける（`web_update_request`）。
//   - 入れ替えてよいとき（画面から頼まれたとき・取得済みで誰もつないでいないとき）に、
//     `WEB_RESTART_EXIT_CODE` で終了して入れ替えを見張り役に任せる。
//
// 見張り役がいない起動（`npx tailii-web` を直接）では、状態は「いまの版」だけを知らせる。

import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** 見張り役に「入れ替えて起動し直して」と頼む終了コード（tailii-host と対。凍結）。 */
export const WEB_RESTART_EXIT_CODE = 75;
export const WEB_UPDATE_STATUS_ENV = "TAILII_WEB_UPDATE_STATUS";
export const WEB_SETTINGS_ENV = "TAILII_WEB_SETTINGS";

const STATUS_POLL_MS = 5_000;
/** 取得済みの版へ入れ替える前に、誰もつないでいない状態が続いていてほしい時間。 */
const IDLE_BEFORE_RESTART_MS = 60_000;

export type WebUpdateState = "current" | "available" | "ready" | "updating" | "failed" | "needsHost";
const STATES = new Set<string>(["current", "available", "ready", "updating", "failed", "needsHost"]);

export interface WebUpdateStatusMessage {
  type: "web_update_status";
  v: 1;
  /** 動いている Web サーバーの版。画面は自分の版と違えば読み込み直す。 */
  version: string;
  /** 静的アセットのビルド識別子（同一 version の再ビルドも検知する）。 */
  buildId?: string;
  /** 見張り役がいて、画面から更新を頼めるか。 */
  supervised: boolean;
  autoUpdate: boolean;
  state: WebUpdateState;
  latestVersion?: string;
  requiredHost?: string;
  hostVersion?: string;
  error?: string;
  updatedFrom?: string;
}

interface ConnectionRelayOptions {
  sendLine(line: string): void | Promise<void>;
  signal: AbortSignal;
}

export interface UpdateBridgeOptions {
  version: string;
  /** 配信中の静的アセットのビルド識別子を読む関数（任意）。 */
  buildId?: () => string | undefined;
  statusPath?: string;
  settingsPath?: string;
  /** つながっている画面の数。 */
  clientCount: () => number;
  /** サーバーを閉じて `WEB_RESTART_EXIT_CODE` で終了する。 */
  requestRestart: () => void;
  log?: (line: string) => void;
  pollMs?: number;
  idleMs?: number;
  now?: () => number;
}

export interface UpdateBridge {
  createConnectionRelay(options: ConnectionRelayOptions): { fromBrowser(line: string): boolean; hello(): void };
  /** 状態を読み直して、変わっていれば知らせる（テストと、定期的な確認が呼ぶ）。 */
  refresh(): void;
  close(): void;
}

function readJson(filePath: string): Record<string, unknown> | undefined {
  try {
    const raw: unknown = JSON.parse(readFileSync(filePath, "utf8"));
    return raw !== null && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

export function createUpdateBridge(options: UpdateBridgeOptions): UpdateBridge {
  const supervised = options.statusPath !== undefined && options.settingsPath !== undefined;
  const now = options.now ?? Date.now;
  const idleMs = options.idleMs ?? IDLE_BEFORE_RESTART_MS;
  const relays = new Set<ConnectionRelayOptions>();
  let restarting = false;
  let idleSince: number | undefined;
  let lastSent = "";

  function autoUpdate(): boolean {
    const settings = options.settingsPath ? readJson(options.settingsPath) : undefined;
    return typeof settings?.["autoUpdate"] === "boolean" ? settings["autoUpdate"] : true;
  }

  function current(): WebUpdateStatusMessage {
    const buildId = options.buildId?.();
    const base = {
      type: "web_update_status" as const,
      v: 1 as const,
      version: options.version,
      ...(buildId ? { buildId } : {}),
      supervised,
    };
    if (!supervised) return { ...base, autoUpdate: false, state: "current" };
    if (restarting) return { ...base, autoUpdate: autoUpdate(), state: "updating" };
    const status = readJson(options.statusPath!);
    const auto = autoUpdate();
    const stored = STATES.has(String(status?.["state"])) ? status!["state"] as WebUpdateState : "current";
    // 自動更新をオフにした直後は、見張り役が状態を書き直すまで「取得済み」のままになる。
    // オフの間は自動では入れ替えないので、画面には「あります」として知らせる。
    const state: WebUpdateState = stored === "ready" && !auto ? "available" : stored;
    const latestVersion = text(status?.["latestVersion"]);
    const requiredHost = text(status?.["requiredHost"]);
    const hostVersion = text(status?.["hostVersion"]);
    const error = text(status?.["error"]);
    const updatedFrom = text(status?.["updatedFrom"]);
    return {
      ...base,
      autoUpdate: auto,
      state,
      ...(latestVersion ? { latestVersion } : {}),
      ...(requiredHost ? { requiredHost } : {}),
      ...(hostVersion ? { hostVersion } : {}),
      ...(error ? { error } : {}),
      ...(updatedFrom ? { updatedFrom } : {}),
    };
  }

  function send(relay: ConnectionRelayOptions, line: string): void {
    if (relay.signal.aborted) return;
    void Promise.resolve(relay.sendLine(line)).catch(() => undefined);
  }

  function broadcast(force = false): WebUpdateStatusMessage {
    const message = current();
    const line = JSON.stringify(message);
    if (force || line !== lastSent) {
      lastSent = line;
      for (const relay of relays) send(relay, line);
    }
    return message;
  }

  function restart(): void {
    if (restarting) return;
    restarting = true;
    broadcast(true);
    options.requestRestart();
  }

  function refresh(): void {
    if (restarting) return;
    const message = broadcast();
    if (!supervised) return;
    // 取得済みの版へは、誰もつないでいない状態が続いたときだけ入れ替える。
    if (message.state !== "ready" || !message.autoUpdate || options.clientCount() > 0) {
      idleSince = undefined;
      return;
    }
    idleSince ??= now();
    if (now() - idleSince >= idleMs) restart();
  }

  const timer = supervised ? setInterval(refresh, options.pollMs ?? STATUS_POLL_MS) : undefined;
  timer?.unref();

  function writeSettings(value: boolean): void {
    const filePath = options.settingsPath!;
    mkdirSync(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ v: 1, autoUpdate: value }, null, 2)}\n`, { mode: 0o600 });
    try {
      renameSync(tmp, filePath);
    } catch (error) {
      rmSync(tmp, { force: true });
      throw error;
    }
  }

  return {
    refresh,
    close: () => clearInterval(timer),
    createConnectionRelay(relay) {
      relays.add(relay);
      relay.signal.addEventListener("abort", () => relays.delete(relay), { once: true });
      return {
        hello: () => send(relay, JSON.stringify(current())),
        fromBrowser(line) {
          if (!line.includes('"web_update_request"')) return false;
          let request: Record<string, unknown>;
          try {
            const raw: unknown = JSON.parse(line);
            if (raw === null || typeof raw !== "object" || (raw as { type?: unknown }).type !== "web_update_request") return false;
            request = raw as Record<string, unknown>;
          } catch {
            return false;
          }
          // ここから先はこのサーバーあての依頼。エンジンへは流さない。
          if (!supervised || restarting) {
            send(relay, JSON.stringify(current()));
            return true;
          }
          if (request["action"] === "set_auto" && typeof request["autoUpdate"] === "boolean") {
            try {
              writeSettings(request["autoUpdate"]);
            } catch (error) {
              options.log?.("自動更新の設定を保存できませんでした: " + (error instanceof Error ? error.message : String(error)));
            }
            broadcast(true);
            return true;
          }
          if (request["action"] === "apply") {
            const state = current().state;
            if (state === "ready" || state === "available" || state === "failed") restart();
            else send(relay, JSON.stringify(current()));
            return true;
          }
          send(relay, JSON.stringify(current()));
          return true;
        },
      };
    },
  };
}
