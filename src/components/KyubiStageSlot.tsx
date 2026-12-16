import { For, Show } from "@solidjs/web";
import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import type { KyubiTailSlot, SessionListItem } from "../domain/sessionFilters";
import { locale, t } from "../i18n/locale";
import { animateStage, kyubiAssetBase, type StageView, type StageVoiceCue, type TailPinCue } from "../kyubi/animateStage";
import { standingFloorRatio, walkSprite, walkSpriteStyle } from "../kyubi/walkSprite";
import { createStancePress } from "../kyubi/stancePress";
import {
  readStance, saveStance, stageHeight, stageWidth, stanceLayout, tailPositions,
  type StagePending, type Stance,
} from "../kyubi/stageLayout";
import { createBandMotion } from "../motion/bandMotion";
import { registerTailStage } from "../motion/tailOrigin";
import { Ticker } from "../motion/Ticker";
import { sessionRecoveryText } from "./sessionRecovery";
import { topSheetElement } from "./Sheet";

export interface KyubiStageProps {
  slots: readonly KyubiTailSlot[];
  total?: number;
  onOpen: (item: SessionListItem, source?: "tail") => void;
  pending?: StagePending & { item?: SessionListItem };
  pinCue?: TailPinCue;
  voiceCue?: StageVoiceCue;
  voiceAmplitude?: () => number;
  onStanceChange?: (next: Stance) => void;
  revealRef?: (reveal: ReturnType<typeof animateStage>["reveal"]) => void;
  isUncovered?: () => boolean;
}

function statusLabel(state: KyubiTailSlot["state"]): string {
  switch (state) {
    case "idle": return t("待機", "Idle");
    case "run": return t("作業中", "Working");
    case "you": return t("あなたの番", "Your turn");
    case "err": return t("エラー", "Error");
  }
}

function tailStatus(slot: KyubiTailSlot) {
  return sessionRecoveryText(statusLabel(slot.state), slot.item.recovery);
}

function tailTooltip(slot: KyubiTailSlot) {
  const title = slot.item.recovery
    ? (locale() === "en" ? `${slot.item.title}, ${tailStatus(slot)}` : `${slot.item.title}、${tailStatus(slot)}`)
    : slot.item.title;
  return slot.snippet && slot.snippet !== slot.item.title ? `${title}\n${slot.snippet}` : title;
}

async function imageDecoded(image: HTMLImageElement): Promise<boolean> {
  try {
    await image.decode?.();
    return image.naturalWidth > 0;
  } catch {
    return false;
  }
}

function ApprovalCopy(props: { pending: NonNullable<KyubiStageProps["pending"]> }) {
  const label = () => props.pending.kind === "question"
    ? t("回答待ち", "Needs answer")
    : t("承認待ち", "Approval needed");
  const source = () => props.pending.item?.title ?? props.pending.tool;
  return (
    <span class="approval-copy">
      <span class="approval-context">
        <span class="approval-label">{label()}</span>
        <Show when={source()}>{(value) => <span class="approval-source">{value()}</span>}</Show>
      </span>
      <strong>{props.pending.summary.trim() || (props.pending.kind === "question"
        ? t("質問への回答が必要です", "A question needs your answer")
        : t("操作の承認が必要です", "An action needs your approval"))}</strong>
    </span>
  );
}

export function KyubiStageSlot(props: KyubiStageProps) {
  const slots = createMemo(() => props.slots.slice(0, 9));
  const keys = createMemo(() => slots().map(({ item }) => item.key));
  const initialStance = readStance();
  const [stance, setStance] = createSignal<Stance>(initialStance);
  const [poseImages, setPoseImages] = createSignal<readonly Stance[]>([initialStance]);
  const [needsWalkSprite, setNeedsWalkSprite] = createSignal(false);
  const positions = createMemo(() => tailPositions(slots().length, stance()));
  const posePress = createStancePress();
  const switchLabel = () => stance() === "stand"
    ? t("寝そべりに切り替える", "Switch to lying pose")
    : t("立ち姿に切り替える", "Switch to standing pose");
  const [hovered, setHovered] = createSignal<string>();
  const [focused, setFocused] = createSignal<{ key: string; keyboard: boolean }>();
  const [poseFocused, setPoseFocused] = createSignal(false);
  const [tailsDrawn, setTailsDrawn] = createSignal(false);
  const [characterDrawn, setCharacterDrawn] = createSignal(false);
  const [view, setView] = createSignal<StageView>();
  const visiblePosition = (index: number, key: string) => {
    const current = view();
    const focus = current?.focus;
    if (stance() === "stand" && focus?.key === key && focused()?.keyboard && focused()?.key === key) return focus.point;
    return current?.positions[index] ?? positions()[index]!;
  };
  const pose = () => stance() === "stand" ? view()?.pose : undefined;
  const spriteFrame = () => pose()?.spriteFrame ?? 0;
  const attention = () => [hovered(), focused()?.key].find((key) => key !== undefined && keys().includes(key));
  const keyboardTail = () => focused()?.keyboard ? focused()?.key : undefined;
  const recoveryTooltip = () => {
    const slot = slots().find(({ item }) => item.key === hovered());
    return slot?.item.recovery ? tailTooltip(slot) : undefined;
  };
  let tailCanvas!: HTMLCanvasElement;
  let characterCanvas!: HTMLCanvasElement;
  let ground!: HTMLDivElement;
  let stageSection: HTMLElement | undefined;
  const band = createBandMotion(() => stageSection);
  createEffect(
    () => props.pending && `${props.pending.kind}:${props.pending.session}:${props.pending.id}`,
    (key) => band.sync(key),
  );
  onCleanup(band.dispose);
  const loadedPoseImages = new Set<Stance>();
  let requestedStance: Stance | undefined;
  let disposed = false;
  let animation: ReturnType<typeof animateStage> | undefined;
  const ensurePoseImage = (pose: Stance) => {
    setPoseImages((images) => images.includes(pose) ? images : [...images, pose]);
  };
  const showStance = (next: Stance) => {
    requestedStance = undefined;
    setCharacterDrawn(false);
    setStance(next);
    saveStance(next);
    props.onStanceChange?.(next);
  };
  const switchStance = () => {
    const next = stance() === "stand" ? "lie" : "stand";
    if (loadedPoseImages.has(next)) showStance(next);
    else if (requestedStance !== next) {
      // 切り替え先の絵が描けるまで、今の姿と尾を保つ。
      requestedStance = next;
      ensurePoseImage(next);
    }
  };
  const failPoseImage = (pose: Stance) => {
    if (disposed) return;
    if (requestedStance === pose) requestedStance = undefined;
    setPoseImages((images) => images.filter((entry) => entry !== pose));
  };
  const loadPoseImage = async (image: HTMLImageElement, pose: Stance) => {
    const decoded = await imageDecoded(image);
    if (disposed || !image.isConnected) return;
    if (!decoded) {
      failPoseImage(pose);
      return;
    }
    loadedPoseImages.add(pose);
    if (requestedStance === pose) showStance(pose);
  };
  const finishWalkSprite = (ready: boolean) => {
    if (disposed) return;
    if (!ready) setNeedsWalkSprite(false);
    animation?.walkImageReady(ready);
  };
  const loadWalkSprite = async (image: HTMLImageElement) => {
    const hasExpectedSize = image.naturalWidth === walkSprite.width * walkSprite.columns
      && image.naturalHeight === walkSprite.height * walkSprite.rows;
    const ready = hasExpectedSize && await imageDecoded(image);
    if (image.isConnected) finishWalkSprite(ready);
  };

  props.revealRef?.((phase) => animation?.reveal(phase));
  // 尻尾から会話を開くとき、会話の画面が尻尾の外形と芝居の入口を使えるようにする。
  onCleanup(registerTailStage({
    has: (key) => !!animation?.hasTail(key),
    brace: (key) => animation?.leap(key, "brace"),
    rest: (key) => animation?.leap(key, "rest"),
    plan: (key, count, wind) => animation?.swingPlan(key, count, wind),
    swing: (key, run) => !!animation?.swing(key, run),
    reverse: (key) => animation?.reverseSwing(key),
  }));
  createEffect(
    () => ({
      stance: stance(), slots: slots(), positions: positions(), attention: attention(), keyboardTail: keyboardTail(), poseFocused: poseFocused(),
      pending: props.pending, pinCue: props.pinCue, voiceCue: props.voiceCue,
    }),
    (state) => {
      if (!animation) {
        animation = animateStage(
          tailCanvas, characterCanvas, setTailsDrawn, setCharacterDrawn,
          props.isUncovered, setView, ground,
          () => props.voiceAmplitude?.() ?? 0,
          () => setNeedsWalkSprite(true),
          ensurePoseImage,
        );
      }
      animation.update(state);
    },
  );
  createEffect(() => !!topSheetElement(), () => animation?.syncCoverage());
  onCleanup(() => {
    disposed = true;
    animation?.dispose();
  });

  return (
    <section class="kyubi-stage" ref={stageSection} aria-label={t("九尾の会話", "Kyubi sessions")}>
      <div class="kyubi-display"
        data-stance={stance()}
        onClick={(event) => {
          if (event.target !== tailCanvas) return;
          const tail = animation?.tailAt(event.clientX, event.clientY);
          const current = tail && slots().find(({ item }) => item.key === tail.item.key);
          if (current) props.onOpen(current.item, "tail");
        }}
        onPointerDown={(event) => {
          if (event.isPrimary) animation?.point(event.clientX, event.clientY);
          else posePress.cancel();
        }}
        onPointerMove={(event) => {
          posePress.move(event);
          if (event.isPrimary) animation?.point(event.clientX, event.clientY);
          if (event.pointerType === "mouse" && event.target === tailCanvas) {
            setHovered(animation?.tailAt(event.clientX, event.clientY)?.item.key);
          }
        }}
        onPointerUp={(event) => {
          posePress.move(event);
          if (event.isPrimary && event.pointerType !== "mouse") animation?.clearPoint();
        }}
        onPointerCancel={() => {
          posePress.cancel();
          animation?.clearPoint();
        }}
        onPointerLeave={(event) => {
          if (event.buttons) posePress.cancel();
          setHovered(undefined);
          animation?.clearPoint();
        }}
      >
        <Show when={props.total !== undefined}>
          <span class="kyubi-stage-count mono" aria-label={t(
            `${props.total}件中${slots().length}件を九尾に表示`,
            `Showing ${slots().length} of ${props.total} sessions on Kyubi`,
          )}>
            <Ticker value={String(slots().length).padStart(2, "0")} /> / <Ticker value={props.total ?? 0} />
          </span>
        </Show>
        <div aria-hidden="true" class="kyubi-outline">九<br />尾</div>
        <canvas class="kyubi-tail-canvas" ref={tailCanvas} title={recoveryTooltip()} aria-hidden="true" />
        <div class="kyubi-character" data-live={String(characterDrawn())} data-walking={String((pose()?.poseShift ?? 0) >= .5)}
          style={{
            "--walk-offset": String((pose()?.offset ?? 0) / stageWidth),
            "--kyubi-sole-overhang": (1 - standingFloorRatio) * 100 + "%",
            "--front-width": String(1 - Math.max(Math.abs(pose()?.lookAhead ?? 0) * .45, (pose()?.poseShift ?? 0) * 2) * .18),
          }}>
          <For each={poseImages()}>
            {(pose) => (
              <img data-stance={pose} src={kyubiAssetBase + stanceLayout[pose].image} alt=""
                width={stanceLayout[pose].width} height={stanceLayout[pose].height} draggable={false}
                onLoad={(event) => { void loadPoseImage(event.currentTarget, pose); }}
                onError={() => failPoseImage(pose)} />
            )}
          </For>
          <canvas ref={characterCanvas} aria-hidden="true" />
          <Show when={needsWalkSprite()}>
            <div class="kyubi-walk-sprite" aria-hidden="true" style={{ scale: pose()?.facing === -1 ? "-1 1" : "1" }}>
              <img src={kyubiAssetBase + "walk-right.webp?v=r2b"} decoding="async" fetchpriority="low" width={walkSprite.width * walkSprite.columns}
                height={walkSprite.height * walkSprite.rows} alt="" draggable={false}
                style={walkSpriteStyle(spriteFrame())}
                onLoad={(event) => { void loadWalkSprite(event.currentTarget); }}
                onError={() => finishWalkSprite(false)} />
            </div>
          </Show>
          <button type="button" class="kyubi-pose-switch"
            aria-label={switchLabel()}
            title={switchLabel()}
            onFocus={(event) => setPoseFocused(event.currentTarget.matches(":focus-visible"))}
            onBlur={() => setPoseFocused(false)}
            onPointerEnter={() => setHovered(undefined)}
            onPointerDown={(event) => {
              setPoseFocused(false);
              posePress.begin(event);
            }}
            onClick={(event) => { if (posePress.activate(event.detail)) switchStance(); }} />
        </div>
        <Show when={slots().length} fallback={<p class="kyubi-empty">{t("ここに会話が並びます", "Conversations will appear here")}</p>}>
          <div class="tail-fan" data-drawn={String(tailsDrawn())}>
            <For each={keys()}>
              {(key, index) => {
                const initial = slots()[index()]!;
                const slot = createMemo(() => slots().find(({ item }) => item.key === key) ?? initial);
                return (
                  <button
                    type="button"
                    class="tail-slot"
                    data-state={slot().state}
                    data-recovery={slot().item.recovery}
                    style={{
                      "--tail-x": visiblePosition(index(), key).x / stageWidth * 100 + "%",
                      "--tail-y": visiblePosition(index(), key).y / stageHeight * 100 + "%",
                    }}
                    aria-label={locale() === "en"
                      ? `${slot().item.title}, ${tailStatus(slot())}`
                      : `${slot().item.title}、${tailStatus(slot())}`}
                    aria-description={slot().snippet || undefined}
                    title={tailTooltip(slot())}
                    onPointerEnter={(event) => { if (event.pointerType === "mouse") setHovered(key); }}
                    onPointerLeave={() => { if (hovered() === key) setHovered(undefined); }}
                    onFocus={(event) => setFocused({ key, keyboard: event.currentTarget.matches(":focus-visible") })}
                    onBlur={() => { if (focused()?.key === key) setFocused(undefined); }}
                    onClick={() => props.onOpen(slot().item, "tail")}
                  >
                    <span class="tail-number" aria-hidden="true">{String(slot().number).padStart(2, "0")}</span>
                    <span class="tail-title" aria-hidden="true">{slot().item.title}</span>
                  </button>
                );
              }}
            </For>
          </div>
        </Show>
      </div>
      <div class="kyubi-ground" ref={ground} />
      <Show when={props.pending}>
        {(pending) => (
          <Show when={pending().item} fallback={<div class="approval-strip"><ApprovalCopy pending={pending()} /></div>}>
            {(item) => (
              <button class="approval-strip" type="button" onClick={() => props.onOpen(item())}>
                <ApprovalCopy pending={pending()} />
                <span class="approval-fold" aria-hidden="true"><span /></span>
                <span class="visually-hidden">{t("会話で確認する", "Open in conversation")}</span>
              </button>
            )}
          </Show>
        )}
      </Show>
    </section>
  );
}
