import type { KyubiTailSlot } from "../domain/sessionFilters";
import { mouthAt, mouthBeats, newProgressCue, progressCueIsCurrent, type ProgressCue } from "./characterReaction";
import { createTailRenderer } from "./drawTails";
import { createSideWalk, sideTailLayout, type WalkPose } from "./sideWalk";
import { standingFloorRatio, walkSprite } from "./walkSprite";
import type { KyubiRig } from "./kyubi-rig.mjs";
import {
  characterLayout, characterState, lookTowards, stagePoint, stageHeight, stageViewport, standingHipY, standingTailPositions, stanceLayout,
  type StagePending, type StagePoint, type StageViewport, type Stance, type TailPosition,
} from "./stageLayout";
import { pinFlickDurationSeconds, revealSwayDurationSeconds } from "./tailGeometry";

export const kyubiAssetBase = `${import.meta.env.BASE_URL}kyubi/`;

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
) {
  const tailContext = tails.getContext("2d");
  const tailRenderer = tailContext ? createTailRenderer(tailContext) : undefined;
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  let reduced = motion.matches;
  let disposed = false;
  let inView = typeof IntersectionObserver === "undefined";
  let rig: KyubiRig | undefined;
  let loading = false;
  const failed = new Set<string>();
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
  let revealSway: { dragging: boolean; seconds: number } | undefined;
  let queuedSpeech: ProgressCue | undefined;
  let queuedVoiceText: string | undefined;
  let lastVoiceCueSeq: number | undefined;
  let smoothedVoiceMouth = 0;
  let speech: { start: number; beats: ReturnType<typeof mouthBeats> } | undefined;
  let dirty = true;
  let lastFrame: number | undefined;
  let elapsed = 0;
  const walk = createSideWalk();
  let walkReady = false;
  let view: StageView | undefined;

  const active = () => !disposed && inView && !document.hidden;
  const rigKey = () => `${state?.stance}:${reduced}`;
  const canDrawRig = () => !!rig && !contextLost;
  const canWalk = () => walkReady && state?.stance === "stand" && !reduced;
  const canAnimate = () => canDrawRig() || !!(tailRenderer && state?.slots.length) || (canWalk() && isUncovered());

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
    revealSway = undefined;
    speech = queuedSpeech = undefined;
    queuedVoiceText = undefined;
    smoothedVoiceMouth = 0;
  }

  function pause() {
    if (frameId !== undefined) cancelAnimationFrame(frameId);
    frameId = undefined;
    lastFrame = undefined;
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
    if (revealSway && revealSway.seconds >= revealSwayDurationSeconds) revealSway = undefined;
    // ドラッグ中は露出量に追従し、指を離した後はその形から揺れを収める。
    const revealSeconds = revealSway?.seconds;
    if (revealSway && !revealSway.dragging) revealSway.seconds += delta / 1000;
    const walkingAllowed = canWalk();
    const interacting = interactionMs > 0 || state.poseFocused || state.attention !== undefined || !!revealSway?.dragging;
    // シート越しに見える位置や尾の形を保ち、閉じたら同じところから動かす。
    const walkingVisible = isUncovered() && !revealSway?.dragging;
    const pose = !walkingAllowed ? undefined : walkingVisible
      ? walk.frame(delta, walkDistance, standingScale * walkSprite.stride, interacting)
      : view?.pose;
    if (!walkingAllowed) walk.reset();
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
      focusKey,
    );
    const focus = tailsDrawn && focusKey ? tailRenderer?.focusPoint() : undefined;
    display(focus ? { pose, positions, focus } : { pose, positions });
    if (tailsDrawn !== undefined) showTails(tailsDrawn);
    if (!tailsDrawn) {
      pinReaction = undefined;
      revealSway = undefined;
    }
    if (turn < .5 && canDrawRig() && rig) {
      const attention = state.attention ?? (tailsDrawn ? pinFlick?.key : undefined);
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
        const alpha = liveMouth > smoothedVoiceMouth ? .55 : .35;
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
          if (!speech && queuedSpeech) {
            speech = { start: now, beats: mouthBeats(queuedSpeech.text) };
            queuedSpeech = undefined;
            reaction.mouthOpen = 0;
          }
        }
      }
      try {
        const drawn = rig.frame(now, reaction);
        setLive(drawn);
        if (!drawn && drawFailed) {
          failed.add(rigKey());
          releaseRig();
        } else {
          drawFailed = !drawn;
          dirty = !drawn;
        }
      } catch {
        failed.add(rigKey());
        releaseRig();
        setLive(false);
      }
    }
    requestDraw();
  }

  function requestDraw() {
    if (frameId === undefined && active() && (dirty || (!reduced && canAnimate()))) {
      frameId = requestAnimationFrame(draw);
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
        partUrl: (id) => `${kyubiAssetBase}model/parts/${encodeURIComponent(id)}.png`,
      });
      if (!current()) mounted.dispose();
      else {
        rig = mounted;
        dirty = true;
      }
    } catch {
      if (current()) failed.add(key);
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
    redraw();
  }

  function onDocumentVisibilityChange() {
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
    if (!canAnimate() && !dirty) pause();
  }

  function onContextRestored() {
    contextLost = false;
    failed.clear();
    drawFailed = false;
    redraw();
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
  document.fonts?.addEventListener("loadingdone", onFontsLoaded);
  motion.addEventListener("change", onMotionChange);
  character.addEventListener("webglcontextlost", onContextLost);
  character.addEventListener("webglcontextrestored", onContextRestored);

  return {
    reveal,
    walkImageReady(ready: boolean) {
      walkReady = ready;
      if (!ready) resetWalk();
      redraw();
    },
    tailAt: (x: number, y: number) => tailRenderer?.hit(x, y),
    point(clientX: number, clientY: number) {
      if (reduced) return;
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
      if (!reduced && !document.hidden && (!state || active())) {
        if (queuedSpeech && !progressCueIsCurrent(queuedSpeech, next)) queuedSpeech = undefined;
        queuedSpeech = newProgressCue(state, next) ?? queuedSpeech;
      }
      if (next.voiceCue && next.voiceCue.seq !== lastVoiceCueSeq) {
        lastVoiceCueSeq = next.voiceCue.seq;
        if (!next.voiceCue.hasAudio && next.voiceCue.text.trim() && !reduced && !document.hidden && (!state || active())) {
          queuedVoiceText = next.voiceCue.text;
        }
      }
      const reactingKey = pinReaction?.key;
      if (reactingKey !== undefined && !next.slots.some(({ item }) => item.key === reactingKey)) pinReaction = undefined;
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
      document.fonts?.removeEventListener("loadingdone", onFontsLoaded);
      motion.removeEventListener("change", onMotionChange);
      character.removeEventListener("webglcontextlost", onContextLost);
      character.removeEventListener("webglcontextrestored", onContextRestored);
      clearInteraction();
      releaseRig();
    },
  };
}
