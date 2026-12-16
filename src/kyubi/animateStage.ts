import type { KyubiTailSlot } from "../domain/sessionFilters";
import { mouthAt, mouthBeats } from "./characterReaction";
import { createTailRenderer, type TailLeapCue, type TailSwingPlan } from "./drawTails";
import { createSideWalk, sideTailLayout, type WalkPose } from "./sideWalk";
import { standingFloorRatio, walkSprite } from "./walkSprite";
import type { KyubiRig } from "./kyubi-rig.mjs";
import {
  characterLayout, characterState, lookTowards, stagePoint, stageHeight, stageViewport, standingHipY, standingTailPositions, stanceLayout,
  type StagePending, type StagePoint, type StageViewport, type Stance, type TailPosition,
} from "./stageLayout";
import { leapDurationSeconds, pinFlickDurationSeconds, revealSwayDurationSeconds } from "./tailGeometry";

export const kyubiAssetBase = `${import.meta.env.BASE_URL}kyubi/`;
/** ためを保つ時間（秒）。会話を閉じる途中で開く動きを戻したとき、ここから先（ほどく部分）だけを見せる。 */
const braceHoldSeconds = .45;
const walkSpriteLeadMs = 15_000;

/** 尻尾を一周させる指定。 */
export interface TailSwingRun {
  /** 1 で開く向き（0 → 1）、-1 で閉じる向き（1 → 0）。 */
  direction: 1 | -1;
  /** 振り始めにどれだけ逆へ引いてあるか。開くときは orbitWind、閉じるときは 0。 */
  wind: number;
  /** 一周にかける時間（ミリ秒）。 */
  duration: number;
  /** 九尾や会話の画面より前へ出た部分を描く先。会話の画面より上の層に置いた canvas。 */
  canvas: HTMLCanvasElement;
  onEnd: () => void;
}

export interface TailPinCue {
  key: string;
}

export interface StageVoiceCue {
  seq: number;
  text: string;
  hasAudio: boolean;
}

interface StageInput {
  stance: Stance;
  slots: readonly KyubiTailSlot[];
  positions: readonly TailPosition[];
  attention: string | undefined;
  keyboardTail?: string;
  poseFocused?: boolean;
  pending?: StagePending;
  pinCue?: TailPinCue;
  voiceCue?: StageVoiceCue;
}

export interface StageView {
  pose?: WalkPose;
  positions: readonly TailPosition[];
  focus?: { key: string; point: StagePoint };
}

export function animateStage(
  tails: HTMLCanvasElement,
  character: HTMLCanvasElement,
  showTails: (drawn: boolean) => void,
  showCharacter: (drawn: boolean) => void,
  isUncovered = () => true,
  showView?: (view: StageView) => void,
  floor?: HTMLElement,
  voiceAmplitude?: () => number,
  requestWalkSprite?: () => void,
  ensurePoseImage?: (stance: Stance) => void,
) {
  const tailContext = tails.getContext("2d");
  const tailRenderer = tailContext ? createTailRenderer(tailContext) : undefined;
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  let reduced = motion.matches;
  let disposed = false;
  let inView = typeof IntersectionObserver === "undefined";
  let rig: KyubiRig | undefined;
  let loading = false;
  const failed = new Map<string, "mount" | "draw">();
  let drawFailed = false;
  let contextLost = false;
  let contextGeneration = 0;
  let live = false;
  let frameId: number | undefined;
  let state: StageInput | undefined;
  let layout: ReturnType<typeof characterLayout> | undefined;
  let viewport: StageViewport;
  let standingScale = 0;
  let standingHipToFloor = 0;
  let walkDistance = 0;
  let adjustedPositions: readonly TailPosition[] = [];
  let pointer: StagePoint | undefined;
  let interactionMs = 0;
  let pinReaction: { key: string; startedAt?: number } | undefined;
  let leapReaction: { key: string; kind: "brace" | "land"; startedAt?: number } | undefined;
  let swingRun: (TailSwingRun & {
    key: string; progress: number; from: number; startedAt?: number; context: CanvasRenderingContext2D | null;
  }) | undefined;
  let revealSway: { dragging: boolean; seconds: number } | undefined;
  let queuedVoiceText: string | undefined;
  let lastVoiceCueSeq: number | undefined;
  let smoothedVoiceMouth = 0;
  let speech: { start: number; beats: ReturnType<typeof mouthBeats> } | undefined;
  let dirty = true;
  let lastFrame: number | undefined;
  let elapsed = 0;
  const walk = createSideWalk();
  let walkImage: "idle" | "loading" | "ready" | "failed" = "idle";
  let walkTimer: { id: ReturnType<typeof setTimeout>; started: number; counting: boolean } | undefined;
  let view: StageView | undefined;

  const active = () => !disposed && inView && !document.hidden;
  const rigKey = () => `${state?.stance}:${reduced}`;
  const canDrawRig = () => !!rig && !contextLost;
  const canWalk = () => state?.stance === "stand" && !reduced && walkImage !== "failed";
  const canAnimate = () => canDrawRig() || !!(tailRenderer && state?.slots.length)
    || (walkImage === "ready" && canWalk() && isUncovered());

  function display(next: StageView) {
    if (!next.pose && !view?.pose && next.positions === view?.positions && next.focus === view?.focus) return;
    view = next;
    showView?.(next);
  }

  function resetWalk() {
    walk.reset();
    if (view?.pose) display({ positions: adjustedPositions });
  }

  function setLive(drawn: boolean) {
    if (live === drawn) return;
    live = drawn;
    showCharacter(drawn);
  }

  function releaseRig() {
    rig?.dispose();
    rig = undefined;
    drawFailed = false;
  }

  function clearInteraction() {
    pointer = undefined;
    interactionMs = 0;
    pinReaction = undefined;
    leapReaction = undefined;
    endSwing(false);
    revealSway = undefined;
    speech = undefined;
    queuedVoiceText = undefined;
    smoothedVoiceMouth = 0;
  }

  function pause() {
    if (frameId !== undefined) cancelAnimationFrame(frameId);
    frameId = undefined;
    lastFrame = undefined;
    stopWalkTimer();
  }

  function draw(now: number) {
    frameId = undefined;
    if (!active() || !state) return;
    const delta = lastFrame === undefined ? 0 : Math.min(50, Math.max(0, now - lastFrame));
    elapsed += delta;
    interactionMs = Math.max(0, interactionMs - delta);
    lastFrame = now;
    dirty = false;
    if (!layout) {
      const stageBounds = tails.getBoundingClientRect();
      const characterBounds = (character.parentElement ?? character).getBoundingClientRect();
      // 尾のキャンバスは少し持ち上げているので、親の表示領域が実際の上端になる。
      const visibleTop = state.stance === "stand" ? tails.parentElement?.getBoundingClientRect().top : undefined;
      const floorTop = floor?.getBoundingClientRect().top;
      viewport = stageViewport(stageBounds, floorTop, visibleTop);
      layout = characterLayout(stageBounds, characterBounds, state.stance, viewport, view?.pose?.offset);
      const unitsPerPixel = stageBounds.height ? stageHeight / stageBounds.height : 0;
      standingScale = characterBounds.height * unitsPerPixel / walkSprite.characterHeight;
      const floorOffset = floorTop === undefined ? characterBounds.height * standingFloorRatio : floorTop - characterBounds.top;
      standingHipToFloor = (floorOffset - characterBounds.height * standingHipY) * unitsPerPixel;
      walkDistance = Math.max(0, (viewport.right - viewport.left) / 2
        - (characterBounds.width * walkSprite.outerReach + 10) * unitsPerPixel);
      adjustedPositions = state.stance === "stand" ? standingTailPositions(state.positions, layout.root, viewport) : state.positions;
      if (characterBounds.width && characterBounds.height) {
        const density = Math.min(3, Math.max(2, window.devicePixelRatio || 1));
        const nativeSize = stanceLayout[state.stance];
        const width = Math.min(nativeSize.width, Math.max(1, Math.round(characterBounds.width * density)));
        const height = Math.min(nativeSize.height, Math.max(1, Math.round(characterBounds.height * density)));
        if (character.width !== width) character.width = width;
        if (character.height !== height) character.height = height;
      }
    }
    let pinFlick: { key: string; seconds: number } | undefined;
    if (pinReaction) {
      pinReaction.startedAt ??= now;
      const seconds = (now - pinReaction.startedAt) / 1000;
      if (seconds < pinFlickDurationSeconds) pinFlick = { key: pinReaction.key, seconds };
      else pinReaction = undefined;
    }
    let leap: TailLeapCue | undefined;
    let swingEnded = false;
    if (swingRun) {
      swingRun.startedAt ??= now;
      const travelled = (now - swingRun.startedAt) / Math.max(1, swingRun.duration);
      swingRun.progress = Math.max(0, Math.min(1, swingRun.from + swingRun.direction * travelled));
      swingEnded = swingRun.direction > 0 ? swingRun.progress >= 1 : swingRun.progress <= 0;
      leap = { key: swingRun.key, kind: "swing", progress: swingRun.progress, wind: swingRun.wind };
    } else if (leapReaction) {
      leapReaction.startedAt ??= now;
      const seconds = (now - leapReaction.startedAt) / 1000;
      // ためのあいだは、隣の尻尾のよけが収まるまで続ける。
      const duration = leapReaction.kind === "brace" ? Math.max(leapDurationSeconds.brace, leapDurationSeconds.nudge)
        : leapDurationSeconds.land;
      if (seconds < duration) leap = { key: leapReaction.key, kind: leapReaction.kind, seconds };
      else leapReaction = undefined;
    }
    if (revealSway && revealSway.seconds >= revealSwayDurationSeconds) revealSway = undefined;
    // ドラッグ中は露出量に追従し、指を離した後はその形から揺れを収める。
    const revealSeconds = revealSway?.seconds;
    if (revealSway && !revealSway.dragging) revealSway.seconds += delta / 1000;
    const walkingAllowed = canWalk();
    const interacting = interactionMs > 0 || state.poseFocused || state.attention !== undefined || !!revealSway?.dragging;
    // シート越しに見える位置や尾の形を保ち、閉じたら同じところから動かす。
    // 尻尾を一周させるあいだは、切り抜きに使った付け根の位置を保つ。
    const walkingVisible = isUncovered() && !revealSway?.dragging && leap?.kind !== "brace" && leap?.kind !== "swing";
    const pose = !walkingAllowed ? undefined : walkingVisible
      ? walk.frame(delta, walkDistance, standingScale * walkSprite.stride, interacting, walkImage === "ready")
      : view?.pose;
    if (!walkingAllowed) walk.reset();
    if (walkingAllowed && walkingVisible && walkDistance > 0 && walkImage === "idle"
      && walk.idleMs <= walkSpriteLeadMs && requestWalkSprite) {
      walkImage = "loading";
      requestWalkSprite();
    }
    const turn = pose?.poseShift ?? 0;
    const [, , hipX, hipY] = walkSprite.frames[pose?.spriteFrame ?? 0]!;
    const movingLayout = pose ? {
      root: {
        x: layout.root.x + pose.offset + (pose.facing ?? 0) * (hipX - walkSprite.center) * standingScale * turn,
        y: layout.root.y + (standingHipToFloor + (hipY - walkSprite.ground) * standingScale) * turn,
      },
      face: { x: layout.face.x + pose.offset, y: layout.face.y },
    } : layout;
    const sideTails = pose ? sideTailLayout(adjustedPositions, pose, movingLayout.root, viewport) : undefined;
    const positions = sideTails?.positions ?? adjustedPositions;
    const focusKey = state.stance === "stand" ? state.keyboardTail : undefined;
    const tailsDrawn = tailRenderer?.draw(
      state.slots, positions, movingLayout, state.attention, elapsed, reduced, pinFlick, revealSeconds, sideTails?.sideTails, viewport,
      focusKey, leap,
    );
    const focus = tailsDrawn && focusKey ? tailRenderer?.focusPoint() : undefined;
    display(focus ? { pose, positions, focus } : { pose, positions });
    if (tailsDrawn !== undefined) showTails(tailsDrawn);
    if (!tailsDrawn) {
      pinReaction = undefined;
      leapReaction = undefined;
      endSwing(false);
      revealSway = undefined;
    }
    // 手前へ出た部分を、会話の画面より上の層へ描く。振り終えたら、続きの芝居へ渡す。
    if (swingRun) {
      paintSwingFront();
      if (swingEnded) endSwing(true, now);
    }
    if (turn >= .5) {
      smoothedVoiceMouth = 0;
      speech = undefined;
      queuedVoiceText = undefined;
    }
    if (turn < .5 && canDrawRig() && rig) {
      // 留めた尻尾・開く尻尾のほうを見る。
      const attention = state.attention ?? (tailsDrawn ? pinFlick?.key ?? leap?.key : undefined);
      const reaction = characterState(state.slots, positions, state.pending, attention, movingLayout.face);
      if (!reduced && pointer) reaction.look = lookTowards(movingLayout.face, pointer);
      if (pose?.lookAhead && !interacting) {
        const weight = Math.abs(pose.lookAhead);
        reaction.look = {
          x: (reaction.look?.x ?? 0) * (1 - weight) + pose.lookAhead,
          y: (reaction.look?.y ?? 0) * (1 - weight),
        };
      }
      if (!reduced) {
        const rawVoice = voiceAmplitude?.() ?? 0;
        const liveMouth = Number.isFinite(rawVoice) ? Math.max(0, Math.min(1, rawVoice)) : 0;
        const tauMs = liveMouth > smoothedVoiceMouth ? 20 : 38;
        const alpha = delta > 0 ? 1 - Math.exp(-delta / tauMs) : (liveMouth > smoothedVoiceMouth ? .55 : .35);
        smoothedVoiceMouth += (liveMouth - smoothedVoiceMouth) * alpha;
        if (smoothedVoiceMouth < .005 && liveMouth <= .01) smoothedVoiceMouth = 0;
        if (liveMouth > .01 || smoothedVoiceMouth > .015) {
          speech = undefined;
          queuedVoiceText = undefined;
          reaction.mouthOpen = Math.min(1, smoothedVoiceMouth);
        } else {
          if (queuedVoiceText) {
            speech = { start: now, beats: mouthBeats(queuedVoiceText) };
            queuedVoiceText = undefined;
          }
          if (speech) {
            const opening = mouthAt(speech.beats, now - speech.start);
            if (opening === undefined) speech = undefined;
            else reaction.mouthOpen = opening;
          }
        }
      }
      try {
        const drawn = rig.frame(now, reaction);
        setLive(drawn);
        if (!drawn && drawFailed) {
          failed.set(rigKey(), "draw");
          releaseRig();
        } else {
          drawFailed = !drawn;
          dirty = !drawn;
        }
      } catch {
        failed.set(rigKey(), "draw");
        releaseRig();
        setLive(false);
      }
    }
    requestDraw();
  }

  function paintSwingFront() {
    const run = swingRun;
    if (!run?.context || !tailRenderer || !viewport) return;
    const { canvas, context } = run;
    const frame = canvas.getBoundingClientRect();
    const bounds = tails.getBoundingClientRect();
    if (!frame.width || !frame.height || !bounds.width || !bounds.height) return;
    const density = Math.min(globalThis.devicePixelRatio || 1, 2);
    const width = Math.round(frame.width * density);
    const height = Math.round(frame.height * density);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, width, height);
    // 舞台の canvas と同じ座標の取り方で、画面全体の canvas に重ねる。
    const sx = bounds.width / (viewport.right - viewport.left) * density;
    const sy = bounds.height / stageHeight * density;
    tailRenderer.drawFront(context, {
      sx, sy, x: (bounds.left - frame.left) * density - viewport.left * sx, y: (bounds.top - frame.top) * density,
    });
  }

  /** 振り回しを終える。settle が真なら続きの芝居（着地・ほどき）へ渡す。 */
  function endSwing(settle: boolean, now?: number) {
    const run = swingRun;
    if (!run) return;
    swingRun = undefined;
    run.context?.setTransform(1, 0, 0, 1, 0, 0);
    run.context?.clearRect(0, 0, run.canvas.width, run.canvas.height);
    if (settle && run.direction < 0 && !reduced) {
      // 閉じる向きで帰ってきたら、勢いのまま行き過ぎて揺れて収まる。
      // 開く動きを途中で戻したときは、引いたままの姿からほどく。
      leapReaction = run.wind > 0
        ? { key: run.key, kind: "brace", startedAt: (now ?? performance.now()) - braceHoldSeconds * 1000 }
        : { key: run.key, kind: "land" };
    }
    run.onEnd();
  }

  function stopWalkTimer(wasUncovered = false) {
    if (!walkTimer) return;
    clearTimeout(walkTimer.id);
    const elapsed = performance.now() - walkTimer.started;
    if (!walkTimer.counting) interactionMs = Math.max(0, interactionMs - elapsed);
    else if (wasUncovered || isUncovered()) walk.elapseIdle(elapsed);
    walkTimer = undefined;
  }

  function requestDraw() {
    if (frameId !== undefined || !active()) return;
    if (dirty || (!reduced && canAnimate())) {
      stopWalkTimer();
      frameId = requestAnimationFrame(draw);
    } else if (!walkTimer && requestWalkSprite && walkImage !== "ready" && canWalk() && isUncovered()
      && walkDistance > 0 && !state?.poseFocused && state?.attention === undefined) {
      // 立ち絵と画像待ちだけのときは毎フレーム描画せず、先読みか出発の時刻まで待つ。
      const waiting = walk.idleMs - (walkImage === "loading" ? 0 : walkSpriteLeadMs);
      if (waiting <= 0) return;
      const counting = interactionMs <= 0;
      lastFrame = undefined;
      const id = setTimeout(() => {
        stopWalkTimer();
        redraw();
      }, Math.ceil(counting ? waiting : interactionMs));
      walkTimer = { id, started: performance.now(), counting };
    }
  }

  async function loadRig(stance: Stance) {
    loading = true;
    const key = rigKey();
    const generation = contextGeneration;
    const mountReduced = reduced;
    const current = () => !disposed && !contextLost && generation === contextGeneration && key === rigKey();
    try {
      const { mount } = await import("./kyubi-rig.mjs");
      if (!active() || !current()) return;
      const mounted = await mount(character, {
        reducedMotion: mountReduced,
        stance,
        partUrl: (id) => `${kyubiAssetBase}model/parts/${encodeURIComponent(id)}.webp`,
      });
      if (!current()) mounted.dispose();
      else {
        rig = mounted;
        dirty = true;
      }
    } catch {
      if (current()) failed.set(key, "mount");
    } finally {
      loading = false;
      sync();
    }
  }

  function sync() {
    if (!active()) {
      pause();
      return;
    }
    if (state && !rig && !loading && !failed.has(rigKey()) && !contextLost) void loadRig(state.stance);
    requestDraw();
  }

  function redraw() {
    if (disposed) return;
    dirty = true;
    sync();
  }

  function reveal(phase: number | "cancel" | "dismiss") {
    if (reduced || !active()) return;
    if (!tailRenderer || !state?.slots.length) {
      if (phase === "dismiss") redraw();
      return;
    }
    if (typeof phase === "number") revealSway = { dragging: true, seconds: phase * .11 };
    else if (revealSway?.dragging) revealSway.dragging = false;
    else if (phase === "dismiss") revealSway ??= { dragging: false, seconds: 0 };
    else return;
    redraw();
  }

  function onResize() {
    layout = undefined;
    redraw();
  }

  function onFontsLoaded() {
    tailRenderer?.invalidateFonts();
    redraw();
  }

  function onVisibilityChange() {
    // 非表示中は散歩のコマを保持したまま、ポインターなどの一時反応だけ片付ける。
    if (!active()) clearInteraction();
    else if (state) ensurePoseImage?.(state.stance);
    redraw();
  }

  function onDocumentVisibilityChange() {
    if (!document.hidden && walkImage === "failed") walkImage = "idle";
    onVisibilityChange();
    if (!document.hidden && !view?.pose && isUncovered()) reveal("dismiss");
  }

  function onPageShow(event: PageTransitionEvent) {
    if (!event.persisted) return;
    pause();
    onDocumentVisibilityChange();
  }

  function onMotionChange() {
    if (reduced === motion.matches) return;
    reduced = motion.matches;
    lastFrame = undefined;
    if (!reduced && walkImage === "failed") walkImage = "idle";
    resetWalk();
    clearInteraction();
    releaseRig();
    setLive(false);
    redraw();
  }

  function onContextLost(event: Event) {
    event.preventDefault();
    contextLost = true;
    contextGeneration++;
    setLive(false);
    if (state && active()) ensurePoseImage?.(state.stance);
    if (!canAnimate() && !dirty) {
      pause();
      requestDraw();
    }
  }

  function onContextRestored() {
    contextLost = false;
    failed.clear();
    drawFailed = false;
    redraw();
  }

  function onOnline() {
    if (state && active()) ensurePoseImage?.(state.stance);
    const retryRig = failed.get(rigKey()) === "mount";
    // 失敗したパーツの取得を再試行する。再び失敗したら次の復帰を待つ。
    for (const [key, reason] of failed) {
      if (reason === "mount") failed.delete(key);
    }
    const retryWalk = walkImage === "failed";
    if (retryWalk) walkImage = "idle";
    if (retryRig || retryWalk) redraw();
  }

  const visibility = typeof IntersectionObserver === "undefined" ? undefined : new IntersectionObserver((entries) => {
    inView = !!entries.at(-1)?.isIntersecting;
    onVisibilityChange();
  });
  const size = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(onResize);
  visibility?.observe(tails);
  size?.observe(tails);
  size?.observe(character);
  if (floor?.parentElement) size?.observe(floor.parentElement);
  document.addEventListener("visibilitychange", onDocumentVisibilityChange);
  window.addEventListener("pageshow", onPageShow);
  window.addEventListener("resize", onResize);
  window.addEventListener("online", onOnline);
  document.fonts?.addEventListener("loadingdone", onFontsLoaded);
  motion.addEventListener("change", onMotionChange);
  character.addEventListener("webglcontextlost", onContextLost);
  character.addEventListener("webglcontextrestored", onContextRestored);

  return {
    reveal,
    syncCoverage() {
      // 一覧を覆う前に待った時間だけ数え、シートを閉じるまで止める。
      stopWalkTimer(true);
      if (frameId === undefined) lastFrame = undefined;
      redraw();
    },
    walkImageReady(ready: boolean) {
      walkImage = ready ? "ready" : "failed";
      if (!ready) resetWalk();
      redraw();
    },
    tailAt: (x: number, y: number) => tailRenderer?.hit(x, y),
    /** その尻尾をいま描いていて、芝居をさせられるか。 */
    hasTail: (key: string) => !reduced && active() && !!tailRenderer?.has(key),
    /** 会話を開く前のためを始める。"rest" は芝居をやめて普段の形へ戻す。 */
    leap(key: string, kind: "brace" | "rest") {
      if (kind === "rest") {
        if (leapReaction?.key === key) leapReaction = undefined;
        if (swingRun?.key === key) endSwing(false);
      } else {
        if (reduced || !active() || !tailRenderer || !state?.slots.some(({ item }) => item.key === key)) return;
        leapReaction = { key, kind };
      }
      redraw();
    },
    /** 一周ぶんの外形を、画面の座標で先に求める。会話の画面の切り抜きに使う。 */
    swingPlan(key: string, count: number, wind: number): TailSwingPlan | undefined {
      const plan = tailRenderer?.planSwing(key, count, wind);
      const bounds = tails.getBoundingClientRect();
      if (!plan || !bounds.width || !bounds.height || !tails.clientWidth || !tails.clientHeight) return;
      const scaleX = bounds.width / tails.clientWidth;
      const scaleY = bounds.height / tails.clientHeight;
      return {
        swing: plan.swing,
        front: plan.front,
        outlines: plan.outlines.map(outline => outline.map(({ x, y }) => ({ x: bounds.left + x * scaleX, y: bounds.top + y * scaleY }))),
      };
    },
    /** 尻尾を一周させる。始められなければ false。 */
    swing(key: string, run: TailSwingRun): boolean {
      if (reduced || !active() || !tailRenderer?.has(key)) return false;
      endSwing(false);
      if (leapReaction?.key === key) leapReaction = undefined;
      swingRun = { ...run, key, progress: run.direction > 0 ? 0 : 1, from: run.direction > 0 ? 0 : 1, context: run.canvas.getContext("2d") };
      redraw();
      return true;
    },
    /** 振り回している途中で向きを反転する。残りの時間（ミリ秒）を返す。 */
    reverseSwing(key: string): number | undefined {
      const run = swingRun;
      if (!run || run.key !== key) return;
      run.direction = run.direction > 0 ? -1 : 1;
      run.from = run.progress;
      run.startedAt = undefined;
      redraw();
      return (run.direction > 0 ? 1 - run.progress : run.progress) * run.duration;
    },
    point(clientX: number, clientY: number) {
      if (reduced) return;
      stopWalkTimer();
      pointer = stagePoint(tails.getBoundingClientRect(), clientX, clientY);
      interactionMs = 1500;
      redraw();
    },
    clearPoint() {
      if (!pointer) return;
      pointer = undefined;
      redraw();
    },
    update(next: StageInput) {
      if (next.stance !== state?.stance) {
        if (next.stance === "stand" && walkImage === "failed") walkImage = "idle";
        layout = undefined;
        releaseRig();
        // update は Solid のリアクティブな処理から呼ばれる。
        if (live || view?.pose) queueMicrotask(() => {
          if (disposed) return;
          setLive(false);
          resetWalk();
        });
      }
      if (next.positions !== state?.positions && layout) {
        adjustedPositions = next.stance === "stand" ? standingTailPositions(next.positions, layout.root, viewport) : next.positions;
      }
      if (next.voiceCue && next.voiceCue.seq !== lastVoiceCueSeq) {
        lastVoiceCueSeq = next.voiceCue.seq;
        if (next.voiceCue.hasAudio) {
          speech = undefined;
          queuedVoiceText = undefined;
        } else if (next.voiceCue.text.trim() && !reduced && !document.hidden && (!state || active())) {
          queuedVoiceText = next.voiceCue.text;
        }
      }
      const reactingKey = pinReaction?.key;
      if (reactingKey !== undefined && !next.slots.some(({ item }) => item.key === reactingKey)) pinReaction = undefined;
      const leapingKey = leapReaction?.key;
      if (leapingKey !== undefined && !next.slots.some(({ item }) => item.key === leapingKey)) leapReaction = undefined;
      if (!next.slots.length) revealSway = undefined;
      const cue = next.pinCue;
      if (state && cue && cue !== state.pinCue && !reduced && active() && tailRenderer
        && next.slots.some(({ item }) => item.key === cue.key)) {
        pinReaction = { key: cue.key };
      }
      state = next;
      redraw();
    },
    dispose() {
      disposed = true;
      pause();
      visibility?.disconnect();
      size?.disconnect();
      document.removeEventListener("visibilitychange", onDocumentVisibilityChange);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("online", onOnline);
      document.fonts?.removeEventListener("loadingdone", onFontsLoaded);
      motion.removeEventListener("change", onMotionChange);
      character.removeEventListener("webglcontextlost", onContextLost);
      character.removeEventListener("webglcontextrestored", onContextRestored);
      clearInteraction();
      releaseRig();
    },
  };
}
