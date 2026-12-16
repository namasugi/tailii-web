import { createEffect, createSignal, onCleanup } from "solid-js";
import { For, Portal, Show } from "@solidjs/web";
import { t } from "../i18n/locale";
import { formatMediaTime, type MediaPlayerStore } from "../stores/mediaPlayerStore";
import { ApiIcon } from "./ApiIcon";
import { registerTopLayerDialog, topSheetElement, unregisterTopLayerDialog } from "./Sheet";
import { UiIcon, WaveMeter } from "./UiIcon";
import "./mediaPlayer.css";

export { createMediaPlayerStore } from "../stores/mediaPlayerStore";

export interface MediaPlayerOverlayProps {
  store: MediaPlayerStore;
  onTuck: () => void;
}

const RATES = [0.75, 1, 1.25, 1.5, 2] as const;

function clearMediaSession(): void {
  if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
  try {
    navigator.mediaSession.metadata = null;
    for (const action of ["play", "pause", "previoustrack", "nexttrack"] as const) {
      navigator.mediaSession.setActionHandler(action, null);
    }
  } catch {}
}

function PipVideoSlot(props: {
  onAttach: (el: HTMLDivElement) => void;
  onDetach: () => void;
  onTap: () => void;
}) {
  onCleanup(() => props.onDetach());
  return <div class="media-pip-video-slot" ref={props.onAttach} onClick={props.onTap} />;
}

export function MediaPlayerOverlay(props: MediaPlayerOverlayProps) {
  const [dialog, setDialog] = createSignal<HTMLDialogElement>();
  let videoEl: HTMLVideoElement | undefined;
  let audioEl: HTMLAudioElement | undefined;
  let expandedVideoSlot: HTMLDivElement | undefined;
  let pipVideoSlot: HTMLDivElement | undefined;
  const [pipPos, setPipPos] = createSignal({ x: 12, y: 76 });
  let pipDrag: {
    id: number;
    el: HTMLElement;
    sx: number;
    sy: number;
    ox: number;
    oy: number;
    maxX: number;
    maxY: number;
    cx: number;
    cy: number;
    moved: boolean;
  } | undefined;
  let pipRaf: number | undefined;
  let suppressPipClick = false;

  const track = () => props.store.currentTrack();
  const mode = () => props.store.mode();
  const isVideo = () => track()?.kind === "video";
  const portalHost = () => topSheetElement() ?? (typeof document !== "undefined" ? document.body : undefined);

  function mountNodeInto(node: HTMLElement, target: HTMLElement): void {
    if (node.parentElement === target) return;
    const wasPlaying = node instanceof HTMLMediaElement && !node.paused;
    const movable = target as HTMLElement & { moveBefore?: (child: Node, before: Node | null) => void };
    if (typeof movable.moveBefore === "function") {
      try {
        movable.moveBefore(node, null);
      } catch {
        target.append(node);
      }
    } else {
      target.append(node);
    }
    if (wasPlaying && node instanceof HTMLMediaElement && node.paused) {
      void node.play().catch(() => {});
    }
  }

  function activeMedia(): HTMLMediaElement | undefined {
    return isVideo() ? videoEl : audioEl;
  }

  function applyMediaProps(el: HTMLMediaElement | undefined): void {
    if (!el) return;
    el.playbackRate = props.store.rate();
    el.muted = props.store.muted();
    el.volume = props.store.volume();
  }

  function togglePlay(): void {
    const el = activeMedia();
    if (!el) return;
    if (el.paused) void el.play().catch(() => {});
    else el.pause();
  }

  function seekBy(delta: number): void {
    const el = activeMedia();
    if (!el) return;
    const next = Math.max(0, Math.min(el.duration || 0, el.currentTime + delta));
    el.currentTime = next;
    props.store.setCurrentTime(next);
  }

  function seekTo(value: number): void {
    const el = activeMedia();
    if (!el) return;
    el.currentTime = value;
    props.store.setCurrentTime(value);
  }

  createEffect(() => ({ expanded: mode() === "expanded", el: dialog() }), ({ expanded, el }) => {
    if (!el || !el.isConnected) return;
    if (expanded) {
      if (!el.open) el.showModal();
      registerTopLayerDialog(el);
      return () => unregisterTopLayerDialog(el);
    } else if (el.open) {
      unregisterTopLayerDialog(el);
      el.close();
    }
  });

  createEffect(() => ({ m: mode(), v: isVideo(), host: portalHost() }), ({ m, v }) => {
    if (!v || !videoEl) return;
    const target = m === "pip" ? pipVideoSlot : expandedVideoSlot;
    if (target) mountNodeInto(videoEl, target);
  });

  createEffect(() => ({ rate: props.store.rate(), muted: props.store.muted(), volume: props.store.volume() }), () => {
    applyMediaProps(activeMedia());
  });

  createEffect(() => props.store.srcUrl(), (url) => {
    const el = activeMedia();
    if (!el || !url) return;
    el.load();
    applyMediaProps(el);
    void el.play().catch(() => {});
  });

  createEffect(() => mode() === "closed" ? undefined : track()?.name, (title) => {
    if (!title) {
      clearMediaSession();
      return;
    }
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({ title, artist: "Tailii" });
      navigator.mediaSession.setActionHandler("play", () => { void activeMedia()?.play().catch(() => {}); });
      navigator.mediaSession.setActionHandler("pause", () => { activeMedia()?.pause(); });
      navigator.mediaSession.setActionHandler("previoustrack", () => { props.store.stepTrack(-1); });
      navigator.mediaSession.setActionHandler("nexttrack", () => { props.store.stepTrack(1); });
    } catch {}
  });

  onCleanup(() => {
    if (pipRaf !== undefined) cancelAnimationFrame(pipRaf);
    const el = dialog();
    if (el?.open) el.close();
    activeMedia()?.pause();
    clearMediaSession();
  });

  function bindMediaEvents() {
    return {
      onPlay: () => props.store.setPlaying(true),
      onPause: () => props.store.setPlaying(false),
      onTimeUpdate: (e: Event) => props.store.setCurrentTime((e.currentTarget as HTMLMediaElement).currentTime),
      onLoadedMetadata: (e: Event) => {
        const el = e.currentTarget as HTMLMediaElement;
        props.store.setDuration(el.duration || 0);
        applyMediaProps(el);
      },
      onCanPlay: (e: Event) => applyMediaProps(e.currentTarget as HTMLMediaElement),
      onEnded: () => {
        if (props.store.repeat() === "one") {
          const el = activeMedia();
          if (el) { el.currentTime = 0; void el.play().catch(() => {}); }
        } else {
          props.store.handleTrackEnded();
        }
      },
    };
  }

  return (
    <Show when={mode() !== "closed" && track()}>
      {current => (
        <>
          <Portal>
            <dialog
              ref={setDialog}
              class="media-host"
              aria-label={current().name}
              data-mode={mode()}
              data-kind={current().kind}
              onCancel={event => {
                event.preventDefault();
                props.store.minimizeToMini();
              }}
            >
              <div class="media-stage">
                <Show when={mode() === "expanded"}>
                  <header class="media-header">
                    <button type="button" class="icon-button" aria-label={t("ミニプレイヤー", "Mini player")} title={t("ミニプレイヤー", "Mini player")}
                      onClick={() => props.store.minimizeToMini()}>
                      <ApiIcon name="chevron-down" size={20} />
                    </button>
                    <div class="media-title-box">
                      <h2>{current().name}</h2>
                      <Show when={props.store.playlist().length > 1}>
                        <small class="mono muted">{props.store.index() + 1}/{props.store.playlist().length}</small>
                      </Show>
                    </div>
                    <div class="media-header-actions">
                      <button type="button" class="icon-button" aria-label={t("端に格納", "Tuck to edge")} title={t("端に格納", "Tuck to edge")}
                        onClick={() => props.onTuck()}>
                        <UiIcon name="tuck-right" size={18} />
                      </button>
                      <button type="button" class="icon-button" aria-label={t("閉じる", "Close")} title={t("閉じる", "Close")}
                        onClick={() => props.store.close()}>
                        <ApiIcon name="x" size={18} />
                      </button>
                    </div>
                  </header>
                </Show>

                <div class="media-viewport" ref={expandedVideoSlot}>
                  <Show when={current().kind === "video"} fallback={
                    <>
                      <audio ref={audioEl} src={props.store.srcUrl()} preload="metadata" {...bindMediaEvents()} />
                      <Show when={mode() === "expanded"}>
                        <div class="media-audio-art" data-playing={props.store.playing() ? "true" : undefined}>
                          <div class="media-audio-seal">
                            <WaveMeter active={props.store.playing()} class="media-audio-wave" />
                          </div>
                          <p class="mono media-audio-name">{current().name}</p>
                        </div>
                      </Show>
                    </>
                  }>
                    <video
                      ref={videoEl}
                      src={props.store.srcUrl()}
                      playsinline
                      preload="metadata"
                      class="media-video"
                      {...bindMediaEvents()}
                    />
                  </Show>
                </div>

                <Show when={props.store.error() && mode() === "expanded"}>
                  {err => <p class="error-message media-error" role="alert">{err()}</p>}
                </Show>

                <Show when={mode() === "expanded"}>
                  <div class="media-controls">
                    <div class="media-seek-row">
                      <span class="mono">{formatMediaTime(props.store.currentTime())}</span>
                      <input
                        type="range"
                        min={0}
                        max={props.store.duration() || 1}
                        step={0.1}
                        value={props.store.currentTime()}
                        aria-label={t("再生位置", "Playback position")}
                        onInput={e => seekTo(Number(e.currentTarget.value))}
                      />
                      <span class="mono">{formatMediaTime(props.store.duration())}</span>
                    </div>
                    <div class="media-transport">
                      <button type="button" class="icon-button media-ctrl-btn" aria-label={t("前のファイル", "Previous file")}
                        onClick={() => props.store.stepTrack(-1)}>
                        <ApiIcon name="player-skip-back-filled" size={20} />
                      </button>
                      <button type="button" class="icon-button media-ctrl-btn" aria-label={t("15秒戻す", "Rewind 15s")}
                        onClick={() => seekBy(-15)}>
                        <UiIcon name="rewind-15" size={22} />
                      </button>
                      <button type="button" class="media-play-main" aria-label={props.store.playing() ? t("一時停止", "Pause") : t("再生", "Play")}
                        onClick={togglePlay}>
                        <Show when={props.store.playing()} fallback={<ApiIcon name="player-play-filled" size={22} />}>
                          <UiIcon name="pause" size={22} />
                        </Show>
                      </button>
                      <button type="button" class="icon-button media-ctrl-btn" aria-label={t("15秒進める", "Forward 15s")}
                        onClick={() => seekBy(15)}>
                        <UiIcon name="forward-15" size={22} />
                      </button>
                      <button type="button" class="icon-button media-ctrl-btn" aria-label={t("次のファイル", "Next file")}
                        onClick={() => props.store.stepTrack(1)}>
                        <ApiIcon name="player-skip-forward-filled" size={20} />
                      </button>
                    </div>
                    <div class="media-extras">
                      <button type="button" class="media-extra-btn mono" aria-label={t("再生速度", "Playback speed")}
                        data-active={props.store.rate() !== 1 ? "true" : undefined}
                        onClick={() => {
                          const idx = RATES.indexOf(props.store.rate() as typeof RATES[number]);
                          props.store.setRate(RATES[(idx + 1) % RATES.length]!);
                        }}>{props.store.rate()}×</button>
                      <button type="button" class="media-extra-btn" aria-label={t("リピート切替", "Toggle repeat")}
                        data-active={props.store.repeat() !== "off" ? "true" : undefined}
                        onClick={() => props.store.cycleRepeat()}>
                        <UiIcon name={props.store.repeat() === "one" ? "repeat-one" : "repeat"} size={17} />
                      </button>
                      <button type="button" class="media-extra-btn" aria-label={props.store.muted() ? t("消音解除", "Unmute") : t("消音", "Mute")}
                        data-active={props.store.muted() ? "true" : undefined}
                        onClick={() => props.store.setMuted(!props.store.muted())}>
                        <UiIcon name={props.store.muted() ? "volume-mute" : "volume"} size={17} />
                      </button>
                      <Show when={current().kind === "video"}>
                        <button type="button" class="media-extra-btn" aria-label={t("ピクチャインピクチャ", "Picture-in-Picture")} title="PiP"
                          onClick={() => props.store.setMode("pip")}>
                          <UiIcon name="pip" size={17} />
                        </button>
                      </Show>
                      <button type="button" class="media-extra-btn" aria-label={t("ミニバー", "Mini bar")} title={t("ミニバー", "Mini bar")}
                        onClick={() => props.store.setMode("mini")}>
                        <UiIcon name="mini-bar" size={17} />
                      </button>
                      <Show when={props.store.playlist().length > 1}>
                        <button type="button" class="media-extra-btn" aria-label={t("プレイリスト", "Playlist")}
                          data-active={props.store.showPlaylist() ? "true" : undefined}
                          onClick={() => props.store.setShowPlaylist(!props.store.showPlaylist())}>
                          <UiIcon name="list" size={17} />
                          <span class="mono media-extra-count">{props.store.playlist().length}</span>
                        </button>
                      </Show>
                    </div>
                  </div>

                  <Show when={props.store.showPlaylist()}>
                    <ul class="media-playlist" aria-label={t("プレイリスト", "Playlist")}>
                      <For each={props.store.playlist()}>{(item, idx) => (
                        <li data-active={idx() === props.store.index() ? "true" : undefined}>
                          <button type="button" onClick={() => props.store.selectTrack(idx())}>
                            <span class="media-pl-icon">
                              <Show when={idx() === props.store.index() && props.store.playing()} fallback={
                                <UiIcon name={item.kind === "video" ? "video" : "audio"} size={15} />
                              }>
                                <WaveMeter active={true} />
                              </Show>
                            </span>
                            <span>{item.name}</span>
                          </button>
                        </li>
                      )}</For>
                    </ul>
                  </Show>
                </Show>
              </div>
            </dialog>
          </Portal>

          {/* ミニバー／PiP コントロールは最前面の <dialog>（または body）内へマウントし、シート上でも操作可能にする */}
          <Show when={(mode() === "mini" || mode() === "pip") && portalHost()}>
            {host => (
              <Portal mount={host()}>
                <Show when={mode() === "pip"} fallback={
                  <div class="media-floating-mini" data-sheet-no-swipe="">
                    <div class="media-mini-bar">
                      <button type="button" class="media-mini-title" onClick={() => props.store.expand()} aria-label={t("プレイヤーを展開", "Expand player")}>
                        <span class="media-mini-glyph" data-playing={props.store.playing() ? "true" : undefined}>
                          <Show when={props.store.playing()} fallback={
                            <UiIcon name={current().kind === "video" ? "video" : "audio"} size={15} />
                          }>
                            <WaveMeter active={true} />
                          </Show>
                        </span>
                        <span class="media-mini-name">{current().name}</span>
                        <small class="mono muted">{formatMediaTime(props.store.currentTime())}/{formatMediaTime(props.store.duration())}</small>
                      </button>
                      <div class="media-mini-actions">
                        <button type="button" aria-label={t("前へ", "Previous")} onClick={() => props.store.stepTrack(-1)}>
                          <ApiIcon name="player-skip-back-filled" size={16} />
                        </button>
                        <button type="button" class="media-mini-play" aria-label={props.store.playing() ? t("一時停止", "Pause") : t("再生", "Play")} onClick={togglePlay}>
                          <Show when={props.store.playing()} fallback={<ApiIcon name="player-play-filled" size={16} />}>
                            <UiIcon name="pause" size={16} />
                          </Show>
                        </button>
                        <button type="button" aria-label={t("次へ", "Next")} onClick={() => props.store.stepTrack(1)}>
                          <ApiIcon name="player-skip-forward-filled" size={16} />
                        </button>
                        <Show when={current().kind === "video"}>
                          <button type="button" aria-label="PiP" onClick={() => props.store.setMode("pip")}>
                            <UiIcon name="pip" size={16} />
                          </button>
                        </Show>
                        <button type="button" aria-label={t("端に格納", "Tuck to edge")} onClick={() => props.onTuck()}>
                          <UiIcon name="tuck-right" size={16} />
                        </button>
                        <button type="button" aria-label={t("閉じる", "Close")} onClick={() => props.store.close()}>
                          <ApiIcon name="x" size={15} />
                        </button>
                      </div>
                    </div>
                  </div>
                }>
                  <div
                    class="media-floating-pip"
                    data-sheet-no-swipe=""
                    style={{ transform: `translate3d(${pipPos().x}px, ${pipPos().y}px, 0)` }}
                    onPointerDown={event => {
                      if (event.button !== 0) return;
                      if ((event.target as Element | null)?.closest("button")) return;
                      const el = event.currentTarget as HTMLElement;
                      suppressPipClick = false;
                      try { el.setPointerCapture(event.pointerId); } catch {}
                      pipDrag = {
                        id: event.pointerId,
                        el,
                        sx: event.clientX,
                        sy: event.clientY,
                        ox: pipPos().x,
                        oy: pipPos().y,
                        maxX: Math.max(8, window.innerWidth - 248),
                        maxY: Math.max(8, window.innerHeight - 190),
                        cx: pipPos().x,
                        cy: pipPos().y,
                        moved: false,
                      };
                    }}
                    onPointerMove={event => {
                      if (!pipDrag || pipDrag.id !== event.pointerId) return;
                      const dx = event.clientX - pipDrag.sx;
                      const dy = event.clientY - pipDrag.sy;
                      if (!pipDrag.moved && Math.hypot(dx, dy) <= 6) return;
                      pipDrag.moved = true;
                      pipDrag.cx = Math.max(8, Math.min(pipDrag.maxX, pipDrag.ox + dx));
                      pipDrag.cy = Math.max(8, Math.min(pipDrag.maxY, pipDrag.oy + dy));
                      if (pipRaf === undefined) {
                        pipRaf = requestAnimationFrame(() => {
                          pipRaf = undefined;
                          if (pipDrag?.el.isConnected) {
                            pipDrag.el.style.transform = `translate3d(${pipDrag.cx}px, ${pipDrag.cy}px, 0)`;
                          }
                        });
                      }
                    }}
                    onPointerUp={event => {
                      if (pipDrag?.id !== event.pointerId) return;
                      if (pipRaf !== undefined) {
                        cancelAnimationFrame(pipRaf);
                        pipRaf = undefined;
                      }
                      const { el, ox, oy, cx, cy, moved } = pipDrag;
                      pipDrag = undefined;
                      const finalX = moved ? cx : ox;
                      const finalY = moved ? cy : oy;
                      el.style.transform = `translate3d(${finalX}px, ${finalY}px, 0)`;
                      if (moved) {
                        suppressPipClick = true;
                        setPipPos({ x: finalX, y: finalY });
                      }
                    }}
                    onPointerCancel={() => {
                      if (pipRaf !== undefined) {
                        cancelAnimationFrame(pipRaf);
                        pipRaf = undefined;
                      }
                      if (pipDrag) {
                        pipDrag.el.style.transform = `translate3d(${pipDrag.ox}px, ${pipDrag.oy}px, 0)`;
                      }
                      pipDrag = undefined;
                    }}
                    onLostPointerCapture={() => {
                      if (pipRaf !== undefined) {
                        cancelAnimationFrame(pipRaf);
                        pipRaf = undefined;
                      }
                      if (pipDrag) {
                        pipDrag.el.style.transform = `translate3d(${pipDrag.ox}px, ${pipDrag.oy}px, 0)`;
                      }
                      pipDrag = undefined;
                    }}
                  >
                    <PipVideoSlot
                      onAttach={el => {
                        pipVideoSlot = el;
                        if (videoEl && mode() === "pip" && isVideo()) mountNodeInto(videoEl, el);
                      }}
                      onDetach={() => {
                        if (videoEl && expandedVideoSlot && videoEl.parentElement === pipVideoSlot) {
                          mountNodeInto(videoEl, expandedVideoSlot);
                        }
                      }}
                      onTap={() => {
                        if (suppressPipClick) { suppressPipClick = false; return; }
                        props.store.expand();
                      }}
                    />
                    <div class="media-pip-controls">
                      <button type="button" aria-label={t("前の曲", "Previous track")} onClick={() => props.store.stepTrack(-1)}>
                        <ApiIcon name="player-skip-back-filled" size={14} />
                      </button>
                      <button type="button" aria-label={props.store.playing() ? t("一時停止", "Pause") : t("再生", "Play")} onClick={togglePlay}>
                        <Show when={props.store.playing()} fallback={<ApiIcon name="player-play-filled" size={14} />}>
                          <UiIcon name="pause" size={14} />
                        </Show>
                      </button>
                      <button type="button" aria-label={t("次の曲", "Next track")} onClick={() => props.store.stepTrack(1)}>
                        <ApiIcon name="player-skip-forward-filled" size={14} />
                      </button>
                      <button type="button" aria-label={t("ミニバー", "Mini bar")} onClick={() => props.store.setMode("mini")}>
                        <UiIcon name="mini-bar" size={14} />
                      </button>
                      <button type="button" aria-label={t("拡大", "Expand")} onClick={() => props.store.expand()}>
                        <UiIcon name="expand" size={14} />
                      </button>
                      <button type="button" aria-label={t("閉じる", "Close")} onClick={() => props.store.close()}>
                        <ApiIcon name="x" size={14} />
                      </button>
                    </div>
                  </div>
                </Show>
              </Portal>
            )}
          </Show>
        </>
      )}
    </Show>
  );
}
