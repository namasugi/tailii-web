#!/usr/bin/env node
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_WEB_PORT, startWebServer, WEB_HOST } from "./wsServer.js";
import { WEB_RESTART_EXIT_CODE, WEB_SETTINGS_ENV, WEB_UPDATE_STATUS_ENV } from "./updateBridge.js";

const HELP = `使い方: tailii-web [オプション]

  --port <番号>          ポート番号 (0〜65535、既定: ${DEFAULT_WEB_PORT})
  --static-dir <場所>    静的ファイルの配信ディレクトリ
  --allow-origin <URL>   許可する WebSocket Origin (複数指定可)
  --host-cli <場所>      tailii-host CLI の JavaScript ファイル
  --verbose, -v          ホストエンジンの通常ログも含めて詳細表示
  --help, -h             このヘルプを表示
`;

export function parseOptions(args: string[]) {
  let port = DEFAULT_WEB_PORT;
  let staticDir = fileURLToPath(new URL("../dist", import.meta.url));
  let hostCliPath: string | undefined;
  let verbose: boolean | undefined;
  const allowedOrigins: string[] = [];

  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (flag === "--help" || flag === "-h") return;
    if (flag === "--verbose" || flag === "-v") {
      verbose = true;
      continue;
    }
    if (flag !== "--port" && flag !== "--static-dir" && flag !== "--allow-origin" && flag !== "--host-cli") {
      throw new Error("不明なオプションです: " + flag);
    }
    const value = args[++index];
    if (!value || value.startsWith("-") && (flag === "--port" || flag === "--allow-origin" || value.startsWith("--") || value === "-h" || value === "-v")) {
      throw new Error(flag + " の値を指定してください。");
    }

    switch (flag) {
      case "--port":
        port = Number(value);
        if (!/^\d+$/.test(value) || port > 65535) throw new Error("--port は 0〜65535 の整数を指定してください。");
        break;
      case "--static-dir":
        staticDir = resolve(value);
        break;
      case "--allow-origin":
        allowedOrigins.push(value);
        break;
      case "--host-cli":
        hostCliPath = resolve(value);
        break;
    }
  }

  return { port, staticDir, hostCliPath, allowedOrigins, ...(verbose !== undefined ? { verbose } : {}) };
}

async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2));
  if (!options) {
    process.stdout.write(HELP);
    return;
  }

  // 見張り役（tailii-host の `tailii web`）から起動されたときだけ、自動更新のやり取りをする。
  const updateStatusPath = process.env[WEB_UPDATE_STATUS_ENV];
  const updateSettingsPath = process.env[WEB_SETTINGS_ENV];
  let restartRequested = false;
  const server = await startWebServer({
    ...options,
    ...(updateStatusPath && updateSettingsPath ? {
      updateStatusPath,
      updateSettingsPath,
      onRestartRequested: () => {
        restartRequested = true;
        shutdown();
      },
    } : {}),
  });
  const address = WEB_HOST + ":" + server.port;
  console.error("HTTP: http://" + address);
  console.error("WebSocket: ws://" + address + "/ws");
  console.error("配信ディレクトリ: " + options.staticDir);
  console.error("Tailscale で公開: tailscale serve --bg http://" + address);

  function shutdown(): void {
    void server.close().then(
      // 入れ替えを頼むときは、見張り役が見分けられる終了コードで終わる。
      () => { process.exitCode = restartRequested ? WEB_RESTART_EXIT_CODE : 0; },
      (error: unknown) => {
        console.error("Web サーバーを終了できませんでした: " + (error instanceof Error ? error.message : String(error)));
        process.exitCode = 1;
      },
    ).finally(() => {
      process.off("SIGINT", shutdown);
      process.off("SIGTERM", shutdown);
    });
  }
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

void main().catch((error: unknown) => {
  console.error("Web サーバーを起動できませんでした: " + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
});
