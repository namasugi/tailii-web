import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import {
  classifyIpAddress, createTunnelProxyRegistry, rewriteTunnelHtml, rewriteTunnelLocation,
  validateTunnelTarget,
} from "../server/tunnelProxy";
import { createWebPreviewStore, isLoopbackUrl, MAX_WEB_PREVIEWS, normalizeInputUrl } from "../src/stores/webPreviewStore";

describe("tunnelProxy & webPreviewStore", () => {
  it("宛先検証で非ループバック・自己循環・IPv4-mapped IPv6・メタデータIP・非HTTPを適切に判定する", () => {
    expect(() => validateTunnelTarget("http://127.0.0.1:5173/", false, 47832)).not.toThrow();
    expect(() => validateTunnelTarget("http://[::1]:5173/", false, 47832)).not.toThrow();
    expect(() => validateTunnelTarget("http://127.0.0.1:47832/", false, 47832)).toThrow();
    expect(() => validateTunnelTarget("http://[::ffff:127.0.0.1]:47832/", false, 47832)).toThrow();
    expect(() => validateTunnelTarget("http://0.0.0.0:47832/", false, 47832)).toThrow();
    expect(() => validateTunnelTarget("http://[::]:47832/", false, 47832)).toThrow();
    expect(() => validateTunnelTarget("http://app.localhost:47832/", false, 47832)).toThrow();
    expect(() => validateTunnelTarget("https://example.com/", false, 47832)).toThrow();
    expect(() => validateTunnelTarget("https://example.com/", true, 47832)).not.toThrow();
    expect(() => validateTunnelTarget("http://169.254.169.254/latest", true, 47832)).toThrow();
    expect(() => validateTunnelTarget("http://[::ffff:169.254.169.254]/latest", true, 47832)).toThrow();
    expect(() => validateTunnelTarget("http://[fd00:ec2::254]/latest", true, 47832)).toThrow();
    expect(() => validateTunnelTarget("file:///etc/passwd", true, 47832)).toThrow();
    expect(classifyIpAddress("::ffff:7f00:1")).toBe("loopback");
    expect(classifyIpAddress("::ffff:a9fe:a9fe")).toBe("blocked");
  });

  it("HTML のルート相対パスと Location ヘッダを安全に書き換える", () => {
    const html = `<link href="/assets/app.css"><script src="/main.js"></script><a href="//cdn.example.com/a">x</a>`;
    const rewritten = rewriteTunnelHtml(html, "/tunnel/abcd");
    expect(rewritten).toContain('href="/tunnel/abcd/assets/app.css"');
    expect(rewritten).toContain('src="/tunnel/abcd/main.js"');
    expect(rewritten).toContain('href="//cdn.example.com/a"');

    expect(rewriteTunnelLocation("/app?x=1", "http://127.0.0.1:3000", "/tunnel/abcd")).toBe("/tunnel/abcd/app?x=1");
    expect(rewriteTunnelLocation("//evil.com/p", "http://127.0.0.1:3000", "/tunnel/abcd")).toBe("//evil.com/p");
    expect(rewriteTunnelLocation("http://127.0.0.1:3000.evil.com/p", "http://127.0.0.1:3000", "/tunnel/abcd"))
      .toBe("http://127.0.0.1:3000.evil.com/p");
  });

  it("ローカル dev サーバーへ中継し、CSP サンドボックス・認証ヘッダ除去・別接続からの close 拒否を守る", async () => {
      let seenCookie: string | undefined;
      let seenAuth: string | undefined;
      let seenAcceptEnc: string | undefined;
    const upstream = createServer((req, res) => {
      seenCookie = req.headers.cookie;
      seenAuth = req.headers.authorization;
      seenAcceptEnc = req.headers["accept-encoding"];
      if (req.url === "/go") {
        res.writeHead(302, { Location: "/app", "Set-Cookie": "dev=1; Path=/" });
        res.end();
        return;
      }
      if (req.url === "/icon.svg") {
        res.writeHead(200, { "Content-Type": "image/svg+xml" });
        res.end("<svg></svg>");
        return;
      }
      if (req.url === "/app.js") {
        res.writeHead(200, { "Content-Type": "application/javascript" });
        res.end("console.log(1);");
        return;
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "X-Frame-Options": "DENY" });
      res.end(`<img src="/logo.png"><h1>OK:${req.url}</h1>`);
    });
    await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve));
    const upPort = (upstream.address() as { port: number }).port;

    let proxyPort = 0;
    const registry = createTunnelProxyRegistry(() => proxyPort);
    const proxyServer = createServer((req, res) => {
      if (!registry.handleHttpRequest(req, res)) res.writeHead(404).end();
    });
    await new Promise<void>(resolve => proxyServer.listen(0, "127.0.0.1", resolve));
    proxyPort = (proxyServer.address() as { port: number }).port;

    try {
      const linesA: string[] = [];
      const linesB: string[] = [];
      const acA = new AbortController();
      const acB = new AbortController();
      const relayA = registry.createConnectionRelay({ sendLine: l => { linesA.push(l); }, signal: acA.signal });
      const relayB = registry.createConnectionRelay({ sendLine: l => { linesB.push(l); }, signal: acB.signal });

      relayA.fromBrowser(JSON.stringify({
        type: "web_tunnel_open_request", v: 2, id: "web-1", targetUrl: `http://127.0.0.1:${upPort}/hello`, routeViaHost: false,
      }));
      const opened = JSON.parse(linesA.at(-1)!) as { token: string; proxyUrl: string };

      const res = await fetch(`http://127.0.0.1:${proxyPort}${opened.proxyUrl}`, {
        headers: { Cookie: "secret=1", Authorization: "Bearer secret" },
      });
      expect(res.status).toBe(200);
      expect(seenCookie).toBeUndefined();
      expect(seenAuth).toBeUndefined();
      expect(res.headers.get("x-frame-options")).toBeNull();
      expect(res.headers.get("content-security-policy")).toContain("sandbox allow-scripts");
      expect(res.headers.get("content-security-policy")).not.toContain("allow-same-origin");
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
      const body = await res.text();
      expect(body).toContain(`src="/tunnel/${opened.token}/logo.png"`);

      // 静的アセット (.js) は Accept-Encoding を透過して圧縮転送を維持する
      const jsRes = await fetch(`http://127.0.0.1:${proxyPort}/tunnel/${opened.token}/app.js`, {
        headers: { "Accept-Encoding": "gzip, br" },
      });
      expect(jsRes.status).toBe(200);
      expect(seenAcceptEnc).toContain("gzip");

      const redir = await fetch(`http://127.0.0.1:${proxyPort}/tunnel/${opened.token}/go`, { redirect: "manual" });
      expect(redir.status).toBe(302);
      expect(redir.headers.get("location")).toBe(`/tunnel/${opened.token}/app`);
      expect(redir.headers.get("set-cookie")).toBeNull();

      // localhost ホスト名経由でも Node 24 autoSelectFamily(all:true) と IPv4 フォールバックが通り、SVG にも CSP sandbox が付くこと
      const localOpened = registry.openTunnel(`http://localhost:${upPort}/icon.svg`, false);
      const svgRes = await fetch(`http://127.0.0.1:${proxyPort}${localOpened.proxyUrl}`);
      expect(svgRes.status).toBe(200);
      expect(svgRes.headers.get("content-security-policy")).toContain("sandbox allow-scripts");
      expect(await svgRes.text()).toBe("<svg></svg>");
      registry.closeTunnel(localOpened.token);

      // 別接続 B から A のトンネルを閉じられないこと
      relayB.fromBrowser(JSON.stringify({
        type: "web_tunnel_close_request", v: 2, id: "web-2", token: opened.token,
      }));
      expect((JSON.parse(linesB.at(-1)!) as { ok: boolean }).ok).toBe(false);

      // 所有接続 A からは閉じられること
      relayA.fromBrowser(JSON.stringify({
        type: "web_tunnel_close_request", v: 2, id: "web-3", token: opened.token,
      }));
      expect((JSON.parse(linesA.at(-1)!) as { ok: boolean }).ok).toBe(true);
      const gone = await fetch(`http://127.0.0.1:${proxyPort}${opened.proxyUrl}`);
      expect(gone.status).toBe(404);
    } finally {
      await new Promise<void>(resolve => proxyServer.close(() => resolve()));
      await new Promise<void>(resolve => upstream.close(() => resolve()));
    }
  });

  it("webPreviewStore が最大6プレビュー保持・URL正規化・最小化・復元を管理する", () => {
    expect(isLoopbackUrl("http://localhost:5173")).toBe(true);
    expect(normalizeInputUrl(":5173/test")).toBe("http://127.0.0.1:5173/test");
    expect(normalizeInputUrl("localhost:3000")).toBe("http://localhost:3000");

    const store = createWebPreviewStore(() => undefined, () => 2, () => true, () => "");
    for (let i = 0; i < MAX_WEB_PREVIEWS + 2; i++) {
      store.open(`http://localhost:${5000 + i}`, "url");
    }
    expect(store.previews()).toHaveLength(MAX_WEB_PREVIEWS);
    expect(store.presented()).toBe(true);
    store.open("/Users/demo/project/preview.html", "html");
    expect(store.selected()).toMatchObject({
      kind: "html",
      phase: "ready",
      iframeUrl: expect.stringMatching(/^data:text\/html/),
    });
    store.minimize();
    expect(store.presented()).toBe(false);
    store.restore();
    expect(store.presented()).toBe(true);
    store.closeAll();
    expect(store.previews()).toHaveLength(0);
  });
});
