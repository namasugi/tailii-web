import { createSignal } from "solid-js";
import { t } from "../i18n/locale";
import type { ServeProcessInfo } from "../protocol/workspaceWire";
import type { WsClient } from "../protocol/wsClient";
import { basenameFromPath } from "../domain/hostFiles";

export const MAX_WEB_PREVIEWS = 6;
const ROUTE_STORAGE_KEY = "tailii.web.preview.routeViaHost";

export interface WebPreviewEntry {
  id: string;
  label: string;
  hasTitle?: boolean;
  target: string;
  kind: "url" | "html";
  routeViaHost: boolean;
  phase: "loading" | "ready" | "error";
  iframeUrl?: string;
  externalUrl?: string;
  previewId?: string;
  tunnelToken?: string;
  error?: string;
  reloadKey: number;
  generation: number;
}

function readRouteViaHost(): boolean {
  try {
    return localStorage.getItem(ROUTE_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function isLoopbackUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
    return h === "localhost" || h.endsWith(".localhost") || h === "127.0.0.1" || h === "::1" || h.startsWith("127.");
  } catch {
    return false;
  }
}

export function loopbackPortOf(raw: string): number | undefined {
  if (!isLoopbackUrl(raw)) return undefined;
  try {
    const u = new URL(raw);
    const port = u.port ? Number(u.port) : (u.protocol === "https:" ? 443 : 80);
    return Number.isInteger(port) && port > 0 ? port : undefined;
  } catch {
    return undefined;
  }
}

export function normalizeInputUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^(?:localhost|127\.0\.0\.1|\[::1\]|:\d+)/i.test(trimmed)) {
    return trimmed.startsWith(":") ? `http://127.0.0.1${trimmed}` : `http://${trimmed}`;
  }
  return `https://${trimmed}`;
}

export function createWebPreviewStore(
  socket: () => WsClient | undefined,
  version: () => number,
  isDemo: () => boolean,
  resolveHttpBase: () => string,
) {
  const [previews, setPreviews] = createSignal<WebPreviewEntry[]>([]);
  const [selectedId, setSelectedId] = createSignal<string>();
  const [presented, setPresented] = createSignal(false);
  const [routeViaHost, setRouteViaHostState] = createSignal<boolean>(readRouteViaHost());
  const [servers, setServers] = createSignal<ServeProcessInfo[]>([]);
  const [loadingServers, setLoadingServers] = createSignal(false);
  const [serverError, setServerError] = createSignal<string>();
  let seq = 0;
  let serverSeq = 0;

  const selected = () => previews().find(p => p.id === selectedId()) ?? previews()[0];

  function patchPreview(id: string, updater: (item: WebPreviewEntry) => WebPreviewEntry): void {
    setPreviews(list => list.map(item => item.id === id ? updater(item) : item));
  }

  function releaseHandles(previewId?: string, tunnelToken?: string): void {
    const client = socket();
    if (!client) return;
    if (tunnelToken) {
      try {
        client.send({ type: "web_tunnel_close_request", v: version(), id: client.makeId(), token: tunnelToken });
      } catch {}
    }
    if (previewId) {
      try {
        client.send({ type: "preview_close", v: version(), id: previewId });
      } catch {}
    }
  }

  function releaseEntry(entry: WebPreviewEntry): void {
    releaseHandles(entry.previewId, entry.tunnelToken);
  }

  function isCurrentGeneration(entryId: string, gen: number): boolean {
    const cur = previews().find(item => item.id === entryId);
    return !!cur && cur.generation === gen;
  }

  async function establish(entryId: string, gen: number, target: string, kind: "url" | "html", viaHost: boolean): Promise<void> {
    if (isDemo()) {
      const demoHtml = `data:text/html;charset=utf-8,${encodeURIComponent(
        `<!doctype html><html><body style="background:#141210;color:#efe9dc;font-family:sans-serif;padding:20px"><h2>${t("Tailii トンネルプレビュー (Demo)", "Tailii Tunnel Preview (Demo)")}</h2><p>${target}</p><p>${t("経路", "Route")}: ${viaHost ? t("ホスト経由", "Via host") : t("標準", "Standard")}</p></body></html>`,
      )}`;
      // 新規行を追加した直後も、読み戻さず更新関数の中で行と世代を確かめる。
      patchPreview(entryId, cur => cur.generation !== gen ? cur : {
        ...cur, phase: "ready", iframeUrl: demoHtml, externalUrl: kind === "url" ? target : undefined,
      });
      return;
    }

    const client = socket();
    if (!client) {
      patchPreview(entryId, cur => cur.generation !== gen ? cur : { ...cur, phase: "error", error: t("ホストに接続していません。", "Not connected to host.") });
      return;
    }

    let previewId: string | undefined;
    let tunnelToken: string | undefined;
    try {
      let upstreamUrl = target;
      if (kind === "html") {
        previewId = client.makeId();
        const reply = await client.request(
          { type: "preview_open", v: version(), id: previewId, target },
          15_000,
          { accept: msg => msg.type === "preview_ready" || msg.type === "preview_error" },
        );
        if (!isCurrentGeneration(entryId, gen)) {
          releaseHandles(previewId, undefined);
          return;
        }
        if (reply.type === "preview_error") {
          previewId = undefined;
          throw new Error(reply.message);
        }
        if (reply.type !== "preview_ready") {
          previewId = undefined;
          throw new Error(t("HTML プレビューを開始できませんでした。", "Could not start HTML preview."));
        }
        upstreamUrl = reply.url;
      }

      const needsTunnel = kind === "html" || viaHost || isLoopbackUrl(upstreamUrl);
      if (!needsTunnel) {
        patchPreview(entryId, cur => cur.generation !== gen ? cur : {
          ...cur, phase: "ready", iframeUrl: upstreamUrl, externalUrl: upstreamUrl, previewId,
        });
        return;
      }

      const reply = await client.request(
        {
          type: "web_tunnel_open_request",
          v: version(),
          id: client.makeId(),
          targetUrl: upstreamUrl,
          routeViaHost: viaHost || kind === "html",
        },
        15_000,
        { accept: msg => msg.type === "web_tunnel_open_response" },
      );
      if (reply.type !== "web_tunnel_open_response") throw new Error(t("トンネルを開けませんでした。", "Could not open tunnel."));
      tunnelToken = reply.token;
      if (!isCurrentGeneration(entryId, gen)) {
        releaseHandles(previewId, tunnelToken);
        return;
      }
      const base = resolveHttpBase();
      const iframeUrl = reply.proxyUrl.startsWith("http") ? reply.proxyUrl : `${base}${reply.proxyUrl}`;
      // 外部タブへのリンクは直接到達可能な非ループバック URL のみとし、制御面オリジン上のトンネルを開かない。
      const safeExternal = kind === "url" && !isLoopbackUrl(target) ? target : undefined;
      patchPreview(entryId, cur => cur.generation !== gen ? cur : {
        ...cur,
        phase: "ready",
        iframeUrl,
        externalUrl: safeExternal,
        tunnelToken,
        previewId,
        label: kind === "html" ? basenameFromPath(target) : (cur.hasTitle ? cur.label : (reply.label || cur.label)),
      });
    } catch (error) {
      releaseHandles(previewId, tunnelToken);
      if (!isCurrentGeneration(entryId, gen)) return;
      patchPreview(entryId, cur => cur.generation !== gen ? cur : {
        ...cur,
        phase: "error",
        error: error instanceof Error ? error.message : t("プレビューを開けませんでした。", "Could not open preview."),
      });
    }
  }

  function serverTitleForUrl(url: string): string | undefined {
    const port = loopbackPortOf(url);
    if (port === undefined) return undefined;
    const matched = servers().find(item => item.port === port && item.title?.trim());
    return matched?.title?.trim() || undefined;
  }

  function open(target: string, kind: "url" | "html" = "url", preferredTitle?: string): void {
    const normalized = kind === "url" ? normalizeInputUrl(target) : target.trim();
    if (!normalized) return;
    const explicitTitle = preferredTitle?.trim() || (kind === "url" ? serverTitleForUrl(normalized) : undefined);
    const viaHost = routeViaHost();
    const existing = previews().find(item => item.target === normalized && item.kind === kind);
    if (existing) {
      if (explicitTitle && existing.label !== explicitTitle) {
        patchPreview(existing.id, cur => ({ ...cur, label: explicitTitle, hasTitle: true }));
      }
      setSelectedId(existing.id);
      setPresented(true);
      if (existing.phase === "error") {
        const nextGen = existing.generation + 1;
        patchPreview(existing.id, cur => ({ ...cur, phase: "loading", error: undefined, generation: nextGen }));
        void establish(existing.id, nextGen, normalized, kind, viaHost);
      }
      return;
    }
    const id = `wp-${++seq}`;
    let label = explicitTitle || (kind === "html" ? basenameFromPath(normalized) : normalized);
    if (!explicitTitle && kind === "url") {
      try {
        const u = new URL(normalized);
        label = u.host + (u.pathname !== "/" ? u.pathname : "");
      } catch {}
    }
    const entry: WebPreviewEntry = {
      id, label, hasTitle: !!explicitTitle, target: normalized, kind, routeViaHost: viaHost, phase: "loading", reloadKey: 0, generation: 1,
    };
    const current = previews();
    const next = [...current, entry];
    const evicted: WebPreviewEntry[] = [];
    while (next.length > MAX_WEB_PREVIEWS) {
      const removed = next.shift();
      if (removed) evicted.push(removed);
    }
    setPreviews(next);
    for (const item of evicted) releaseEntry(item);
    setSelectedId(id);
    setPresented(true);
    void establish(id, entry.generation, normalized, kind, viaHost);
  }

  function reopenEntry(entry: WebPreviewEntry, viaHost: boolean): void {
    releaseEntry(entry);
    const nextGen = entry.generation + 1;
    patchPreview(entry.id, item => ({
      ...item,
      routeViaHost: viaHost,
      phase: "loading",
      iframeUrl: undefined,
      tunnelToken: undefined,
      previewId: undefined,
      error: undefined,
      reloadKey: item.reloadKey + 1,
      generation: nextGen,
    }));
    void establish(entry.id, nextGen, entry.target, entry.kind, viaHost);
  }

  function toggleRouteViaHost(): void {
    const next = !routeViaHost();
    setRouteViaHostState(next);
    try { localStorage.setItem(ROUTE_STORAGE_KEY, String(next)); } catch {}
    const cur = selected();
    if (cur) reopenEntry(cur, next);
  }

  function reconnectTunnels(): void {
    for (const item of previews()) {
      if (item.tunnelToken || item.previewId || item.phase === "error") {
        reopenEntry(item, item.routeViaHost);
      }
    }
  }

  function reloadSelected(): void {
    const cur = selected();
    if (!cur) return;
    if (cur.phase === "error") {
      reopenEntry(cur, cur.routeViaHost);
      return;
    }
    patchPreview(cur.id, item => ({ ...item, reloadKey: item.reloadKey + 1 }));
  }

  async function refreshServers(): Promise<void> {
    const reqSeq = ++serverSeq;
    setLoadingServers(true);
    setServerError(undefined);
    if (isDemo()) {
      setServers([
        { pid: 1234, port: 5173, command: "vite", cwd: "/Users/demo/project", title: "Tailii Dev" },
        { pid: 2345, port: 3000, command: "next-server", cwd: "/Users/demo/docs", title: "Docs" },
      ]);
      setLoadingServers(false);
      return;
    }
    const client = socket();
    if (!client) {
      setLoadingServers(false);
      setServerError(t("ホストに接続していません。", "Not connected to host."));
      return;
    }
    try {
      const reply = await client.request(
        { type: "serve_list_request", v: version(), id: client.makeId() },
        15_000,
        { accept: msg => msg.type === "serve_list_response" },
      );
      if (reqSeq !== serverSeq) return;
      if (reply.type === "serve_list_response") {
        setServers(reply.servers);
        const titleByPort = new Map<number, string>();
        for (const server of reply.servers) {
          const title = server.title?.trim();
          if (title) titleByPort.set(server.port, title);
        }
        if (titleByPort.size > 0) {
          setPreviews(list => list.map(entry => {
            if (entry.kind !== "url") return entry;
            const port = loopbackPortOf(entry.target);
            const title = port !== undefined ? titleByPort.get(port) : undefined;
            if (!title || entry.label === title) return entry;
            return { ...entry, label: title, hasTitle: true };
          }));
        }
      }
    } catch (error) {
      if (reqSeq !== serverSeq) return;
      setServerError(error instanceof Error ? error.message : t("サーバー一覧を取得できませんでした。", "Could not fetch server list."));
    } finally {
      if (reqSeq === serverSeq) setLoadingServers(false);
    }
  }

  async function stopServer(pid: number, port: number): Promise<void> {
    if (isDemo()) {
      setServers(list => list.filter(s => !(s.pid === pid && s.port === port)));
      return;
    }
    const client = socket();
    if (!client) return;
    try {
      const reply = await client.request(
        { type: "serve_stop_request", v: version(), id: client.makeId(), pid, port },
        10_000,
        { accept: msg => msg.type === "serve_stop_response" },
      );
      if (reply.type === "serve_stop_response" && reply.ok) {
        await refreshServers();
      } else if (reply.type === "serve_stop_response") {
        setServerError(reply.error || t("サーバーを停止できませんでした。", "Could not stop server."));
      }
    } catch (error) {
      setServerError(error instanceof Error ? error.message : t("サーバーを停止できませんでした。", "Could not stop server."));
    }
  }

  function openServerPanel(): void {
    setPresented(true);
    void refreshServers();
  }

  function step(delta: number): void {
    const list = previews();
    if (list.length <= 1) return;
    const idx = list.findIndex(item => item.id === selectedId());
    const next = list[idx + delta];
    if (next) setSelectedId(next.id);
  }

  function minimize(): void {
    setPresented(false);
  }

  function restore(): void {
    setPresented(true);
  }

  function closePreview(id: string): void {
    const current = previews();
    const target = current.find(item => item.id === id);
    const next = current.filter(item => item.id !== id);
    setPreviews(next);
    if (target) releaseEntry(target);
    if (!next.length) {
      setSelectedId(undefined);
      setPresented(false);
    } else if (selectedId() === id) {
      setSelectedId(next.at(-1)?.id);
    }
  }

  function closeAll(): void {
    const current = previews();
    setPreviews([]);
    setSelectedId(undefined);
    setPresented(false);
    for (const item of current) releaseEntry(item);
  }

  return {
    previews, selectedId, selected, presented, routeViaHost,
    servers, loadingServers, serverError,
    open, openServerPanel, select: setSelectedId, step, toggleRouteViaHost, reloadSelected,
    reconnectTunnels, refreshServers, stopServer, minimize, restore, closePreview, closeAll,
  };
}

export type WebPreviewStore = ReturnType<typeof createWebPreviewStore>;
