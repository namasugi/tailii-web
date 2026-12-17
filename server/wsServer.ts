import { spawn } from "node:child_process";
import { createReadStream, readFileSync } from "node:fs";
import { lstat, readlink, realpath, stat } from "node:fs/promises";
import { createServer, STATUS_CODES } from "node:http";
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from "node:path";
import { PassThrough, Writable, type Readable } from "node:stream";
import { finished, pipeline } from "node:stream/promises";
import { StringDecoder } from "node:string_decoder";
import { constants as zlibConstants, createBrotliCompress, createGzip } from "node:zlib";
import WebSocket, { WebSocketServer, type RawData } from "ws";
import { createApprovalRelay } from "./approvalRelay.js";
import { createChatUploadRelay, pruneChatUploads } from "./chatUploadRelay.js";
import { createDirectApiUploadRelay, pruneDirectApiUploads } from "./directApiUploadRelay.js";
import { createImageThumbnailRelay, type ImageThumbnailRelay } from "./imageThumbnailRelay.js";
import { createMediaStreamRegistry } from "./mediaStreamRelay.js";
import { relayReviewDrawing } from "./reviewDrawingRelay.js";
import { createTunnelProxyRegistry } from "./tunnelProxy.js";
import { createUpdateBridge } from "./updateBridge.js";

export const DEFAULT_WEB_PORT = 47832;
export const WEB_HOST = "127.0.0.1";

const WS_PATH = "/ws";
const MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
const MAX_STDERR_LINE = 8192;
const SHUTDOWN_TIMEOUT_MS = 8000;
const WS_CLOSE_GRACE_MS = 250;
const TAILSCALE_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.ts\.net$/;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

interface OriginOptions {
  allowedOrigins?: readonly string[];
  allowMissingOrigin?: boolean;
  /** ループバック Origin の許可ポートを自サーバー待ち受けポートに限定する。 */
  listenPort?: number;
}

export function isAllowedWebSocketOrigin(origin: string | undefined, options?: OriginOptions): boolean {
  if (!origin) return options?.allowMissingOrigin === true;

  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.origin !== origin || url.origin === "null") return false;
  if (options?.allowedOrigins?.includes(origin)) return true;
  if (url.protocol === "http:") {
    if (!LOOPBACK_HOSTS.has(url.hostname)) return false;
    if (options?.listenPort !== undefined) {
      const originPort = url.port ? Number(url.port) : 80;
      return originPort === options.listenPort;
    }
    return true;
  }
  if (url.protocol === "https:") {
    if (TAILSCALE_HOST.test(url.hostname)) return true;
    if (!LOOPBACK_HOSTS.has(url.hostname)) return false;
    if (options?.listenPort !== undefined) {
      const originPort = url.port ? Number(url.port) : 443;
      return originPort === 443 || originPort === options.listenPort;
    }
    return true;
  }
  return false;
}

export function webSocketTextToNdjson(text: string): string {
  return text.replaceAll("\r", "").split("\n").filter(Boolean).map((line) => line + "\n").join("");
}

export function createNdjsonOutput(sendLine: (line: string) => void | Promise<void>): Writable {
  const decoder = new StringDecoder("utf8");
  let pending = "";

  async function consume(text: string, flush = false): Promise<void> {
    const lines = text.replaceAll("\r", "").split("\n");
    const remainder = lines.pop() ?? "";
    for (const line of lines) {
      pending += line;
      await sendPending();
    }
    pending += remainder;
    if (pending.length > MAX_MESSAGE_BYTES) throw new Error("エンジンの出力行が長すぎます。");
    if (flush) await sendPending();
  }

  async function sendPending(): Promise<void> {
    if (Buffer.byteLength(pending) > MAX_MESSAGE_BYTES) throw new Error("エンジンの出力行が長すぎます。");
    if (pending) await sendLine(pending);
    pending = "";
  }

  return new Writable({
    write(chunk: Buffer, _encoding, callback) {
      void consume(decoder.write(chunk)).then(() => callback(), callback);
    },
    final(callback) {
      void consume(decoder.end(), true).then(() => callback(), callback);
    },
  });
}

type StaticFileResult =
  | { kind: "file" | "spa_fallback"; path: string }
  | { kind: "forbidden" | "not_found" };

function requestPath(urlPath: string): string {
  return urlPath.split("?", 1)[0] ?? "";
}

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isMissingPath(error: unknown): boolean {
  return errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR";
}

function isOutsideRoot(root: string, path: string): boolean {
  const fromRoot = relative(root, path);
  return isAbsolute(fromRoot) || fromRoot === ".." || fromRoot.startsWith(".." + sep);
}

async function findStaticFile(root: string, segments: string[]): Promise<StaticFileResult> {
  let current = root;
  try {
    for (const segment of segments) {
      current = resolve(current, segment);
      if ((await lstat(current)).isSymbolicLink()) {
        try {
          const target = resolve(dirname(current), await readlink(current));
          const targetParent = await realpath(dirname(target));
          if (isOutsideRoot(root, resolve(targetParent, basename(target)))) return { kind: "forbidden" };
          current = await realpath(current);
        } catch {
          return { kind: "forbidden" };
        }
        if (isOutsideRoot(root, current)) {
          return { kind: "forbidden" };
        }
      }
    }
    return (await stat(current)).isFile() ? { kind: "file", path: current } : { kind: "not_found" };
  } catch (error) {
    if (isMissingPath(error)) return { kind: "not_found" };
    if (["EACCES", "EPERM", "ELOOP"].includes(errorCode(error) ?? "")) return { kind: "forbidden" };
    throw error;
  }
}

export async function resolveStaticFilePath(staticDir: string, urlPath: string): Promise<StaticFileResult> {
  let pathname: string;
  try {
    pathname = decodeURIComponent(requestPath(urlPath));
  } catch {
    return { kind: "forbidden" };
  }
  const segments = pathname.split("/").filter((segment) => segment && segment !== ".");
  if (!pathname.startsWith("/") || pathname.includes("\0") || pathname.includes("\\") || segments.includes("..")) {
    return { kind: "forbidden" };
  }
  const canonicalPath = "/" + segments.join("/");
  const reservedPath = canonicalPath.toLowerCase();
  if (reservedPath === "/health" || reservedPath === WS_PATH || reservedPath.startsWith(WS_PATH + "/")
    || reservedPath === "/media" || reservedPath.startsWith("/media/")
    || reservedPath === "/tunnel" || reservedPath.startsWith("/tunnel/")) {
    return { kind: "not_found" };
  }

  let root: string;
  try {
    root = await realpath(staticDir);
  } catch (error) {
    if (isMissingPath(error)) return { kind: "not_found" };
    if (["EACCES", "EPERM", "ELOOP"].includes(errorCode(error) ?? "")) return { kind: "forbidden" };
    throw error;
  }

  const candidate = await findStaticFile(root, segments);
  if (candidate.kind !== "not_found" || extname(canonicalPath)) return candidate;
  const index = await findStaticFile(root, ["index.html"]);
  return index.kind === "file" ? { kind: "spa_fallback", path: index.path } : index;
}

interface HostEngineOptions {
  hostCliPath?: string;
  hostNodePath?: string;
  log?: (message: string) => void;
  verbose?: boolean;
}

const MAX_SUPPRESSED_STDERR_LINES = 20;

const ROUTINE_HOST_STDERR_PATTERNS: readonly RegExp[] = [
  /^\[tailii-host engine\] 起動（横断制御チャネル）$/,
  /^\[tailii-host engine\] channel_hello negotiated\b/,
  /^\[tailii-host engine\] remote relay listening on /,
  /^\[tailii-host engine\] stale dist を検出、再起動のため終了$/,
  /^\[tailii-host engine\] Codex Remote Control:/,
  /^\[tailii-host engine\] Codex App Server 非推奨通知（利用者には表示しない）:/,
  /^\[tailii-host engine\] Codex App Server daemon\b.*(?:入れ替えた|起動し直した)$/,
  /^\[tailii-host serve\] socket: /,
  /^\[tailii-host serve\] listening on /,
  /^\[tailii-host serve\] hook クライアント接続$/,
  /^\[tailii-host serve\] hook クライアント切断$/,
  /^\[tailii-host serve\] 同じクライアントの再接続へ listener を引き継ぐ$/,
  /^\[tailii-host serve\] stdin→broadcast: EOF$/,
  /^\[tailii-host serve\] stale dist を検出、再起動のため終了$/,
];

const DISCONNECT_WRITE_NOISE_PATTERNS: readonly RegExp[] = [
  /^\[tailii-host (?:engine|serve)\] .*?(?:書込失敗|送出失敗).*?(?:EPIPE|ERR_STREAM_DESTROYED|broken pipe|write after end|destroyed)/i,
  /\b(?:EPIPE|ERR_STREAM_DESTROYED)\b/,
];

export function isRoutineHostStderrLine(line: string, stopping = false): boolean {
  if (ROUTINE_HOST_STDERR_PATTERNS.some((pattern) => pattern.test(line))) return true;
  if (stopping && DISCONNECT_WRITE_NOISE_PATTERNS.some((pattern) => pattern.test(line))) return true;
  return false;
}

export function formatHostStderrLine(line: string, channel: "engine" | "serve"): string {
  if (line.startsWith("[tailii-host ")) return line;
  return (channel === "serve" ? "[tailii-host serve] " : "[tailii-host engine] ") + line;
}

export function resolveHostEngineCommand(options: HostEngineOptions = {}): { command: string; args: string[] } {
  return resolveHostCommand(options, ["engine"]);
}

function resolveHostCommand(options: HostEngineOptions, args: string[]): { command: string; args: string[] } {
  const hostCliPath = options.hostCliPath ?? process.env.TAILII_HOST_CLI;
  return hostCliPath
    ? { command: options.hostNodePath ?? process.env.TAILII_HOST_NODE ?? process.execPath, args: [hostCliPath, ...args] }
    : { command: "tailii-host", args };
}

export interface EngineStreams {
  input: Readable;
  output: Writable;
  signal?: AbortSignal;
}

type CreateEngine = (streams: EngineStreams) => Promise<void>;

export function createHostEngineBridge(options: HostEngineOptions = {}): CreateEngine {
  return createHostBridge(options, ["engine"]);
}

function createHostBridge(options: HostEngineOptions, argv: string[]): CreateEngine {
  const log = options.log ?? console.error;
  const channel: "engine" | "serve" = argv[0] === "serve" ? "serve" : "engine";

  return async ({ input, output, signal }) => {
    const verbose = options.verbose ?? process.env.TAILII_DEBUG === "1";
    const { command, args } = resolveHostCommand(options, argv);
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"] });
    let failure: Error | undefined;
    let termTimer: NodeJS.Timeout | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    let exited = false;
    let stopping = false;
    let loggedAny = false;
    const disconnectSignals = new Set<NodeJS.Signals>();
    const suppressedLines: string[] = [];

    function flushSuppressedLines(): void {
      if (suppressedLines.length === 0) return;
      if (loggedAny) {
        log((channel === "serve" ? "[tailii-host serve]" : "[tailii-host engine]") + " 異常終了前の省略ログ:");
      }
      for (const line of suppressedLines) log(line);
      suppressedLines.length = 0;
    }

    function stopChildWith(childSignal: NodeJS.Signals): void {
      if (child.kill(childSignal) && signal?.aborted) disconnectSignals.add(childSignal);
    }

    function stop(): void {
      stopping = true;
      if (exited || termTimer) return;
      input.unpipe(child.stdin);
      child.stdin.end();
      termTimer = setTimeout(() => {
        stopChildWith("SIGTERM");
        killTimer = setTimeout(() => stopChildWith("SIGKILL"), 2000);
        killTimer.unref();
      }, 3000);
      termTimer.unref();
    }

    function fail(error: Error): void {
      failure ??= error;
      stop();
    }

    const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((done) => {
      child.once("exit", () => {
        exited = true;
        clearTimeout(termTimer);
        clearTimeout(killTimer);
        input.unpipe(child.stdin);
      });
      child.once("close", (code, signal) => done({ code, signal }));
    });
    child.on("error", (error) => {
      if (errorCode(error) === "ENOENT") {
        fail(new Error("tailii-host を起動できません。tailii web から起動するか、--host-cli でホスト CLI を指定してください。", { cause: error }));
      } else {
        fail(error);
      }
    });
    child.stdin.on("error", (error) => {
      if (exited) return;
      if (signal?.aborted || errorCode(error) === "EPIPE" || errorCode(error) === "ERR_STREAM_DESTROYED") stop();
      else fail(error);
    });
    child.stderr.on("error", fail);
    input.on("error", fail);
    input.once("end", stop);
    input.once("close", stop);
    signal?.addEventListener("abort", stop, { once: true });

    const stdout = pipeline(child.stdout, output).catch(fail);
    child.stderr.setEncoding("utf8");
    let stderrLine = "";
    let truncated = false;
    function logStderrLine(): void {
      if (stderrLine || truncated) {
        const raw = stderrLine + (truncated ? "…" : "");
        const formatted = formatHostStderrLine(raw, channel);
        if (verbose || !isRoutineHostStderrLine(raw, stopping || Boolean(signal?.aborted))) {
          loggedAny = true;
          log(formatted);
        } else {
          if (suppressedLines.length >= MAX_SUPPRESSED_STDERR_LINES) suppressedLines.shift();
          suppressedLines.push(formatted);
        }
      }
      stderrLine = "";
      truncated = false;
    }
    child.stderr.on("data", (chunk: string) => {
      const lines = chunk.replaceAll("\r", "").split("\n");
      for (const [index, line] of lines.entries()) {
        const remaining = MAX_STDERR_LINE - stderrLine.length;
        stderrLine += line.slice(0, remaining);
        truncated ||= line.length > remaining;
        if (index !== lines.length - 1) logStderrLine();
      }
    });
    child.stderr.once("end", logStderrLine);

    if (signal?.aborted || input.readableEnded || input.destroyed) stop();
    else input.pipe(child.stdin);

    try {
      const status = await closed;
      await stdout;
      if (failure) {
        flushSuppressedLines();
        throw failure;
      }
      if (status.code !== 0 && !(status.signal && disconnectSignals.has(status.signal))) {
        flushSuppressedLines();
        const label = channel === "serve" ? "承認チャネル" : "ホストエンジン";
        throw new Error(label + "が異常終了しました (" + (status.signal ?? status.code) + ")。");
      }
    } finally {
      clearTimeout(termTimer);
      clearTimeout(killTimer);
      input.unpipe(child.stdin);
      input.off("error", fail);
      input.off("end", stop);
      input.off("close", stop);
      signal?.removeEventListener("abort", stop);
    }
  };
}

interface WebServerOptions extends HostEngineOptions, OriginOptions {
  port?: number;
  staticDir?: string;
  version?: string;
  maxConnections?: number;
  heartbeatIntervalMs?: number;
  createEngine?: CreateEngine;
  createApproval?: (session: string, streams: EngineStreams) => Promise<void>;
  apiUploadDirectory?: string;
  imageThumbnails?: ImageThumbnailRelay;
  makeHeicThumbnail?: (filePath: string) => Promise<string | undefined>;
  /** 自動更新: 見張り役（tailii-host）が書く状態と、設定のファイル。どちらも渡されたときだけ見張り役つきとして動く。 */
  updateStatusPath?: string;
  updateSettingsPath?: string;
  /** 自動更新: 入れ替えのために終了してよい、と決まったときに呼ばれる。 */
  onRestartRequested?: () => void;
}

interface RunningWebServer {
  port: number;
  close: () => Promise<void>;
}

const SECURITY_HEADERS = [
  ["X-Content-Type-Options", "nosniff"],
  ["X-Frame-Options", "DENY"],
  ["Referrer-Policy", "no-referrer"],
] as const;
const UPGRADE_SECURITY_HEADERS = SECURITY_HEADERS.map(([name, value]) => name + ": " + value);

const MIME_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".wasm": "application/wasm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
};

function rawDataToText(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  return Buffer.from(data).toString("utf8");
}

export async function startWebServer(options: WebServerOptions = {}): Promise<RunningWebServer> {
  const log = options.log ?? console.error;
  const createEngine = options.createEngine ?? createHostEngineBridge(options);
  const version = options.version ?? (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;
  const wsServer = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_MESSAGE_BYTES,
    // 1KB 超の JSON 履歴・ファイル・差分フレームだけ軽量圧縮し、小フレームの遅延と接続ごとの圧縮辞書メモリを抑える。
    perMessageDeflate: {
      threshold: 1024,
      clientNoContextTakeover: true,
      serverNoContextTakeover: true,
      zlibDeflateOptions: { level: 3 },
    },
  });
  wsServer.on("headers", (headers) => headers.push(...UPGRADE_SECURITY_HEADERS));
  const connections = new Set<Promise<void>>();
  const alive = new WeakSet<WebSocket>();
  const mediaRegistry = createMediaStreamRegistry();
  const imageThumbnails = options.imageThumbnails ?? createImageThumbnailRelay();
  let listeningPort: number | undefined;
  const tunnelRegistry = createTunnelProxyRegistry(() => listeningPort);
  let closing = false;
  const readBuildId = (): string | undefined => {
    if (!options.staticDir) return undefined;
    try {
      const value = readFileSync(resolve(options.staticDir, "build-id.txt"), "utf8").trim();
      return value || undefined;
    } catch {
      return undefined;
    }
  };
  const updateBridge = createUpdateBridge({
    version,
    buildId: readBuildId,
    ...(options.updateStatusPath && options.updateSettingsPath && options.onRestartRequested
      ? { statusPath: options.updateStatusPath, settingsPath: options.updateSettingsPath }
      : {}),
    clientCount: () => wsServer.clients.size,
    requestRestart: () => options.onRestartRequested?.(),
    log,
  });

  const server = createServer((request, response) => {
    const pathname = requestPath(request.url ?? "");
    if (pathname.startsWith("/tunnel/")) {
      tunnelRegistry.handleHttpRequest(request, response);
      return;
    }
    for (const [name, value] of SECURITY_HEADERS) response.setHeader(name, value);

    if (request.method === "GET" && pathname === "/health") {
      const buildId = readBuildId();
      response.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      response.end(JSON.stringify({ ok: true, wsPath: WS_PATH, version, ...(buildId ? { buildId } : {}) }));
      return;
    }
    if (pathname === "/media" || pathname.startsWith("/media/")) {
      void mediaRegistry.handleHttpRequest(request, response, pathname).then((handled) => {
        if (!handled && !response.destroyed && !response.headersSent) response.writeHead(404).end();
      }).catch(() => {
        if (!response.destroyed && !response.headersSent) response.writeHead(500).end();
      });
      return;
    }
    if ((request.method !== "GET" && request.method !== "HEAD") || !options.staticDir) {
      response.writeHead(404).end();
      return;
    }

    void resolveStaticFilePath(options.staticDir, pathname).then(async (result) => {
      if (response.destroyed) return;
      if (!("path" in result)) {
        response.writeHead(result.kind === "forbidden" ? 403 : 404).end();
        return;
      }
      const ext = extname(result.path).toLowerCase();
      response.setHeader("Content-Type", MIME_TYPES[ext] ?? "application/octet-stream");
      if (result.kind === "spa_fallback" || ext === ".html" || ext === ".webmanifest" || pathname.endsWith("/manifest.json")) {
        response.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      } else if (pathname.startsWith("/assets/")) {
        response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
      } else {
        response.setHeader("Cache-Control", "public, max-age=300");
      }
      const compressible = ext === ".js" || ext === ".mjs" || ext === ".css" || ext === ".html" || ext === ".svg" || ext === ".json" || ext === ".webmanifest";
      const acceptEnc = String(request.headers["accept-encoding"] ?? "");
      const allowsEncoding = (enc: "br" | "gzip"): boolean => acceptEnc.split(",").some((part) => {
        const [rawName, ...params] = part.trim().toLowerCase().split(";");
        if (rawName?.trim() !== enc) return false;
        const qParam = params.map(p => p.trim()).find(p => p.startsWith("q="));
        if (!qParam) return true;
        const q = Number.parseFloat(qParam.slice(2));
        return Number.isFinite(q) && q > 0;
      });
      const chosenEncoding = compressible
        ? (allowsEncoding("br") ? "br" : allowsEncoding("gzip") ? "gzip" : undefined)
        : undefined;
      if (compressible) response.setHeader("Vary", "Accept-Encoding");
      if (chosenEncoding) response.setHeader("Content-Encoding", chosenEncoding);
      if (request.method === "HEAD") {
        response.end();
        return;
      }
      const source = createReadStream(result.path);
      if (chosenEncoding === "br") {
        await pipeline(source, createBrotliCompress({ params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } }), response);
      } else if (chosenEncoding === "gzip") {
        await pipeline(source, createGzip({ level: 5 }), response);
      } else {
        await pipeline(source, response);
      }
    }).catch((error: unknown) => {
      if (response.destroyed) return;
      log("静的ファイルの配信に失敗しました: " + errorMessage(error));
      if (response.headersSent) response.destroy();
      else {
        response.removeHeader("Content-Encoding");
        response.removeHeader("Cache-Control");
        response.removeHeader("Vary");
        response.removeHeader("Content-Type");
        response.writeHead(500).end();
      }
    });
  });

  server.on("upgrade", (request, socket, head) => {
    const pathname = requestPath(request.url ?? "");
    const originOptions: OriginOptions = { ...options, listenPort: listeningPort };
    if (pathname.startsWith("/tunnel/")) {
      socket.once("error", () => socket.destroy());
      const origin = request.headers.origin;
      const originOk = origin === "null" || isAllowedWebSocketOrigin(origin, originOptions);
      if (closing || !originOk) {
        const status = closing ? 503 : 403;
        socket.end(
          `HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
          () => socket.destroy(),
        );
        return;
      }
      tunnelRegistry.handleUpgrade(request, socket, head);
      return;
    }
    const status = pathname !== WS_PATH ? 404
      : !isAllowedWebSocketOrigin(request.headers.origin, originOptions) ? 403
      : closing || connections.size >= (options.maxConnections ?? 16) ? 503
      : undefined;
    if (status) {
      socket.once("error", () => socket.destroy());
      socket.end(
        [
          "HTTP/1.1 " + status + " " + STATUS_CODES[status],
          "Connection: close",
          "Content-Length: 0",
          ...UPGRADE_SECURITY_HEADERS,
          "", "",
        ].join("\r\n"),
        () => socket.destroy(),
      );
      return;
    }

    wsServer.handleUpgrade(request, socket, head, (ws) => {
      const input = new PassThrough();
      const controller = new AbortController();
      function disconnect(): void {
        if (controller.signal.aborted) return;
        input.end();
        controller.abort();
        ws.resume();
      }

      function sendLine(line: string): void | Promise<void> {
        if (ws.readyState !== WebSocket.OPEN) return;
        return new Promise<void>((done, reject) => {
          ws.send(line, (error) => error ? reject(error) : done());
        });
      }
      const approvals = createApprovalRelay({
        sendLine,
        createOutput: createNdjsonOutput,
        start: options.createApproval ?? ((session, streams) => createHostBridge(options, ["serve", "--session", session])(streams).catch((error: unknown) => {
          if (!streams.signal?.aborted) log("承認チャネルの処理に失敗しました: " + errorMessage(error));
          throw error;
        })),
        signal: controller.signal,
      });
      const drawings = {
        sendLine,
        signal: controller.signal,
        forward(line: string) { if (!input.write(line + "\n")) ws.pause(); },
      };
      const apiUploads = createDirectApiUploadRelay({ sendLine, signal: controller.signal }, options.apiUploadDirectory);
      const chatUploads = createChatUploadRelay(
        { sendLine, signal: controller.signal },
        options.apiUploadDirectory,
        options.makeHeicThumbnail,
      );
      const mediaRelay = mediaRegistry.createConnectionRelay({ sendLine, signal: controller.signal });
      const tunnelRelay = tunnelRegistry.createConnectionRelay({ sendLine, signal: controller.signal });
      const updates = updateBridge.createConnectionRelay({ sendLine, signal: controller.signal });
      const output = createNdjsonOutput(async (line) => {
        approvals.observeEngine(line);
        const transformed = await imageThumbnails.transformEngineLine(line, controller.signal);
        if (controller.signal.aborted) return;
        return sendLine(transformed);
      });
      input.on("error", (error) => {
        log("ホストエンジンへの入力に失敗しました: " + errorMessage(error));
        ws.close(1011, "入力エラー");
        disconnect();
      });
      const flushed = finished(output, { cleanup: true }).catch((error: unknown) => {
        ws.close(1011, "出力エラー");
        disconnect();
        return { error };
      });
      alive.add(ws);
      ws.on("pong", () => alive.add(ws));
      const disconnected = new Promise<void>((done) => {
        ws.once("close", () => {
          disconnect();
          done();
        });
      });
      ws.on("error", (error) => {
        log("WebSocket エラー: " + errorMessage(error));
        ws.terminate();
        disconnect();
      });
      input.on("drain", () => ws.resume());
      ws.on("message", (data, isBinary) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        if (isBinary) {
          ws.close(1003, "テキストのみ対応しています");
          disconnect();
          return;
        }
        const text = webSocketTextToNdjson(rawDataToText(data));
        const engineLines = text.split("\n").filter(line => line && !approvals.fromBrowser(line)
          && (!line.includes('"web_api_upload_request"') || !apiUploads.fromBrowser(line))
          && (!line.includes('"web_chat_upload_request"') || !chatUploads.fromBrowser(line))
          && (!line.includes('"web_media_token_request"') || !mediaRelay.fromBrowser(line))
          && (!line.includes('"web_tunnel_') || !tunnelRelay.fromBrowser(line))
          && (!line.includes('"web_update_request"') || !updates.fromBrowser(line))
          && (!line.includes('"drawing"') || !relayReviewDrawing(line, drawings)));
        if (engineLines.length && !input.write(engineLines.join("\n") + "\n")) ws.pause();
      });

      const engine = Promise.resolve().then(() => createEngine({ input, output, signal: controller.signal }))
        .then(async () => {
          output.end();
          const result = await flushed;
          if (result) throw result.error;
          ws.close(1000);
        }).catch((error: unknown) => {
          log("ホストエンジンの処理に失敗しました: " + errorMessage(error));
          ws.close(1011, "ホストエンジンエラー");
          output.destroy();
        }).finally(() => {
          disconnect();
          input.destroy();
        });
      const connection = Promise.all([engine, disconnected]).then(() => Promise.all([approvals.drained(), apiUploads.drained(), chatUploads.drained()])).then(() => {
        connections.delete(connection);
      });
      connections.add(connection);
      // いまの版と更新の状態を、つないだ画面へすぐ知らせる。
      updates.hello();
    });
  });

  await new Promise<void>((done, reject) => {
    const listeningError = (error: Error): void => {
      wsServer.close();
      reject(error);
    };
    server.once("error", listeningError);
    server.listen(options.port ?? DEFAULT_WEB_PORT, WEB_HOST, () => {
      server.off("error", listeningError);
      server.on("error", (error) => log("HTTP サーバーエラー: " + errorMessage(error)));
      done();
    });
  });

  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Web サーバーのポートを取得できません。");
  listeningPort = address.port;

  const interval = options.heartbeatIntervalMs ?? 30_000;
  const heartbeat = interval > 0 ? setInterval(() => {
    for (const ws of wsServer.clients) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      if (alive.delete(ws)) ws.ping();
      else ws.terminate();
    }
  }, interval) : undefined;
  heartbeat?.unref();
  const pruneUploads = () => {
    void pruneDirectApiUploads(options.apiUploadDirectory).catch(() => {});
    void pruneChatUploads(options.apiUploadDirectory).catch(() => {});
  };
  const uploadPrune = !options.createEngine || options.apiUploadDirectory ? setInterval(pruneUploads, 6 * 60 * 60 * 1000) : undefined;
  uploadPrune?.unref();
  if (uploadPrune) pruneUploads();

  let shutdown: Promise<void> | undefined;
  function close(): Promise<void> {
    if (shutdown) return shutdown;
    closing = true;
    clearInterval(heartbeat);
    clearInterval(uploadPrune);
    updateBridge.close();

    const httpClosed = new Promise<void>((done, reject) => {
      server.close((error) => error ? reject(error) : done());
      server.closeAllConnections();
    });
    for (const ws of wsServer.clients) {
      ws.close(1001, "サーバーを終了しています");
      ws.resume();
    }
    const forceClose = setTimeout(() => {
      for (const ws of wsServer.clients) ws.terminate();
    }, WS_CLOSE_GRACE_MS);
    const wsClosed = new Promise<void>((done) => wsServer.close(() => done()))
      .finally(() => clearTimeout(forceClose));

    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Web サーバーの終了を待機中にタイムアウトしました。")), SHUTDOWN_TIMEOUT_MS);
    });
    shutdown = Promise.race([Promise.all([httpClosed, wsClosed, ...connections]).then(() => undefined), timeout])
      .finally(() => {
        clearTimeout(forceClose);
        clearTimeout(timer);
      });
    return shutdown;
  }

  return { port: address.port, close };
}
