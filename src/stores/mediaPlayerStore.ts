import { createSignal } from "solid-js";
import { t } from "../i18n/locale";
import type { WsClient } from "../protocol/wsClient";
import { basenameFromPath, classifyFileName, joinHostPath, parentDirPath } from "../domain/hostFiles";
import { fetchHostFileBlob } from "./imagePreviewStore";

export type MediaRepeatMode = "off" | "all" | "one";
export type MediaPlayerMode = "closed" | "expanded" | "pip" | "mini" | "tucked";

export interface MediaTrack {
  path: string;
  name: string;
  kind: "video" | "audio";
}

const REPEAT_KEY = "tailii.web.media.repeat";

function readRepeat(): MediaRepeatMode {
  try {
    const val = localStorage.getItem(REPEAT_KEY);
    if (val === "off" || val === "all" || val === "one") return val;
  } catch {}
  return "off";
}

export function formatMediaTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const whole = Math.floor(seconds);
  const h = Math.floor(whole / 3600);
  const m = Math.floor((whole % 3600) / 60);
  const s = whole % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function createMediaPlayerStore(
  socket: () => WsClient | undefined,
  version: () => number,
  isDemo: () => boolean,
  resolveHttpBase: () => string,
) {
  const [mode, setMode] = createSignal<MediaPlayerMode>("closed");
  const [playlist, setPlaylist] = createSignal<MediaTrack[]>([]);
  const [index, setIndex] = createSignal(0);
  const [repeat, setRepeat] = createSignal<MediaRepeatMode>(readRepeat());
  const [srcUrl, setSrcUrl] = createSignal<string>();
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<string>();
  const [playing, setPlaying] = createSignal(false);
  const [currentTime, setCurrentTime] = createSignal(0);
  const [duration, setDuration] = createSignal(0);
  const [muted, setMuted] = createSignal(false);
  const [volume, setVolume] = createSignal(1);
  const [rate, setRate] = createSignal(1);
  const [showPlaylist, setShowPlaylist] = createSignal(false);
  let loadController: AbortController | undefined;
  let blobUrl: string | undefined;
  let loadSeq = 0;
  let playlistSeq = 0;

  const currentTrack = () => playlist()[index()];

  function revokeBlob(): void {
    if (blobUrl) {
      URL.revokeObjectURL(blobUrl);
      blobUrl = undefined;
    }
  }

  async function resolveTrackSource(track: MediaTrack): Promise<void> {
    loadController?.abort();
    const controller = new AbortController();
    loadController = controller;
    const seq = ++loadSeq;
    setLoading(true);
    setError(undefined);
    setCurrentTime(0);
    setDuration(0);
    setSrcUrl(undefined);
    revokeBlob();

    if (isDemo()) {
      setSrcUrl(undefined);
      setLoading(false);
      setError(t("ホスト未接続", "Host not connected"));
      return;
    }
    const client = socket();
    if (!client) {
      setLoading(false);
      setError(t("ホストに接続していません。", "Not connected to host."));
      return;
    }

    try {
      const reply = await client.request(
        { type: "web_media_token_request", v: version(), id: client.makeId(), path: track.path },
        10_000,
        { accept: msg => msg.type === "web_media_token_response" },
      );
      if (controller.signal.aborted || seq !== loadSeq) return;
      if (reply.type === "web_media_token_response") {
        const base = resolveHttpBase();
        const url = reply.url.startsWith("http") ? reply.url : `${base}${reply.url}`;
        setSrcUrl(url);
        setLoading(false);
        return;
      }
    } catch {
      // 古いサーバー等では file_fetch_request へフォールバックする。
    }

    if (controller.signal.aborted || seq !== loadSeq) return;
    try {
      const { blob } = await fetchHostFileBlob(client, version(), track.path, undefined, controller.signal);
      if (controller.signal.aborted || seq !== loadSeq) return;
      blobUrl = URL.createObjectURL(blob);
      setSrcUrl(blobUrl);
      setLoading(false);
    } catch (err) {
      if (controller.signal.aborted || seq !== loadSeq) return;
      setLoading(false);
      setError(err instanceof Error ? err.message : t("メディアを読み込めませんでした。", "Could not load media."));
    }
  }

  async function populateSiblingPlaylist(path: string, seq: number): Promise<void> {
    if (isDemo()) return;
    const client = socket();
    if (!client) return;
    const dir = parentDirPath(path);
    try {
      const reply = await client.request(
        { type: "file_list_request", v: version(), id: client.makeId(), path: dir },
        10_000,
        { accept: msg => msg.type === "file_list_response" },
      );
      if (seq !== playlistSeq || reply.type !== "file_list_response") return;
      const tracks: MediaTrack[] = reply.entries
        .filter(e => e.kind === "file")
        .flatMap(e => {
          const cat = classifyFileName(e.name);
          return cat === "video" || cat === "audio"
            ? [{ path: joinHostPath(dir, e.name), name: e.name, kind: cat as "video" | "audio" }]
            : [];
        })
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      const cur = currentTrack();
      if (!cur || !tracks.some(t => t.path === cur.path)) return;
      const newIdx = tracks.findIndex(t => t.path === cur.path);
      setPlaylist(tracks);
      setIndex(Math.max(0, newIdx));
    } catch { /* プレイリスト補完は任意 */ }
  }

  function open(path: string, providedPlaylist?: MediaTrack[]): void {
    const seq = ++playlistSeq;
    const cat = classifyFileName(path);
    const kind: "video" | "audio" = cat === "audio" ? "audio" : "video";
    const list = providedPlaylist && providedPlaylist.length > 0
      ? providedPlaylist
      : [{ path, name: basenameFromPath(path), kind }];
    const idx = Math.max(0, list.findIndex(item => item.path === path));
    setPlaylist(list);
    setIndex(idx);
    setMode("expanded");
    setShowPlaylist(list.length > 1);
    const target = list[idx]!;
    void resolveTrackSource(target);
    if (!providedPlaylist || providedPlaylist.length <= 1) {
      void populateSiblingPlaylist(path, seq);
    }
  }

  function selectTrack(nextIndex: number): void {
    const list = playlist();
    if (nextIndex < 0 || nextIndex >= list.length) return;
    const nextTrack = list[nextIndex]!;
    setIndex(nextIndex);
    if (mode() === "pip" && nextTrack.kind === "audio") setMode("mini");
    void resolveTrackSource(nextTrack);
  }

  function stepTrack(delta: number): boolean {
    const list = playlist();
    if (!list.length) return false;
    const next = index() + delta;
    if (next >= 0 && next < list.length) {
      selectTrack(next);
      return true;
    }
    if (repeat() === "all" && list.length > 1) {
      const wrapped = (next + list.length) % list.length;
      selectTrack(wrapped);
      return true;
    }
    return false;
  }

  function handleTrackEnded(): boolean {
    if (repeat() === "one") return true;
    return stepTrack(1);
  }

  function cycleRepeat(): void {
    const next: MediaRepeatMode = repeat() === "off" ? "all" : repeat() === "all" ? "one" : "off";
    setRepeat(next);
    try { localStorage.setItem(REPEAT_KEY, next); } catch {}
  }

  function minimizeToMini(): void {
    const cur = currentTrack();
    if (!cur) return;
    setMode(cur.kind === "video" ? "pip" : "mini");
  }

  function tuck(): void {
    if (mode() !== "closed") setMode("tucked");
  }

  function expand(): void {
    if (playlist().length) setMode("expanded");
  }

  function close(): void {
    playlistSeq++;
    loadController?.abort();
    loadController = undefined;
    revokeBlob();
    setMode("closed");
    setPlaylist([]);
    setIndex(0);
    setSrcUrl(undefined);
    setPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setError(undefined);
  }

  return {
    mode, setMode, playlist, index, currentTrack, repeat, cycleRepeat,
    srcUrl, loading, error, playing, setPlaying, currentTime, setCurrentTime,
    duration, setDuration, muted, setMuted, volume, setVolume, rate, setRate,
    showPlaylist, setShowPlaylist,
    open, selectTrack, stepTrack, handleTrackEnded, minimizeToMini, tuck, expand, close,
  };
}

export type MediaPlayerStore = ReturnType<typeof createMediaPlayerStore>;
