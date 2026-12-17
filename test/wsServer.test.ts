import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { get, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { pipeline } from "node:stream/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { createImageThumbnailRelay } from "../server/imageThumbnailRelay.js";
import {
  createHostEngineBridge,
  createNdjsonOutput,
  formatHostStderrLine,
  isAllowedWebSocketOrigin,
  isRoutineHostStderrLine,
  resolveHostEngineCommand,
  resolveStaticFilePath,
  startWebServer,
  webSocketTextToNdjson,
  WEB_HOST,
} from "../server/wsServer.js";

const ORIGINS = ["http://localhost:5173", "https://demo-box.tail0000.ts.net"];

async function createStaticFixture(temporary: string): Promise<string> {
  const staticDir = join(temporary, "public");
  await mkdir(join(staticDir, "assets"), { recursive: true });
  await mkdir(join(staticDir, "ws"));
  await writeFile(join(staticDir, "index.html"), "<main>Tailii</main>");
  await writeFile(join(staticDir, "assets", "main.js"), "export {};");
  await writeFile(join(staticDir, "health"), "予約済み");
  await writeFile(join(staticDir, "ws", "hidden.js"), "予約済み");
  await writeFile(join(temporary, "outside.js"), "外部");
  await symlink(join(temporary, "outside.js"), join(staticDir, "outside.js"));
  await symlink(temporary, join(staticDir, "outside-dir"));
  await symlink(join(temporary, "missing"), join(staticDir, "broken"));
  await symlink(join(staticDir, "assets"), join(staticDir, "inside-dir"));
  return realpath(staticDir);
}

describe("Web サーバーの境界", () => {
  it.each([
    "http://localhost", "http://127.0.0.1:3000", "http://[::1]",
    "https://localhost:3000", "https://127.0.0.1", "https://[::1]",
    "https://a.ts.net", "https://a-1.b2.ts.net:8443",
    "https://" + "a".repeat(63) + ".ts.net",
  ])("標準 Origin を許可する %s", (origin) => {
    expect(isAllowedWebSocketOrigin(origin)).toBe(true);
  });

  it.each([
    "", "null", "invalid", "file:///tmp/test", "ws://localhost", "ftp://localhost",
    "http://a.ts.net", "https://ts.net", "https://a.ts.net.evil.example",
    "https://-a.ts.net", "https://a-.ts.net", "https://a_b.ts.net",
    "https://" + "a".repeat(64) + ".ts.net",
    "https://A.ts.net", "https://a.ts.net.", "https://a..ts.net",
    "https://example.net", "http://127.0.0.2", "http://127.1", "http://localhost.evil.example",
    "http://LOCALHOST", "http://localhost:80", "http://localhost/", " http://localhost",
    "http://user@localhost", "http://localhost/path", "http://localhost?q=1", "http://localhost#hash",
    "http://localhost, http://127.0.0.1", "blob:https://localhost/1234",
  ])("不正または対象外の Origin を拒否する %s", (origin) => {
    expect(isAllowedWebSocketOrigin(origin)).toBe(false);
  });

  it("追加の Origin は正規形の完全一致のみを許可し、listenPort 指定時は別ポートのループバックを拒否する", () => {
    const options = { allowedOrigins: ["https://example.net:8443", "http://localhost/", "null"] };
    expect(isAllowedWebSocketOrigin("https://example.net:8443", options)).toBe(true);
    expect(isAllowedWebSocketOrigin("https://example.net", options)).toBe(false);
    expect(isAllowedWebSocketOrigin("http://localhost/", options)).toBe(false);
    expect(isAllowedWebSocketOrigin("null", options)).toBe(false);
    expect(isAllowedWebSocketOrigin(undefined, options)).toBe(false);
    expect(isAllowedWebSocketOrigin(undefined, { allowMissingOrigin: true })).toBe(true);
    expect(isAllowedWebSocketOrigin("", { allowMissingOrigin: true })).toBe(true);

    // M-4: listenPort 指定時は自ポートと明示許可 Origin・Tailscale HTTPS のみ許可
    const portOpts = { listenPort: 47832, allowedOrigins: ["http://localhost:5173"] };
    expect(isAllowedWebSocketOrigin("http://127.0.0.1:47832", portOpts)).toBe(true);
    expect(isAllowedWebSocketOrigin("http://localhost:47832", portOpts)).toBe(true);
    expect(isAllowedWebSocketOrigin("http://[::1]:47832", portOpts)).toBe(true);
    expect(isAllowedWebSocketOrigin("http://localhost:5173", portOpts)).toBe(true);
    expect(isAllowedWebSocketOrigin("https://demo-box.tail0000.ts.net", portOpts)).toBe(true);
    expect(isAllowedWebSocketOrigin("http://127.0.0.1:5173", portOpts)).toBe(false);
    expect(isAllowedWebSocketOrigin("http://127.0.0.1:3000", portOpts)).toBe(false);
    expect(isAllowedWebSocketOrigin("http://localhost:3000", portOpts)).toBe(false);
  });

  it("WebSocket のテキストを NDJSON に整形する", () => {
    expect(webSocketTextToNdjson('\r\n{"x":1}\r\n\n{"x":2}')).toBe('{"x":1}\n{"x":2}\n');
    expect(webSocketTextToNdjson("\r\n\n")).toBe("");
  });

  it("分断された UTF-8 と CRLF を復元し、空行を除いて順次送信する", async () => {
    const lines: string[] = [];
    const output = createNdjsonOutput(async (line) => {
      await Promise.resolve();
      lines.push(line);
    });
    const data = Buffer.from('{"x":"狸"}\r\n\r\n{"y":"尾"}\r\n最後', "utf8");
    await pipeline((function* () {
      for (const byte of data) yield Buffer.of(byte);
    })(), output);
    expect(lines).toEqual(['{"x":"狸"}', '{"y":"尾"}', "最後"]);
  });

  it("静的ファイル・SPA・予約パス・危険なパスを判定する", async () => {
    const temporary = await mkdtemp(join(tmpdir(), "tailii-web-static-"));
    try {
      const staticDir = await createStaticFixture(temporary);
      for (const pathname of ["/assets/main.js", "/assets/%6dain.js?v=../", "/inside-dir/main.js"]) {
        await expect(resolveStaticFilePath(staticDir, pathname), pathname).resolves.toEqual({
          kind: "file", path: join(staticDir, "assets", "main.js"),
        });
      }
      for (const pathname of ["/", "/sessions/a", "/sessions/a?v=2", "/sessions/a/"]) {
        await expect(resolveStaticFilePath(staticDir, pathname)).resolves.toEqual({
          kind: "spa_fallback", path: join(staticDir, "index.html"),
        });
      }
      for (const pathname of ["/missing.js", "/missing.js/.", "/health", "/%68ealth", "/ws", "/WS", "/Health", "/ws/hidden.js", "/WS/hidden.js", "/./ws/hidden.js", "//ws/hidden.js"]) {
        await expect(resolveStaticFilePath(staticDir, pathname)).resolves.toEqual({ kind: "not_found" });
      }
      for (const pathname of [
        "/%", "/%ff", "/%00", "/a%5cb", "/a\\b", "/../outside.js", "/nested/%2e%2e/outside.js",
        "/outside.js", "/outside-dir/missing.js", "/broken", "/broken/asset.js",
      ]) {
        await expect(resolveStaticFilePath(staticDir, pathname)).resolves.toEqual({ kind: "forbidden" });
      }
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  });

  it("ホストの起動コマンドを明示設定、環境変数、PATH の順で解決する", () => {
    try {
      vi.stubEnv("TAILII_HOST_CLI", undefined);
      vi.stubEnv("TAILII_HOST_NODE", undefined);
      expect(resolveHostEngineCommand()).toEqual({ command: "tailii-host", args: ["engine"] });
      expect(resolveHostEngineCommand({ hostCliPath: "explicit.mjs" })).toEqual({
        command: process.execPath,
        args: ["explicit.mjs", "engine"],
      });
      vi.stubEnv("TAILII_HOST_CLI", "env-host.mjs");
      vi.stubEnv("TAILII_HOST_NODE", "env-node");
      expect(resolveHostEngineCommand()).toEqual({ command: "env-node", args: ["env-host.mjs", "engine"] });
      expect(resolveHostEngineCommand({ hostCliPath: "explicit.mjs", hostNodePath: "explicit-node" })).toEqual({
        command: "explicit-node", args: ["explicit.mjs", "engine"],
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("ホスト CLI の起動に失敗した場合に案内付きのエラーを返す", async () => {
    const temporary = await mkdtemp(join(tmpdir(), "tailii-web-missing-"));
    const input = new PassThrough();
    const output = new PassThrough();
    try {
      const bridge = createHostEngineBridge({ hostCliPath: "host.mjs", hostNodePath: join(temporary, "node") });
      await expect(bridge({ input, output })).rejects.toThrow(/--host-cli/);
    } finally {
      input.destroy();
      output.destroy();
      await rm(temporary, { recursive: true, force: true });
    }
  });
  it.each([
    { body: 'setInterval(() => {}, 1000);', abort: true, expectedError: undefined },
    { body: 'process.kill(process.pid, "SIGTERM");', abort: false, expectedError: "SIGTERM" },
    { body: 'process.stdin.on("end", () => process.exit(23)).resume();', abort: true, expectedError: "23" },
  ])("子プロセス終了の理由を判定する $body", async ({ body, abort, expectedError }) => {
    const temporary = await mkdtemp(join(tmpdir(), "tailii-web-engine-"));
    const input = new PassThrough();
    const controller = new AbortController();
    const log = vi.fn<(message: string) => void>();
    let outcome: Promise<{ error?: unknown }> | undefined;
    try {
      const script = join(temporary, "engine.mjs");
      await writeFile(script, `process.stderr.write("準備完了\\n");
${body}
`);
      const bridge = createHostEngineBridge({ hostCliPath: script, hostNodePath: process.execPath, log });
      outcome = bridge({ input, output: createNdjsonOutput(() => {}), signal: controller.signal })
        .then(() => ({}), (error: unknown) => ({ error }));
      if (abort) {
        await expect.poll(() => log.mock.calls.flat().some((line) => line.includes("準備完了"))).toBe(true);
        controller.abort();
      }
      const { error } = await outcome;
      if (expectedError) expect(error).toMatchObject({ message: expect.stringContaining(expectedError) });
      else expect(error).toBeUndefined();
    } finally {
      controller.abort();
      input.destroy();
      await outcome;
      await rm(temporary, { recursive: true, force: true });
    }
  }, 10_000);

  it("通常運用の engine / serve 標準エラーログを既定で抑制し、エラー行や詳細モードでは整形して出す", async () => {
    expect(isRoutineHostStderrLine("[tailii-host engine] 起動（横断制御チャネル）")).toBe(true);
    expect(isRoutineHostStderrLine("[tailii-host engine] channel_hello negotiated v=5 client=1.0 (10)")).toBe(true);
    expect(isRoutineHostStderrLine("[tailii-host engine] Codex Remote Control: CLI 1.0、稼働版 1.0、管理 公式管理")).toBe(true);
    expect(isRoutineHostStderrLine("[tailii-host serve] socket: /tmp/demo.sock")).toBe(true);
    expect(isRoutineHostStderrLine("[tailii-host serve] listening on /tmp/demo.sock")).toBe(true);
    expect(isRoutineHostStderrLine("[tailii-host serve] hook クライアント接続")).toBe(true);
    expect(isRoutineHostStderrLine("[tailii-host serve] stdin→broadcast: EOF")).toBe(true);
    expect(isRoutineHostStderrLine("[tailii-host engine] 異常終了: Error: boom")).toBe(false);
    expect(isRoutineHostStderrLine("[tailii-host engine] pane_preview 書込失敗: EPIPE", false)).toBe(false);
    expect(isRoutineHostStderrLine("[tailii-host engine] pane_preview 書込失敗: EPIPE", true)).toBe(true);

    expect(formatHostStderrLine("[tailii-host engine] 異常終了: boom", "engine")).toBe("[tailii-host engine] 異常終了: boom");
    expect(formatHostStderrLine("Unhandled error", "engine")).toBe("[tailii-host engine] Unhandled error");
    expect(formatHostStderrLine("Unhandled error", "serve")).toBe("[tailii-host serve] Unhandled error");

    const temporary = await mkdtemp(join(tmpdir(), "tailii-web-stderr-"));
    try {
      const normalScript = join(temporary, "normal.mjs");
      await writeFile(normalScript, [
        'process.stderr.write("[tailii-host engine] 起動（横断制御チャネル）\\n");',
        'process.stderr.write("[tailii-host engine] channel_hello negotiated v=5\\n");',
        'process.stderr.write("[tailii-host serve] listening on /tmp/x.sock\\n");',
        'process.stderr.write("[tailii-host engine] 実際のエラー: 接続失敗\\n");',
        'process.exit(0);',
      ].join("\n"));

      // 既定モード: 通常ログは出さず、エラー行のみ接頭辞の重複なしで出力する
      const quietLog = vi.fn<(message: string) => void>();
      const quietInput = new PassThrough();
      await createHostEngineBridge({ hostCliPath: normalScript, hostNodePath: process.execPath, log: quietLog, verbose: false })({
        input: quietInput,
        output: createNdjsonOutput(() => {}),
      });
      quietInput.destroy();
      expect(quietLog.mock.calls.flat()).toEqual(["[tailii-host engine] 実際のエラー: 接続失敗"]);

      // 詳細モード: 通常ログもそのまま出力する
      const verboseLog = vi.fn<(message: string) => void>();
      const verboseInput = new PassThrough();
      await createHostEngineBridge({ hostCliPath: normalScript, hostNodePath: process.execPath, log: verboseLog, verbose: true })({
        input: verboseInput,
        output: createNdjsonOutput(() => {}),
      });
      verboseInput.destroy();
      expect(verboseLog.mock.calls.flat()).toEqual([
        "[tailii-host engine] 起動（横断制御チャネル）",
        "[tailii-host engine] channel_hello negotiated v=5",
        "[tailii-host serve] listening on /tmp/x.sock",
        "[tailii-host engine] 実際のエラー: 接続失敗",
      ]);

      // 異常終了時: 直前まで抑制していた通常ログも診断用にまとめて吐き出す（エラー行が先にあった場合は見出し付き）
      const crashScript = join(temporary, "crash.mjs");
      await writeFile(crashScript, [
        'process.stderr.write("[tailii-host engine] 起動（横断制御チャネル）\\n");',
        'process.exit(2);',
      ].join("\n"));
      const crashLog = vi.fn<(message: string) => void>();
      const crashInput = new PassThrough();
      await expect(createHostEngineBridge({ hostCliPath: crashScript, hostNodePath: process.execPath, log: crashLog, verbose: false })({
        input: crashInput,
        output: createNdjsonOutput(() => {}),
      })).rejects.toThrow("異常終了");
      crashInput.destroy();
      expect(crashLog.mock.calls.flat()).toEqual(["[tailii-host engine] 起動（横断制御チャネル）"]);

      // 既定の TAILII_DEBUG=1 フォールバックと verbose: false 上書き
      const prevDebug = process.env.TAILII_DEBUG;
      process.env.TAILII_DEBUG = "1";
      try {
        const envLog = vi.fn<(message: string) => void>();
        const envInput = new PassThrough();
        await createHostEngineBridge({ hostCliPath: normalScript, hostNodePath: process.execPath, log: envLog })({
          input: envInput,
          output: createNdjsonOutput(() => {}),
        });
        envInput.destroy();
        expect(envLog.mock.calls.flat()).toHaveLength(4);

        const overrideLog = vi.fn<(message: string) => void>();
        const overrideInput = new PassThrough();
        await createHostEngineBridge({ hostCliPath: normalScript, hostNodePath: process.execPath, log: overrideLog, verbose: false })({
          input: overrideInput,
          output: createNdjsonOutput(() => {}),
        });
        overrideInput.destroy();
        expect(overrideLog.mock.calls.flat()).toEqual(["[tailii-host engine] 実際のエラー: 接続失敗"]);
      } finally {
        if (prevDebug === undefined) delete process.env.TAILII_DEBUG;
        else process.env.TAILII_DEBUG = prevDebug;
      }

      // 20 行超の抑制ログは直近 20 行のみリングバッファに保持され、異常終了時に見出し付きで出力される
      const floodScript = join(temporary, "flood.mjs");
      await writeFile(floodScript, [
        'process.stderr.write("[tailii-host engine] 致命エラー発生\\n");',
        'for (let i = 1; i <= 25; i++) process.stderr.write(`[tailii-host engine] channel_hello negotiated v=${i}\\n`);',
        'process.exit(3);',
      ].join("\n"));
      const floodLog = vi.fn<(message: string) => void>();
      const floodInput = new PassThrough();
      await expect(createHostEngineBridge({ hostCliPath: floodScript, hostNodePath: process.execPath, log: floodLog, verbose: false })({
        input: floodInput,
        output: createNdjsonOutput(() => {}),
      })).rejects.toThrow("異常終了");
      floodInput.destroy();
      const floodLines = floodLog.mock.calls.flat();
      expect(floodLines[0]).toBe("[tailii-host engine] 致命エラー発生");
      expect(floodLines[1]).toBe("[tailii-host engine] 異常終了前の省略ログ:");
      expect(floodLines).toHaveLength(22);
      expect(floodLines[2]).toBe("[tailii-host engine] channel_hello negotiated v=6");
      expect(floodLines[21]).toBe("[tailii-host engine] channel_hello negotiated v=25");
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  });
});

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
};

function getResponse(port: number, path: string, headers?: IncomingHttpHeaders) {
  return new Promise<{ status: number | undefined; headers: IncomingHttpHeaders; body: string }>((done, reject) => {
    get({ host: WEB_HOST, port, path, headers, signal: AbortSignal.timeout(3000) }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => { body += chunk; });
      response.once("error", reject);
      response.once("end", () => done({ status: response.statusCode, headers: response.headers, body }));
    }).once("error", reject);
  });
}

function getRejectedUpgrade(port: number, path: string, origin?: string) {
  return getResponse(port, path, {
    Connection: "Upgrade",
    Upgrade: "websocket",
    "Sec-WebSocket-Key": Buffer.alloc(16).toString("base64"),
    "Sec-WebSocket-Version": "13",
    ...(origin ? { Origin: origin } : {}),
  });
}

describe("Web サーバーの実ソケット統合", () => {
  let temporary: string;
  let staticDir: string;
  let server: Awaited<ReturnType<typeof startWebServer>> | undefined;
  const sockets = new Set<WebSocket>();

  beforeEach(async () => {
    temporary = await mkdtemp(join(tmpdir(), "tailii-web-integration-"));
    staticDir = await createStaticFixture(temporary);
  });

  afterEach(async () => {
    for (const ws of sockets) ws.terminate();
    sockets.clear();
    try {
      await server?.close();
    } finally {
      server = undefined;
      await rm(temporary, { recursive: true, force: true });
    }
  }, 10_000);

  async function start(options: Parameters<typeof startWebServer>[0] = {}) {
    server = await startWebServer({
      port: 0,
      staticDir,
      version: "test-version",
      heartbeatIntervalMs: 0,
      createEngine: ({ input, output }) => pipeline(input, output),
      ...options,
    });
    return server;
  }

  /**
   * エンジンからの最初の行を待つ。接続直後に Web サーバー自身が送る版の知らせ（`web_update_status`）は読み飛ばす。
   * 取りこぼさないよう、open の完了を待つ前に呼ぶ。
   */
  function firstEngineMessage(ws: WebSocket): Promise<string> {
    return new Promise((done) => {
      const listener = (data: Buffer) => {
        const text = data.toString();
        if (text.includes('"web_update_status"')) return;
        ws.off("message", listener);
        done(text);
      };
      ws.on("message", listener);
    });
  }

  function waitForClose(ws: WebSocket): Promise<number> {
    return new Promise((done) => ws.once("close", done));
  }

  function connect(port: number, origin?: string, path = "/ws"): WebSocket {
    const ws = new WebSocket("ws://" + WEB_HOST + ":" + port + path, { origin, handshakeTimeout: 3000 });
    ws.on("error", () => {});
    sockets.add(ws);
    ws.once("close", () => sockets.delete(ws));
    return ws;
  }

  it("health と静的ファイル、SPA を配信し、生の危険なリクエストを拒否する", async () => {
    const { port } = await start();
    expect(port).toBeGreaterThan(0);
    const health = await getResponse(port, "/health?probe=1");
    expect(health.status).toBe(200);
    expect(JSON.parse(health.body)).toEqual({ ok: true, wsPath: "/ws", version: "test-version" });
    expect(health.headers).toMatchObject({
      "cache-control": "no-store",
      ...SECURITY_HEADERS,
    });
    await expect(getResponse(port, "/assets/main.js?v=1")).resolves.toMatchObject({
      status: 200, body: "export {};", headers: { "content-type": "text/javascript; charset=utf-8" },
    });
    await expect(getResponse(port, "/sessions/current")).resolves.toMatchObject({ status: 200, body: "<main>Tailii</main>" });
    await expect(getResponse(port, "/assets/../index.html")).resolves.toMatchObject({ status: 403 });
    await expect(getResponse(port, "/outside-dir/missing.js")).resolves.toMatchObject({ status: 403 });
    await expect(getResponse(port, "/ws/hidden.js")).resolves.toMatchObject({ status: 404 });
  });

  it("Origin の欠落・不正 Origin・別ポートのループバック Origin を拒否し、それ以外の upgrade パスは見つからない", async () => {
    const { port } = await start();
    const otherPort = port === 5173 ? 5174 : 5173;
    for (const origin of [undefined, "https://example.net", `http://127.0.0.1:${otherPort}`, `http://localhost:${otherPort}`]) {
      await expect(getRejectedUpgrade(port, "/ws", origin)).resolves.toMatchObject({ status: 403, headers: SECURITY_HEADERS });
    }
    await expect(getRejectedUpgrade(port, "/ws/extra", `http://127.0.0.1:${port}`)).resolves.toMatchObject({ status: 404, headers: SECURITY_HEADERS });
  });

  it.each(["self", ORIGINS[1]])("双方向に NDJSON を中継する %s", async (target) => {
    const { port } = await start();
    const origin = target === "self" ? `http://127.0.0.1:${port}` : target;
    const ws = connect(port, origin, "/ws?client=test");
    let handshake: { status: number | undefined; headers: IncomingHttpHeaders } | undefined;
    ws.on("upgrade", (response) => { handshake = { status: response.statusCode, headers: response.headers }; });
    const messages: string[] = [];
    const received = new Promise<void>((done) => {
      ws.on("message", (message) => {
        if (message.toString().includes('"web_update_status"')) return;
        messages.push(message.toString());
        if (messages.length === 2) done();
      });
    });
    await once(ws, "open");
    expect(handshake).toMatchObject({ status: 101, headers: SECURITY_HEADERS });
    ws.send('{"x":"狸"}\r\n\n{"y":2}');
    await received;
    expect(messages).toEqual(['{"x":"狸"}', '{"y":2}']);
  });

  it("つないだ画面へ自分の版を知らせ、見張り役つきなら画面からの「更新」で入れ替えを頼む", async () => {
    const statusPath = join(temporary, "web-update.json");
    const settingsPath = join(temporary, "web-settings.json");
    await writeFile(statusPath, JSON.stringify({ v: 1, state: "available", latestVersion: "9.9.9" }));
    const restartRequested = vi.fn();
    const engineLines: string[] = [];
    const { port } = await start({
      updateStatusPath: statusPath,
      updateSettingsPath: settingsPath,
      onRestartRequested: restartRequested,
      createEngine: async ({ input }) => {
        for await (const chunk of input) engineLines.push(String(chunk));
      },
    });
    const ws = connect(port, `http://127.0.0.1:${port}`);
    const messages: Array<Record<string, unknown>> = [];
    ws.on("message", (data) => messages.push(JSON.parse(data.toString()) as Record<string, unknown>));
    await once(ws, "open");

    await expect.poll(() => messages[0]).toMatchObject({
      type: "web_update_status", version: "test-version", supervised: true, autoUpdate: true, state: "available", latestVersion: "9.9.9",
    });

    ws.send(JSON.stringify({ type: "web_update_request", v: 1, action: "set_auto", autoUpdate: false }));
    await expect.poll(() => messages.at(-1)).toMatchObject({ autoUpdate: false });
    expect(JSON.parse(await readFile(settingsPath, "utf8"))).toEqual({ v: 1, autoUpdate: false });

    ws.send(JSON.stringify({ type: "web_update_request", v: 1, action: "apply" }));
    await expect.poll(() => restartRequested.mock.calls.length).toBe(1);
    expect(messages.at(-1)).toMatchObject({ state: "updating" });
    // 更新の依頼は Web サーバーあて。エンジンへは流さない。
    expect(engineLines.join("")).not.toContain("web_update_request");
  });

  it("見張り役なしの起動では、版だけを知らせる", async () => {
    const { port } = await start();
    const ws = connect(port, `http://127.0.0.1:${port}`);
    const [data] = await once(ws, "message");
    expect(JSON.parse(data.toString())).toEqual({
      type: "web_update_status", v: 1, version: "test-version", supervised: false, autoUpdate: false, state: "current",
    });
  });

  it("バイナリを受け取ると 1003 で切断する", async () => {
    const { port } = await start();
    const ws = connect(port, `http://127.0.0.1:${port}`);
    await once(ws, "open");
    const closed = waitForClose(ws);
    ws.send(Buffer.of(1));
    const code = await closed;
    expect(code).toBe(1003);
  });

  it("上限に達すると 503 を返し、終了時に既存接続を閉じる", async () => {
    const running = await start({ maxConnections: 1 });
    const selfOrigin = `http://127.0.0.1:${running.port}`;
    const first = connect(running.port, selfOrigin);
    await once(first, "open");
    await expect(getRejectedUpgrade(running.port, "/ws", selfOrigin)).resolves.toMatchObject({ status: 503, headers: SECURITY_HEADERS });
    const closed = waitForClose(first);
    await running.close();
    const code = await closed;
    expect(code).toBe(1001);
  });

  it("実際に Node の engine を起動して入出力を往復し、切断後に終了を待つ", async () => {
    const script = join(temporary, "engine.mjs");
    const stopped = join(temporary, "stopped");
    await writeFile(script, `
import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
if (process.argv[2] !== "engine") process.exit(2);
const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  process.stdout.write(JSON.stringify({ line: JSON.parse(line), pid: process.pid }) + "\\n");
});
lines.on("close", () => writeFileSync(new URL("./stopped", import.meta.url), "EOF"));
`);
    const running = await start({ createEngine: createHostEngineBridge({ hostCliPath: script, hostNodePath: process.execPath }) });
    const ws = connect(running.port, `http://127.0.0.1:${running.port}`);
    await once(ws, "open");
    const message = once(ws, "message");
    ws.send('{"x":"狸"}');
    const [data] = await message;
    const result = JSON.parse(data.toString()) as { line: { x: string }; pid: number };
    expect(result.line).toEqual({ x: "狸" });
    const closed = waitForClose(ws);
    ws.close();
    await closed;
    await expect.poll(() => readFile(stopped, "utf8"), { timeout: 2000 }).toBe("EOF");
    await running.close();
    expect(() => process.kill(result.pid, 0)).toThrow(/ESRCH/);
  });

  it("WS 切断で EOF に応答しないエンジンを SIGTERM で回収し、エラーにしない", async () => {
    const script = join(temporary, "engine.mjs");
    await writeFile(script, `
setInterval(() => {}, 1000);
process.stdout.write(JSON.stringify({ pid: process.pid }) + "\\n");
`);
    const log = vi.fn<(message: string) => void>();
    const running = await start({
      createEngine: createHostEngineBridge({ hostCliPath: script, hostNodePath: process.execPath }),
      log,
    });
    const ws = connect(running.port, `http://127.0.0.1:${running.port}`);
    // エンジンが接続直後に送るため、open の完了を待つ前に購読する。
    const { pid } = JSON.parse(await firstEngineMessage(ws)) as { pid: number };
    const closed = waitForClose(ws);
    ws.close();
    await closed;
    await expect.poll(() => {
      try {
        process.kill(pid, 0);
        return false;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        return true;
      }
    }, { timeout: 5000 }).toBe(true);
    await running.close();
    expect(log).not.toHaveBeenCalled();
  }, 10_000);

  it("エンジンの最終行を送り、正常終了を 1000 で伝える", async () => {
    const { port } = await start({
      createEngine: async ({ input, output }) => {
        await once(input, "data");
        output.write('{"done":true}');
      },
    });
    const ws = connect(port, `http://127.0.0.1:${port}`);
    await once(ws, "open");
    const message = once(ws, "message");
    const closed = waitForClose(ws);
    ws.send("{}");
    const [data] = await message;
    expect(data.toString()).toBe('{"done":true}');
    const code = await closed;
    expect(code).toBe(1000);
  });

  it("エンジンの起動失敗を 1011 とログで伝える", async () => {
    const log = vi.fn<(message: string) => void>();
    const running = await start({
      createEngine: createHostEngineBridge({ hostCliPath: "host.mjs", hostNodePath: join(temporary, "missing-node") }),
      log,
    });
    const ws = connect(running.port, `http://127.0.0.1:${running.port}`);
    const closed = waitForClose(ws);
    await once(ws, "open");
    const code = await closed;
    expect(code).toBe(1011);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("--host-cli"));
  });

  it("エンジン出力の HEIC サムネイルを PNG に変換し、再接続時もキャッシュを共有する", async () => {
    const heicHeader = Buffer.alloc(20);
    heicHeader.writeUInt32BE(20, 0);
    heicHeader.write("ftypheic", 4, "ascii");
    heicHeader.write("tailii12", 12, "ascii");
    const heicBase64 = heicHeader.toString("base64");
    const pngBase64 = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]).toString("base64");
    const convertHeicToPng = vi.fn(async () => pngBase64);
    const imageThumbnails = createImageThumbnailRelay({ convertHeicToPng });

    const { port } = await start({
      imageThumbnails,
      createEngine: async ({ output }) => {
        output.write(JSON.stringify({
          type: "image_available", v: 2, id: "att-1-0", path: "/tmp/shot.heic", mime: "image/heic", thumbnail: heicBase64,
        }) + "\n");
      },
    });

    for (let attempt = 0; attempt < 2; attempt++) {
      const ws = connect(port, `http://127.0.0.1:${port}`);
      const msg = JSON.parse(await firstEngineMessage(ws)) as { type: string; thumbnail: string };
      expect(msg.type).toBe("image_available");
      expect(msg.thumbnail).toBe(pngBase64);
      const closed = waitForClose(ws);
      ws.close();
      await closed;
    }
    expect(convertHeicToPng).toHaveBeenCalledTimes(1);
  });

  it("PWA マニフェストと HTML を no-store で配信し、build-id.txt があれば /health に buildId を含める", async () => {
    await writeFile(join(staticDir, "manifest.webmanifest"), JSON.stringify({ name: "Tailii", display: "standalone" }));
    await writeFile(join(staticDir, "build-id.txt"), "0.2.1-deadbeef\n");
    const { port } = await start();

    const health = await getResponse(port, "/health");
    expect(health.status).toBe(200);
    expect(JSON.parse(health.body)).toEqual({
      ok: true,
      wsPath: "/ws",
      version: "test-version",
      buildId: "0.2.1-deadbeef",
    });

    const manifest = await getResponse(port, "/manifest.webmanifest");
    expect(manifest.status).toBe(200);
    expect(manifest.headers["content-type"]).toBe("application/manifest+json; charset=utf-8");
    expect(manifest.headers["cache-control"]).toBe("no-cache, no-store, must-revalidate");

    const html = await getResponse(port, "/sessions/current");
    expect(html.status).toBe(200);
    expect(html.headers["cache-control"]).toBe("no-cache, no-store, must-revalidate");

    const asset = await getResponse(port, "/assets/main.js");
    expect(asset.status).toBe(200);
    expect(asset.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
  });
});
