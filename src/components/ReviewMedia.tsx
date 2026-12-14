import { createEffect, createMemo, createSignal, onSettled } from "solid-js";
import { For, Show } from "@solidjs/web";
import type { ReviewCard, ReviewCardShow } from "../domain/reviewCards";
import type { ReviewDrawing, ReviewPin } from "../domain/reviewDraft";
import type { ReviewSize } from "../domain/reviewDrawingView";
import { buildReviewHtml } from "../domain/reviewHtml";
import { t } from "../i18n/locale";
import { demoAudioPlayBottom, demoAudioPlaySize, demoReviewMedia, loadDemoReviewMedia } from "../protocol/demoReviews";
import type { ReviewFile } from "../stores/reviewMediaStore";
import { ReviewDrawingEditor } from "./ReviewDrawingEditor";
import { Sheet } from "./Sheet";
import "./reviewMedia.css";

export type { ReviewPin } from "../domain/reviewDraft";

interface ReviewMediaProps {
  card: ReviewCard;
  pin?: ReviewPin;
  onPin?: (point: ReviewPin | undefined, committed?: boolean) => void;
  marking?: boolean;
  drawing?: ReviewDrawing;
  onDrawing?: (drawing: ReviewDrawing | undefined) => void;
  drawingOpen?: boolean;
  onDrawingOpenChange?: (open: boolean) => void;
  onEditorActiveChange?: (active: boolean) => void;
  onDrawingBusyChange?: (busy: boolean) => void;
  historyMount?: HTMLElement;
  canDraw?: boolean;
  demo?: boolean;
  loadAsset?: (asset: ReviewFile, signal: AbortSignal) => Promise<Blob>;
}

type PreviewContent = { kind: "loading" | "failed" } | { kind: "ready"; source: string };

function isFile(asset: ReviewCardShow): asset is ReviewFile {
  return asset.type === "image" || asset.type === "video" || asset.type === "html";
}

const isDrawable = (asset?: ReviewCardShow) => asset?.type === "image" || asset?.type === "html";

function dimension(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) && value! > 0 && value! <= 16_384 ? value! : fallback;
}

function position(value: number): number {
  return Math.round(Math.max(0, Math.min(100, value)) * 10) / 10;
}

export function ReviewMedia(props: ReviewMediaProps) {
  const [selected, select] = createSignal(0);
  const [activeAsset, setActiveAsset] = createSignal<string>();
  const [drawingAsset, setDrawingAsset] = createSignal<string>();
  let currentEditor: string | undefined;
  let busyAsset: string | undefined;
  function signalActive(key: string, active: boolean) {
    if (active) currentEditor = key;
    else if (currentEditor === key) currentEditor = undefined;
    setActiveAsset(currentEditor);
    props.onEditorActiveChange?.(!!currentEditor);
  }
  function signalBusy(key: string, busy: boolean) {
    if (busy) busyAsset = key;
    else if (busyAsset === key) busyAsset = undefined;
    props.onDrawingBusyChange?.(!!busyAsset);
  }
  function signalDrawing(key: string, open: boolean) {
    if (open) setDrawingAsset(key);
    props.onDrawingOpenChange?.(open);
  }
  createEffect(() => props.card.id, () => { select(0); });
  createEffect(() => props.drawingOpen, open => {
    const original = props.drawing?.asset.match(/^show-(\d+)$/);
    if (!open) {
      setDrawingAsset(undefined);
      return;
    }
    if (currentEditor) {
      setDrawingAsset(currentEditor);
      return;
    }
    if (props.drawing?.asset === "before" && isDrawable(props.card.before)) {
      setDrawingAsset("before");
      return;
    }
    const preferred = original ? Number(original[1]) : selected();
    const target = isDrawable(props.card.show[preferred]) ? preferred : props.card.show.findIndex(isDrawable);
    if (target >= 0) {
      setDrawingAsset(`show-${target}`);
      select(target);
    } else if (isDrawable(props.card.before)) setDrawingAsset("before");
    else queueMicrotask(() => props.onDrawingOpenChange?.(false));
  });
  const current = createMemo(() => props.card.show[selected()] ?? props.card.show[0]);
  const currentLabel = () => current()?.label || (props.card.before ? t("今回", "After") : t("確認する内容", "Review Content"));
  const clearPin = () => props.onPin?.(undefined);
  const hasComparison = () => !!props.card.before;
  const canDraw = () => !!props.onDrawing && props.canDraw !== false;
  return <div class="review-media" data-editor-active={activeAsset() ? "true" : undefined}>
    <Show when={props.card.show.length > 1}>
      <div class="review-media-tabs" role="group" aria-label={t("確認する素材", "Review assets")} data-review-no-swipe="">
        <For each={props.card.show}>{(asset, index) =>
          <button type="button" aria-pressed={index() === selected() ? "true" : "false"} onClick={() => {
            select(index());
            if (props.pin?.asset !== "before") clearPin();
          }}>{asset.label || t(`素材 ${index() + 1}`, `Asset ${index() + 1}`)}</button>
        }</For>
      </div>
    </Show>
    <Show keyed when={props.card.before}>{asset =>
      <MediaAsset asset={asset} assetKey="before" label={asset.label || t("変更前", "Before")} showLabel
        drawing={props.drawing} onDrawing={props.onDrawing} canDraw={canDraw()} compared active={activeAsset() === "before"}
        hidden={!!activeAsset() && activeAsset() !== "before"}
        drawingOpen={props.drawingOpen && drawingAsset() === "before"}
        onDrawingOpenChange={open => signalDrawing("before", open)}
        onEditorActiveChange={active => signalActive("before", active)} onDrawingBusyChange={busy => signalBusy("before", busy)}
        pin={props.pin} onPin={props.onPin} marking={props.marking} demo={props.demo} loadAsset={props.loadAsset}
        historyMount={props.historyMount} />
    }</Show>
    <Show keyed when={current()}>{asset =>
      <MediaAsset asset={asset} assetKey={`show-${selected()}`} label={currentLabel()} showLabel={!!props.card.before}
        drawing={props.drawing} onDrawing={props.onDrawing} canDraw={canDraw()} compared={hasComparison()}
        active={activeAsset() === `show-${selected()}`} hidden={!!activeAsset() && activeAsset() !== `show-${selected()}`}
        drawingOpen={props.drawingOpen && drawingAsset() === `show-${selected()}`}
        onDrawingOpenChange={open => signalDrawing(`show-${selected()}`, open)}
        onEditorActiveChange={active => signalActive(`show-${selected()}`, active)}
        onDrawingBusyChange={busy => signalBusy(`show-${selected()}`, busy)}
        pin={props.pin} onPin={props.onPin} marking={props.marking} demo={props.demo} loadAsset={props.loadAsset}
        historyMount={props.historyMount} />
    }</Show>
  </div>;
}

interface MediaAssetProps extends Omit<ReviewMediaProps, "card"> {
  asset: ReviewCardShow;
  assetKey: string;
  label: string;
  showLabel?: boolean;
  compared?: boolean;
  active?: boolean;
  hidden?: boolean;
}

function MediaAsset(props: MediaAssetProps) {
  const [preview, setPreview] = createSignal<PreviewContent>({ kind: "loading" });
  const [attempt, setAttempt] = createSignal(0);
  const [readingHtml, setReadingHtml] = createSignal(false);
  const [natural, setNatural] = createSignal<ReviewSize>();
  const [frameReady, setFrameReady] = createSignal(false);
  const pin = () => props.pin?.asset === props.assetKey ? props.pin : undefined;
  const source = createMemo(() => {
    const state = preview();
    return state.kind === "ready" ? state.source : undefined;
  });

  createEffect(
    () => [props.asset, props.demo, props.loadAsset, attempt()] as const,
    ([asset, demo, load]) => {
      if (!isFile(asset)) return;
      const controller = new AbortController();
      const loader = demo ? loadDemoReviewMedia : load;
      let url: string | undefined;
      setNatural(undefined);
      setFrameReady(false);
      setPreview({ kind: "loading" });
      void (async () => {
        try {
          if (!loader) throw new Error(t("確認カードの素材を読み込めません。", "Unable to load review asset."));
          const blob = await loader(asset, controller.signal);
          controller.signal.throwIfAborted();
          if (asset.type === "html") {
            const raw = await blob.text();
            controller.signal.throwIfAborted();
            setPreview({ kind: "ready", source: buildReviewHtml(raw) });
          } else {
            url = URL.createObjectURL(blob);
            setPreview({ kind: "ready", source: url });
          }
        } catch {
          if (!controller.signal.aborted) setPreview({ kind: "failed" });
        }
      })();
      return () => {
        controller.abort();
        if (url) URL.revokeObjectURL(url);
      };
    },
  );

  function updatePin(x: number, y: number, committed: boolean) {
    const asset = props.asset;
    const playbackRadius = demoAudioPlaySize / 2;
    const demoPlayback = props.demo && asset.type === "html" && asset.path === demoReviewMedia.waves
      && Math.hypot((x / 100 - .5) * size().width,
        (1 - y / 100) * size().height - demoAudioPlayBottom - playbackRadius) <= playbackRadius;
    props.onPin?.({ x: position(x), y: position(y), asset: props.assetKey,
      label: demoPlayback ? t("再生ボタン", "Play button") : props.label }, committed);
  }

  function placePin(event: MouseEvent & { currentTarget: HTMLButtonElement }) {
    const surface = event.currentTarget.getBoundingClientRect();
    if (event.detail === 0) {
      updatePin(pin()?.x ?? 50, pin()?.y ?? 50, true);
      return;
    }
    if (surface.width && surface.height) {
      updatePin((event.clientX - surface.x) / surface.width * 100,
        (event.clientY - surface.y) / surface.height * 100, true);
    }
  }

  function movePin(event: KeyboardEvent & { currentTarget: HTMLButtonElement }) {
    const step = event.shiftKey ? 1 : 5;
    const horizontal = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
    const vertical = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
    if (!horizontal && !vertical) return;
    event.preventDefault();
    event.stopPropagation();
    updatePin((pin()?.x ?? 50) + horizontal, (pin()?.y ?? 50) + vertical, false);
  }

  const asset = () => props.asset;
  const htmlHeight = () => {
    const media = asset();
    if (props.demo && media.type === "html") {
      if (media.path === demoReviewMedia.saves) return 116;
      if (media.path === demoReviewMedia.waves) return 276;
    }
    return 238;
  };
  const size = (): ReviewSize => {
    const media = asset();
    if (media.type === "image") return natural() ?? {
      width: dimension(media.width, 640), height: dimension(media.height, 360),
    };
    if (media.type === "html") return {
      width: dimension(media.width, 360), height: htmlHeight(),
    };
    return { width: 640, height: 360 };
  };

  function display(file: ReviewCardShow, content: string, large = false) {
    switch (file.type) {
      case "image":
        return <img class="review-media-image" src={content} alt={props.label} draggable={false}
          onDragStart={event => event.preventDefault()}
          onLoad={event => {
            const image = event.currentTarget;
            if (image.naturalWidth && image.naturalHeight) setNatural({ width: image.naturalWidth, height: image.naturalHeight });
          }}
          onError={() => setPreview({ kind: "failed" })} />
      case "video":
        return <video class="review-media-video" controls={!props.marking || large} muted playsinline preload="metadata"
          aria-label={props.label} src={content} data-review-no-swipe={props.marking ? undefined : ""}
          onError={() => setPreview({ kind: "failed" })} />
      case "html":
        return <HtmlPreview content={content} label={props.label}
          size={size()} large={large}
          onLoad={large ? undefined : () => setFrameReady(true)} />
    }
  }

  const markable = () => !!source() && (asset().type !== "html" || frameReady());
  const zoomable = () => isDrawable(asset());
  return <figure class="review-media-asset" data-review-media-kind={asset().type}
    data-compared={props.compared ? "true" : undefined} hidden={props.hidden}
    data-active={props.active ? "true" : undefined}>
    <Show when={props.showLabel}>
      <figcaption class="review-media-label">{props.label}</figcaption>
    </Show>
    <Show when={asset().type === "url"}>
      <p class="review-media-message">{t("動いている画面はこのブラウザでは開けません。画像やHTMLが添付されたカードはここで確認できます。", "Live pages cannot be opened here. Cards with attached images or HTML can be reviewed directly.")}</p>
    </Show>
    <Show when={asset().type === "text" || asset().type === "diff"}>
      <pre class="review-media-text">{renderReviewText(asset())}</pre>
    </Show>
    <Show when={isFile(asset())}>
      <div class="review-media-surface" data-marking={props.marking ? "true" : undefined}
        style={{ "--review-media-ratio": size().width / size().height }}>
        <Show when={source()} keyed fallback={
          <div class="review-media-message" role="status">
            {preview().kind === "loading" ? t("素材を読み込んでいます…", "Loading asset…") :
              <>{t("素材を読み込めませんでした。", "Failed to load asset.")}<button type="button" data-review-no-swipe=""
                onClick={() => setAttempt(value => value + 1)}>{t("再読み込み", "Reload")}</button></>}
          </div>
        }>{content =>
          <Show when={zoomable()} fallback={display(asset(), content)}>
            <ReviewDrawingEditor asset={props.assetKey} label={props.label} size={size()}
              drawing={props.drawing} pin={pin()} imageSource={asset().type === "image" ? content : undefined}
              startDrawing={props.drawingOpen} canDraw={!!props.canDraw} marking={props.marking} historyMount={props.historyMount}
              onDrawingBusyChange={props.onDrawingBusyChange} onEditorActiveChange={props.onEditorActiveChange}
              onDrawingOpenChange={open => props.onDrawingOpenChange?.(open)} onChange={value => props.onDrawing?.(value)}
              onReadHtml={asset().type === "html" && !props.demo ? () => setReadingHtml(true) : undefined}>
              <Show when={asset().type === "image"} fallback={<iframe title={props.label} sandbox="" referrerpolicy="no-referrer"
                onLoad={() => setFrameReady(true)} tabindex={-1} srcdoc={content} />}>
                {display(asset(), content)}
              </Show>
            </ReviewDrawingEditor>
          </Show>
        }</Show>
        <Show when={markable() && props.marking && props.onPin}>
          <button class="review-media-mark" type="button" aria-label={t(`${props.label}の指摘箇所を指定`, `Pin issue location on ${props.label}`)}
            aria-describedby={`review-media-keyboard-hint-${props.assetKey}`} data-review-no-swipe=""
            onClick={placePin} onKeyDown={movePin} />
          <span class="visually-hidden" id={`review-media-keyboard-hint-${props.assetKey}`}>{t("矢印キーで目印を動かせます。", "Use arrow keys to move the pin.")}</span>
        </Show>
        <Show when={markable() && !zoomable() && pin()}>{point =>
          <span class="review-media-pin" aria-hidden="true" style={{ left: point().x + "%", top: point().y + "%" }} />
        }</Show>
      </div>
    </Show>
    <Show when={readingHtml() && source()} keyed>{content =>
      <Sheet title={props.label} class="review-media-dialog" onClose={() => setReadingHtml(false)} swipeToDismiss="header" swipeDownToDismiss="header">
        {display(asset(), content, true)}
      </Sheet>
    }</Show>
  </figure>;
}

function renderReviewText(asset: ReviewCardShow) {
  if (asset.type === "text") return asset.text;
  if (asset.type !== "diff") return null;
  return <For each={asset.patch.split("\n")}>{line => <span
    class={line.startsWith("+") ? "review-media-added" : line.startsWith("-") ? "review-media-removed" : undefined}>
    {line + "\n"}
  </span>}</For>;
}

function HtmlPreview(props: { content: string; label: string; size: ReviewSize; large: boolean; onLoad?: () => void }) {
  let region!: HTMLDivElement;
  const [available, setAvailable] = createSignal(320);
  const viewportWidth = () => props.size.width;
  const scale = () => props.large ? 1 : Math.min(1, available() / viewportWidth());
  const height = () => props.large ? 580 : props.size.height * scale();
  onSettled(() => {
    const measure = () => { if (region.clientWidth) setAvailable(region.clientWidth); };
    const observer = new ResizeObserver(measure);
    observer.observe(region);
    measure();
    return () => observer.disconnect();
  });
  return <div ref={region} class="review-media-html" data-large={props.large ? "true" : undefined}
    style={{ height: height() + "px" }}>
    <iframe title={props.label} sandbox="" referrerpolicy="no-referrer" tabindex={props.large ? 0 : -1} srcdoc={props.content}
      onLoad={props.onLoad}
      style={{ width: viewportWidth() + "px", height: height() / scale() + "px",
        transform: `scale(${scale()})` }} />
  </div>;
}
