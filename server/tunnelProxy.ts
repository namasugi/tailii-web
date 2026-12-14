import { randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect as netConnect, isIP, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import type { Duplex } from "node:stream";

const MAX_TUNNELS = 64;
const TUNNEL_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_HTML_REWRITE_BYTES = 4 * 1024 * 1024;
const UPGRADE_CONNECT_TIMEOUT_MS = 15_000;
const TUNNEL_CSP_SANDBOX = "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads";

const REQ_STRIP_HEADERS = new Set([
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "te", "trailer", "transfer-encoding", "upgrade", "host",
  "cookie", "authorization", "origin", "referer",
]);
const NON_HTML_ASSET_EXT = /\.(?:m?js|css|json|wasm|woff2?|ttf|otf|png|jpe?g|webp|avif|gif|ico|mp4|webm|mp3|ogg|map)$/i;
const DNS_CACHE_TTL_MS = 10_000;
const DNS_CACHE_MAX = 128;
const dnsCache = new Map<string, { expiresAt: number; records: { address: string; family: 4 | 6 }[] }>();

function shouldStripAcceptEncoding(pathname: string, acceptHeader: string | string[] | undefined): boolean {
  const cleanPath = pathname.split("?", 1)[0] ?? pathname;
  if (NON_HTML_ASSET_EXT.test(cleanPath)) return false;
  const accept = Array.isArray(acceptHeader) ? acceptHeader.join(",") : (acceptHeader ?? "");
  if (!accept) return true;
  const lower = accept.toLowerCase();
  return lower.includes("text/html") || lower.includes("application/xhtml+xml") || lower.includes("*/*");
}
const RES_STRIP_HEADERS = new Set([
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "te", "trailer", "transfer-encoding", "upgrade",
  "x-frame-options", "content-security-policy", "content-security-policy-report-only",
  "set-cookie", "content-length",
]);

interface TunnelEntry {
  token: string;
  origin: string;
  protocol: "http:" | "https:";
  hostname: string; // unbracketed host for socket/SNI
  hostHeader: string;
  port: number;
  routeViaHost: boolean;
  createdAt: number;
}

export function stripBrackets(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
}

function ipv4FromMappedIpv6(ip: string): string | undefined {
  const lower = ip.toLowerCase();
  if (!lower.startsWith("::ffff:")) return undefined;
  const tail = lower.slice("::ffff:".length);
  if (isIP(tail) === 4) return tail;
  const hex = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
  if (!hex) return undefined;
  const hi = Number.parseInt(hex[1]!, 16);
  const lo = Number.parseInt(hex[2]!, 16);
  return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
}

export function classifyIpAddress(rawIp: string): "loopback" | "blocked" | "allowed" {
  const ip = stripBrackets(rawIp).toLowerCase().split("%", 1)[0] ?? "";
  const mapped = ipv4FromMappedIpv6(ip);
  if (mapped) return classifyIpAddress(mapped);
  const family = isIP(ip);
  if (family === 4) {
    const parts = ip.split(".").map(n => Number.parseInt(n, 10));
    const [a, b] = parts;
    if (a === 127) return "loopback";
    if (a === 0) return "blocked"; // 0.0.0.0/8 unspecified / local alias
    if (a === 169 && b === 254) return "blocked"; // link-local / AWS/GCP IMDS
    if (ip === "100.100.100.200") return "blocked"; // Alibaba Cloud metadata
    return "allowed";
  }
  if (family === 6) {
    if (ip === "::1" || ip === "0:0:0:0:0:0:0:1") return "loopback";
    if (ip === "::" || ip === "0:0:0:0:0:0:0:0") return "blocked";
    if (/^fe[89ab][0-9a-f]:/.test(ip) || ip === "fd00:ec2::254") return "blocked";
    return "allowed";
  }
  return "blocked";
}

export function isLoopbackHostname(hostname: string): boolean {
  const host = stripBrackets(hostname).toLowerCase().replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (isIP(host)) return classifyIpAddress(host) === "loopback";
  return false;
}

export function validateTunnelTarget(
  rawUrl: string,
  routeViaHost: boolean,
  selfPort?: number,
): { url: URL; hostname: string; hostHeader: string; port: number } {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("URL の形式が正しくありません。");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("http または https の URL のみ中継できます。");
  }
  const rawHost = stripBrackets(url.hostname).toLowerCase();
  const cleanHost = rawHost.replace(/\.$/, "");
  if (!cleanHost || cleanHost === "metadata.google.internal") {
    throw new Error("この宛先への中継は許可されていません。");
  }
  const port = url.port ? Number.parseInt(url.port, 10) : (url.protocol === "https:" ? 443 : 80);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error("ポート番号が正しくありません。");
  }
  if (isIP(rawHost)) {
    const cls = classifyIpAddress(rawHost);
    if (cls === "blocked") throw new Error("この宛先への中継は許可されていません。");
    if (!routeViaHost && cls !== "loopback") {
      throw new Error("ホスト経由モードがオフのときは localhost のみ中継できます。");
    }
    if (cls === "loopback" && selfPort && port === selfPort) {
      throw new Error("Tailii Web サーバー自身への中継は循環するため許可されていません。");
    }
  } else {
    const loopback = isLoopbackHostname(rawHost);
    if (!routeViaHost && !loopback) {
      throw new Error("ホスト経由モードがオフのときは localhost のみ中継できます。");
    }
    if (loopback && selfPort && port === selfPort) {
      throw new Error("Tailii Web サーバー自身への中継は循環するため許可されていません。");
    }
  }
  const defaultPort = url.protocol === "https:" ? 443 : 80;
  const hostForHeader = isIP(rawHost) === 6 ? `[${rawHost}]` : rawHost;
  const hostHeader = port === defaultPort ? hostForHeader : `${hostForHeader}:${port}`;
  return { url, hostname: rawHost, hostHeader, port };
}

async function resolveValidatedIps(
  hostname: string,
  port: number,
  routeViaHost: boolean,
  selfPort?: number,
): Promise<{ address: string; family: 4 | 6 }[]> {
  if (isIP(hostname)) {
    const cls = classifyIpAddress(hostname);
    if (cls === "blocked") throw new Error("この宛先への中継は許可されていません。");
    if (!routeViaHost && cls !== "loopback") throw new Error("localhost 以外への中継は許可されていません。");
    if (cls === "loopback" && selfPort && port === selfPort) throw new Error("自己循環は許可されていません。");
    return [{ address: hostname, family: isIP(hostname) as 4 | 6 }];
  }
  const now = Date.now();
  const cached = dnsCache.get(hostname);
  let records: { address: string; family: 4 | 6 }[];
  if (cached && cached.expiresAt > now) {
    records = cached.records;
  } else {
    const resolved = await lookup(hostname, { all: true, verbatim: true });
    if (!resolved.length) throw new Error("ホスト名を解決できませんでした。");
    records = resolved.map(rec => ({ address: rec.address, family: rec.family as 4 | 6 }));
    if (dnsCache.size >= DNS_CACHE_MAX) {
      const oldest = dnsCache.keys().next().value;
      if (oldest) dnsCache.delete(oldest);
    }
    dnsCache.set(hostname, { expiresAt: now + DNS_CACHE_TTL_MS, records });
  }
  for (const rec of records) {
    const cls = classifyIpAddress(rec.address);
    if (cls === "blocked") throw new Error("リンクローカルまたはメタデータアドレスへの中継は許可されていません。");
    if (!routeViaHost && cls !== "loopback") throw new Error("localhost 以外へ解決される宛先は許可されていません。");
    if (cls === "loopback" && selfPort && port === selfPort) throw new Error("自己循環は許可されていません。");
  }
  return records;
}

function makePinnedLookup(addresses: readonly { address: string; family: 4 | 6 }[]) {
  return (
    _host: string,
    opts: { all?: boolean } | number | undefined,
    cb: (err: NodeJS.ErrnoException | null, address: string | { address: string; family: number }[], family?: number) => void,
  ) => {
    if (opts && typeof opts === "object" && opts.all) {
      cb(null, addresses.map(a => ({ address: a.address, family: a.family })));
    } else {
      cb(null, addresses[0]!.address, addresses[0]!.family);
    }
  };
}

export function rewriteTunnelHtml(html: string, prefix: string): string {
  const base = prefix.replace(/\/+$/, "");
  return html.replace(
    /(\b(?:src|href|action|poster)\s*=\s*)(["'])\/(?!\/)/gi,
    `$1$2${base}/`,
  );
}

export function rewriteTunnelLocation(location: string, entryOrigin: string, prefix: string): string {
  try {
    const resolved = new URL(location, entryOrigin);
    if (resolved.origin !== entryOrigin) return location;
    return `${prefix}${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return location;
  }
}

function record(input: unknown): input is Record<string, unknown> {
  return input !== null && typeof input === "object" && !Array.isArray(input);
}

export function createTunnelProxyRegistry(getSelfPort: () => number | undefined) {
  const tunnels = new Map<string, TunnelEntry>();

  function prune(now = Date.now()): void {
    for (const [token, entry] of tunnels) {
      if (now - entry.createdAt >= TUNNEL_TTL_MS) tunnels.delete(token);
    }
    while (tunnels.size > MAX_TUNNELS) {
      const oldest = tunnels.keys().next().value;
      if (oldest) tunnels.delete(oldest);
      else break;
    }
  }

  function openTunnel(targetUrl: string, routeViaHost = false): { token: string; proxyUrl: string; label: string } {
    const { url, hostname, hostHeader, port } = validateTunnelTarget(targetUrl, routeViaHost, getSelfPort());
    prune();
    const token = randomBytes(16).toString("hex");
    tunnels.set(token, {
      token,
      origin: url.origin,
      protocol: url.protocol as "http:" | "https:",
      hostname,
      hostHeader,
      port,
      routeViaHost,
      createdAt: Date.now(),
    });
    const suffix = `${url.pathname || "/"}${url.search || ""}`;
    const proxyUrl = `/tunnel/${token}${suffix.startsWith("/") ? suffix : "/" + suffix}`;
    const label = url.host + (url.pathname && url.pathname !== "/" ? url.pathname : "");
    return { token, proxyUrl, label };
  }

  function closeTunnel(token: string): boolean {
    return tunnels.delete(token);
  }

  function createConnectionRelay({ sendLine, signal }: { sendLine: (line: string) => void | Promise<void>; signal: AbortSignal }) {
    const ownedTokens = new Set<string>();
    signal.addEventListener("abort", () => {
      for (const token of ownedTokens) tunnels.delete(token);
      ownedTokens.clear();
    }, { once: true });

    function fromBrowser(line: string): boolean {
      let request: unknown;
      try { request = JSON.parse(line); } catch { return false; }
      if (!record(request)) return false;
      if (request.type === "web_tunnel_open_request") {
        const { v, id, targetUrl, routeViaHost } = request;
        if ((v !== 1 && v !== 2) || typeof id !== "string" || typeof targetUrl !== "string" || signal.aborted) return true;
        try {
          const opened = openTunnel(targetUrl, routeViaHost === true);
          ownedTokens.add(opened.token);
          void Promise.resolve(sendLine(JSON.stringify({
            type: "web_tunnel_open_response",
            v, id,
            token: opened.token,
            proxyUrl: opened.proxyUrl,
            targetUrl,
            label: opened.label,
          }))).catch(() => {});
        } catch (error) {
          void Promise.resolve(sendLine(JSON.stringify({
            type: "error", v, id, code: "web_tunnel_failed",
            message: error instanceof Error ? error.message : "トンネルを開けませんでした。",
          }))).catch(() => {});
        }
        return true;
      }
      if (request.type === "web_tunnel_close_request") {
        const { v, id, token } = request;
        if ((v !== 1 && v !== 2) || typeof id !== "string" || typeof token !== "string" || signal.aborted) return true;
        const ok = ownedTokens.delete(token) ? closeTunnel(token) : false;
        void Promise.resolve(sendLine(JSON.stringify({ type: "web_tunnel_close_response", v, id, ok }))).catch(() => {});
        return true;
      }
      return false;
    }

    return { fromBrowser };
  }

  function parseTunnelPath(rawUrl: string): { entry: TunnelEntry; prefix: string; upstreamPath: string } | undefined {
    const match = /^\/tunnel\/([0-9a-f]{32})(\/.*|\?.*)?$/.exec(rawUrl);
    if (!match) return undefined;
    prune();
    const entry = tunnels.get(match[1]!);
    if (!entry) return undefined;
    const rest = match[2] ?? "/";
    const upstreamPath = rest.startsWith("?") ? `/${rest}` : (rest || "/");
    return { entry, prefix: `/tunnel/${entry.token}`, upstreamPath };
  }

  function handleHttpRequest(request: IncomingMessage, response: ServerResponse): boolean {
    const rawUrl = request.url ?? "";
    if (!rawUrl.startsWith("/tunnel/")) return false;
    const parsed = parseTunnelPath(rawUrl);
    if (!parsed) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("トンネルが見つからないか期限切れです。");
      return true;
    }
    const { entry, prefix, upstreamPath } = parsed;
    if (request.method === "OPTIONS") {
      response.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": String(request.headers["access-control-request-headers"] ?? "*"),
      }).end();
      return true;
    }

    const stripEncoding = shouldStripAcceptEncoding(upstreamPath, request.headers.accept);
    const forwardHeaders: Record<string, string | string[]> = {};
    for (const [key, val] of Object.entries(request.headers)) {
      const lower = key.toLowerCase();
      if (val === undefined || REQ_STRIP_HEADERS.has(lower)) continue;
      if (stripEncoding && lower === "accept-encoding") continue;
      forwardHeaders[key] = val;
    }
    forwardHeaders.host = entry.hostHeader;

    void resolveValidatedIps(entry.hostname, entry.port, entry.routeViaHost, getSelfPort()).then((addresses) => {
      if (response.destroyed) return;
      const requester = entry.protocol === "https:" ? httpsRequest : httpRequest;
      const pinnedLookup = makePinnedLookup(addresses);
      const upstream = requester({
        hostname: entry.hostname,
        port: entry.port,
        path: upstreamPath,
        method: request.method ?? "GET",
        headers: forwardHeaders,
        ...(entry.protocol === "https:" && !isIP(entry.hostname) ? { servername: entry.hostname } : {}),
        lookup: pinnedLookup as typeof httpRequest extends never ? never : NonNullable<Parameters<typeof httpRequest>[0] extends infer O ? O extends { lookup?: infer L } ? L : never : never>,
      }, (upRes) => {
        const status = upRes.statusCode ?? 502;
        const outHeaders: Record<string, string | string[]> = {};
        for (const [key, val] of Object.entries(upRes.headers)) {
          if (val === undefined) continue;
          const lower = key.toLowerCase();
          if (RES_STRIP_HEADERS.has(lower)) continue;
          if (lower === "location" && typeof val === "string") {
            outHeaders[key] = rewriteTunnelLocation(val, entry.origin, prefix);
            continue;
          }
          outHeaders[key] = val;
        }
        outHeaders["x-content-type-options"] = "nosniff";
        outHeaders["referrer-policy"] = "no-referrer";
        outHeaders["access-control-allow-origin"] = "*";
        // HTML だけでなく SVG/XML 等の直接表示でも同一オリジン XSS を防ぐため全応答へ付与する。
        outHeaders["content-security-policy"] = TUNNEL_CSP_SANDBOX;

        const contentType = String(upRes.headers["content-type"] ?? "").toLowerCase();
        const contentEncoding = String(upRes.headers["content-encoding"] ?? "").trim().toLowerCase();
        const isHtml = contentType.includes("text/html") || contentType.includes("application/xhtml+xml");

        upRes.on("error", () => {
          if (!response.destroyed) response.destroy();
        });

        if (isHtml && request.method !== "HEAD" && (!contentEncoding || contentEncoding === "identity")) {
          const chunks: Buffer[] = [];
          let total = 0;
          upRes.on("data", (chunk: Buffer) => {
            total += chunk.length;
            if (total <= MAX_HTML_REWRITE_BYTES) {
              chunks.push(chunk);
            } else {
              upRes.destroy();
              if (!response.destroyed && !response.headersSent) {
                response.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" }).end("HTML レスポンスが大きすぎます。");
              }
            }
          });
          upRes.on("end", () => {
            if (response.destroyed || response.headersSent) return;
            const rawBuf = Buffer.concat(chunks, total);
            const rawHtml = rawBuf.toString("utf8");
            const rewritten = rewriteTunnelHtml(rawHtml, prefix);
            const body = rewritten === rawHtml ? rawBuf : Buffer.from(rewritten, "utf8");
            outHeaders["content-length"] = String(body.length);
            response.writeHead(status, outHeaders);
            response.end(body);
          });
          return;
        }

        if (upRes.headers["content-length"]) outHeaders["content-length"] = upRes.headers["content-length"];
        response.writeHead(status, outHeaders);
        upRes.pipe(response);
      });

      upstream.setTimeout(25_000, () => {
        upstream.destroy(new Error("upstream timeout"));
      });
      upstream.on("error", () => {
        if (!response.destroyed && !response.headersSent) {
          response.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" }).end("ホスト先のサーバーに接続できませんでした。");
        } else if (!response.destroyed && !response.writableEnded) {
          response.destroy();
        }
      });
      request.on("error", () => upstream.destroy());
      response.on("close", () => {
        if (!response.writableEnded) upstream.destroy();
      });
      request.pipe(upstream);
    }, (error: unknown) => {
      if (!response.destroyed && !response.headersSent) {
        response.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" })
          .end(error instanceof Error ? error.message : "中継先への接続が拒否されました。");
      }
    });
    return true;
  }

  function handleUpgrade(request: IncomingMessage, clientSocket: Duplex, head: Buffer): boolean {
    const rawUrl = request.url ?? "";
    if (!rawUrl.startsWith("/tunnel/")) return false;
    clientSocket.once("error", () => clientSocket.destroy());
    const parsed = parseTunnelPath(rawUrl);
    if (!parsed) {
      clientSocket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n", () => clientSocket.destroy());
      return true;
    }
    const { entry, upstreamPath } = parsed;
    const headerLines = [`${request.method ?? "GET"} ${upstreamPath} HTTP/1.1`, `Host: ${entry.hostHeader}`];
    for (let i = 0; i < request.rawHeaders.length; i += 2) {
      const name = request.rawHeaders[i]!;
      const val = request.rawHeaders[i + 1] ?? "";
      const lower = name.toLowerCase();
      if (lower === "host" || lower === "cookie" || lower === "authorization" || lower === "origin" || lower === "referer") continue;
      headerLines.push(`${name}: ${val}`);
    }
    const rawRequest = headerLines.join("\r\n") + "\r\n\r\n";

    void resolveValidatedIps(entry.hostname, entry.port, entry.routeViaHost, getSelfPort()).then((addresses) => {
      if (clientSocket.destroyed) return;
      const pinnedLookup = makePinnedLookup(addresses) as unknown as Parameters<typeof netConnect>[0] extends { lookup?: infer L } ? L : never;
      const connectHost = isIP(entry.hostname) ? addresses[0]!.address : entry.hostname;
      const upstreamSocket: Socket = entry.protocol === "https:"
        ? tlsConnect({
            host: connectHost,
            port: entry.port,
            ...(!isIP(entry.hostname) ? { servername: entry.hostname, lookup: pinnedLookup } : {}),
          })
        : netConnect({
            host: connectHost,
            port: entry.port,
            ...(!isIP(entry.hostname) ? { lookup: pinnedLookup } : {}),
          });

      const abortBoth = () => {
        clientSocket.destroy();
        upstreamSocket.destroy();
      };
      upstreamSocket.setTimeout(UPGRADE_CONNECT_TIMEOUT_MS, abortBoth);
      upstreamSocket.once("error", abortBoth);
      clientSocket.once("error", abortBoth);
      clientSocket.once("close", abortBoth);
      upstreamSocket.once("connect", () => {
        upstreamSocket.setTimeout(0);
        if (clientSocket.destroyed) {
          upstreamSocket.destroy();
          return;
        }
        upstreamSocket.write(rawRequest);
        if (head.length) upstreamSocket.write(head);
        upstreamSocket.pipe(clientSocket);
        clientSocket.pipe(upstreamSocket);
      });
    }, () => {
      if (!clientSocket.destroyed) {
        clientSocket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n", () => clientSocket.destroy());
      }
    });
    return true;
  }

  return { openTunnel, closeTunnel, createConnectionRelay, handleHttpRequest, handleUpgrade, size: () => tunnels.size };
}
