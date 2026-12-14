import { For, Show } from "@solidjs/web";
import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import type { SfxId } from "../audio/catalog";
import { reviewReasonLabel, type ReviewDeck } from "../domain/reviewCards";
import {
  buildReviewAnswers, readReviewDrafts, reviewCommentLimit, reviewFixDetails, reviewPinText,
  reviewReasons, saveReviewDrafts, swipeVerdict, type ReviewCardDraft,
} from "../domain/reviewDraft";
import type { SessionListItem } from "../domain/sessionFilters";
import { reviewSwipeMotion, type ReviewSwipeDirection, type ReviewSwipeMotion } from "../domain/reviewSwipeMotion";
import { t } from "../i18n/locale";
import type { AppStore } from "../stores/appStore";
import { ReviewAutoSwitch } from "./ReviewAutoSwitch";
import { ReviewMedia } from "./ReviewMedia";
import { SessionAgentMark, agentLabel } from "./SessionListSection";
import { SessionSettings } from "./SessionSettings";
import { Sheet } from "./Sheet";
import "./reviewDeck.css";

export { ReviewAutoSwitch };

type ReviewStore = AppStore["chat"]["review"];
type ReviewIcon = "arrow-left" | "arrow-right" | "arrow-back-up" | "pencil" | "check" | "map-pin";

function Icon(props: { name: ReviewIcon }) {
  return <span aria-hidden="true" class="review-icon" style={{ "--review-icon": `url(${import.meta.env.BASE_URL}review-icons/${props.name}.svg)` }} />;
}

export function ReviewDeckSheet(props: { item: SessionListItem; store: AppStore; onAudioSfx?: (id: SfxId) => void; onClose: () => void }) {
  const review = props.store.chat.review;
  const deckId = () => review.deck()?.deckId;
  let dismiss: (() => void) | undefined;

  return (
    <Sheet title={t("確認カード", "Review Cards")} class="review-sheet" onClose={props.onClose} swipeToDismiss="header" swipeDownToDismiss="header"
      dismissRef={close => { dismiss = close; }}
      actions={<ReviewAutoSwitch review={review} compact />}>
      <header class="review-conversation" aria-label={props.item.title}>
        <div class="review-identity"><SessionAgentMark agent={props.item.agent} /><strong>{agentLabel(props.item.agent)}</strong>
          <span title={props.item.title}>{props.item.title}</span></div>
        <SessionSettings item={props.item} store={props.store} />
      </header>
      <Show when={deckId()} keyed fallback={
        <div class="review-notice">
          <Show when={review.error()} fallback={<p role="status">{review.loading() ? t("確認カードを読み込み中…", "Loading review cards…") : t("開いている確認カードはありません。", "No open review cards.")}</p>}>
            <p class="error-message" role="alert">{review.error()}</p>
            <button type="button" class="action-button" disabled={review.loading()} onClick={() => void review.open()}>{t("読み込み直す", "Reload")}</button>
          </Show>
        </div>
      }>{id =>
        <ReviewDeckBody deck={review.deck()!} review={review} demo={props.store.demo()}
          draftKey={`tailii.web.review.draft.v1:${props.item.key}:${id}`}
          onAudioSfx={props.onAudioSfx}
          onClose={() => (dismiss ?? props.onClose)()} />
      }</Show>
    </Sheet>
  );
}

function ReviewDeckBody(props: {
  deck: ReviewDeck; review: ReviewStore; draftKey: string; demo: boolean; onAudioSfx?: (id: SfxId) => void; onClose: () => void;
}) {
  const review = props.review;
  // 同じ組が更新されても入力は残し、新しい組を開いたときだけ復元する。
  const initial = untrack(() => {
    const drafts = readReviewDrafts(props.draftKey, props.deck.cards);
    const firstUnanswered = props.deck.cards.findIndex(card => !drafts[card.id]?.verdict);
    return { drafts, firstUnanswered, showSummary: review.retryAvailable() || firstUnanswered < 0 };
  });
  const [drafts, setDrafts] = createSignal(initial.drafts);
  const [index, setIndex] = createSignal(Math.max(0, initial.firstUnanswered));
  const [phase, setPhase] = createSignal<"inspect" | "fix" | "summary">(initial.showSummary ? "summary" : "inspect");
  const [fixEnter, setFixEnter] = createSignal(false);
  const [commenting, setCommenting] = createSignal(false);
  const [marking, setMarking] = createSignal(false);
  const [drawingOpen, setDrawingOpen] = createSignal(false);
  const [drawingBusy, setDrawingBusy] = createSignal(false);
  const [editorActive, setEditorActive] = createSignal(false);
  const [historyMount, setHistoryMount] = createSignal<HTMLDivElement>();
  const editingMedia = () => editorActive() || drawingOpen();
  const [drag, setDrag] = createSignal<ReviewSwipeMotion>();
  const [flight, setFlight] = createSignal<{ direction: ReviewSwipeDirection; width: number }>();
  const [entering, setEntering] = createSignal<ReviewSwipeDirection | "next" | "back">();
  const [choiceOpen, setChoiceOpen] = createSignal(false);
  const finished = () => props.deck.state === "answered";
  const locked = () => props.deck.state !== "open" || review.sending() || review.retryAvailable();
  const card = () => props.deck.cards[Math.min(index(), props.deck.cards.length - 1)]!;
  let visibleCardId = card().id;
  const draft = () => drafts()[card().id] ?? {};
  const answers = createMemo(() => buildReviewAnswers(props.deck.cards, drafts()));
  const recordedAnswers = () => props.deck.result?.answers ?? answers();
  const touched = () => recordedAnswers().some(answer => answer.verdict !== "skip");
  const verdictCounts = (verdict: "ok" | "fix" | "skip") => recordedAnswers().filter(answer => answer.verdict === verdict).length;
  const details = () => reviewFixDetails(card(), draft());
  let scroller!: HTMLDivElement;
  let cardHeading!: HTMLHeadingElement;
  let summaryHeading!: HTMLHeadingElement;
  let commentField!: HTMLTextAreaElement;
  let fixHeading!: HTMLHeadingElement;
  let verdictButton!: HTMLButtonElement;
  let firstChoice!: HTMLButtonElement;
  let flightTimeout: ReturnType<typeof setTimeout> | undefined;
  let gesture: undefined | {
    pointerId: number; startX: number; startY: number; time: number; mode: "undecided" | "horizontal" | "vertical"; width: number;
  };

  createEffect(() => finished(), (sent) => {
    if (sent) saveReviewDrafts(props.draftKey);
  });
  function cancelSwipeForMultitouch(event: PointerEvent): void {
    if (event.pointerType !== "touch" || event.isPrimary || !gesture) return;
    gesture = undefined;
    setDrag(undefined);
  }
  document.addEventListener("pointerdown", cancelSwipeForMultitouch, { capture: true, passive: true });
  onCleanup(() => {
    clearTimeout(flightTimeout);
    document.removeEventListener("pointerdown", cancelSwipeForMultitouch, true);
  });

  function changeDraft(next: ReviewCardDraft): void {
    const updated = { ...drafts(), [card().id]: { ...draft(), ...next } };
    setDrafts(updated);
    saveReviewDrafts(props.draftKey, updated);
  }

  function focusContent(target: "card" | "summary"): void {
    requestAnimationFrame(() => {
      if (scroller?.isConnected) scroller.scrollTop = 0;
      const heading = target === "summary" ? summaryHeading : cardHeading;
      if (heading?.isConnected) heading.focus({ preventScroll: true });
    });
  }

  function openCard(position: number, motion: "back" | "next" | "ok" = "back"): void {
    if (position !== index() || phase() === "summary") setEntering(motion);
    visibleCardId = props.deck.cards[position]?.id ?? visibleCardId;
    setIndex(position);
    setMarking(false);
    setCommenting(false);
    setChoiceOpen(false);
    setDrawingOpen(false);
    setDrawingBusy(false);
    setEditorActive(false);
    setPhase("inspect");
    focusContent("card");
  }

  function summarize(): void {
    setPhase("summary");
    focusContent("summary");
  }

  function finishCard(verdict: "ok" | "fix" | "skip", motion: "next" | "ok" = "next"): void {
    if (locked() || drawingBusy() || (verdict === "fix" && !details().valid)) return;
    props.onAudioSfx?.(verdict === "ok" ? "reviewOk" : verdict === "fix" ? "reviewIssue" : "tap");
    changeDraft({ verdict });
    if (index() + 1 < props.deck.cards.length) openCard(index() + 1, motion);
    else summarize();
  }

  function startFix(withComment = false, focus = true): void {
    if (locked()) return;
    setMarking(false);
    setChoiceOpen(false);
    setCommenting(withComment || Boolean(draft().comment));
    setFixEnter(focus && !editingMedia());
    setPhase("fix");
    if (focus) requestAnimationFrame(() => {
      if (withComment && commentField?.isConnected) commentField.focus();
      else if (fixHeading?.isConnected) fixHeading.focus({ preventScroll: true });
    });
  }

  function updateDrawingMode(next: boolean): void {
    gesture = undefined;
    setDrag(undefined);
    if (next) {
      setMarking(false);
      setChoiceOpen(false);
    }
    setDrawingOpen(next);
    if (!next) setEditorActive(false);
  }

  function toggleDrawing(): void {
    if (locked() || flight() || drawingBusy()) return;
    updateDrawingMode(!editingMedia());
  }

  function toggleReason(reason: string): void {
    const reasons = draft().reasons ?? [];
    changeDraft({ reasons: reasons.includes(reason) ? reasons.filter(item => item !== reason) : [...reasons, reason] });
  }

  function onPointerDown(event: PointerEvent & { currentTarget: HTMLElement }): void {
    if (phase() !== "inspect" || locked() || flight() || editingMedia() || !event.isPrimary || event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest("button, a, input, textarea, select, summary, [data-review-no-swipe]")) return;
    setChoiceOpen(false);
    setEntering(undefined);
    gesture = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
      time: event.timeStamp, mode: "undecided", width: event.currentTarget.clientWidth };
  }

  function onPointerMove(event: PointerEvent & { currentTarget: HTMLElement }): void {
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    if (editingMedia()) { cancelPointer(event); return; }
    const dx = event.clientX - gesture.startX;
    const dy = event.clientY - gesture.startY;
    if (gesture.mode === "undecided" && Math.hypot(dx, dy) >= 9) {
      gesture.mode = Math.abs(dx) > Math.abs(dy) * 1.3 ? "horizontal" : "vertical";
      if (gesture.mode === "horizontal") event.currentTarget.setPointerCapture(event.pointerId);
    }
    if (gesture.mode === "horizontal") {
      setDrag(reviewSwipeMotion(dx, dy, event.timeStamp - gesture.time, gesture.width));
    }
  }

  function onPointerUp(event: PointerEvent): void {
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    const { startX, startY, time, width, mode } = gesture;
    gesture = undefined;
    const dx = event.clientX - startX;
    const dy = event.clientY - startY;
    const elapsed = event.timeStamp - time;
    const verdict = mode === "horizontal" && phase() === "inspect" && !locked() && !editingMedia()
      ? swipeVerdict(dx, dy, elapsed, width) : undefined;
    if (!verdict) { setDrag(undefined); return; }
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      completeSwipe(verdict);
      return;
    }
    setDrag(reviewSwipeMotion(dx, dy, elapsed, width));
    setFlight({ direction: verdict, width });
    flightTimeout = setTimeout(finishFlight, 260);
  }

  function cancelPointer(event: PointerEvent): void {
    if (gesture?.pointerId !== event.pointerId) return;
    gesture = undefined;
    setDrag(undefined);
  }

  function completeSwipe(verdict: ReviewSwipeDirection): void {
    setDrag(undefined);
    if (verdict === "ok") finishCard("ok", "ok");
    else startFix();
  }

  function finishFlight(): void {
    const current = flight();
    if (!current) return;
    clearTimeout(flightTimeout);
    setFlight(undefined);
    setEntering(current.direction);
    completeSwipe(current.direction);
  }

  function closeChoices(): void {
    setChoiceOpen(false);
    verdictButton?.focus({ preventScroll: true });
  }

  function back(): void {
    if (drawingBusy()) return;
    if (phase() === "fix") openCard(index());
    else if (index() > 0) openCard(index() - 1);
  }

  async function send(): Promise<void> {
    if (!review.canAnswer() || drawingBusy()) return;
    const deckId = props.deck.deckId;
    const sent = review.retryAvailable() ? await review.retry() : touched() && await review.answer(answers());
    if (sent) props.onAudioSfx?.("send");
    const latest = review.summary()?.deckId;
    if (sent && scroller?.isConnected && review.deck()?.deckId === deckId && (!latest || latest === deckId)) props.onClose();
  }

  const mainLabel = () => index() === props.deck.cards.length - 1 ? t("まとめへ", "To Summary") : t("次のカードへ", "Next Card");
  const remark = () => draft().verdict === "ok" ? "OK" : draft().verdict === "fix" ? t("指摘あり", "Needs Fix") : draft().verdict === "skip" ? t("あとで", "Later") : undefined;
  const reviewSummary = () => phase() === "summary" || props.deck.state !== "open" || review.retryAvailable();
  const paperHeading = () => card().ask || card().title;
  const primaryReasons = createMemo(() => card().options?.length ? [...new Set(card().options)] : reviewReasons(card()));
  const direction = () => flight()?.direction ?? drag()?.direction;
  const hasVisual = () => [card().before, ...card().show].some(asset => asset?.type === "image" || asset?.type === "html");

  return (
    <Show when={props.deck.cards.length} fallback={<p class="review-notice">{t("表示できる確認カードがありません。", "No review cards to display.")}</p>}>
      <div class="review-scroll" ref={scroller} data-phase={reviewSummary() ? "summary" : phase()} data-swipe={direction()}
        onKeyDown={event => {
        if (phase() !== "inspect" || locked() || flight() || editingMedia() || reviewSummary() || event.target !== cardHeading) return;
        if (event.key === "ArrowLeft") { event.preventDefault(); startFix(); }
        if (event.key === "ArrowRight") { event.preventDefault(); finishCard("ok"); }
      }}>
        <Show when={reviewSummary()} fallback={
          <Show when={card().id} keyed>{_id => (
            <>
              <div class="review-stack" data-fixing={phase() === "fix" ? "true" : undefined}
                data-dragging={drag() && !flight() ? "true" : undefined} data-swipe={direction()}
                data-flight={flight()?.direction} data-enter={entering()}
                data-compare={card().before ? "true" : undefined}
                onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
                onPointerCancel={cancelPointer} onLostPointerCapture={event => {
                  // タッチ開始点の暗黙のキャプチャをカードへ移した際、子の解除通知が先に届く。
                  if (event.target === event.currentTarget) cancelPointer(event);
                }}
                onPointerLeave={event => { if (gesture?.mode !== "horizontal") cancelPointer(event); }}>
                <Show when={direction()}>
                  <div class="review-swipe-stamp" aria-hidden="true" data-ready={drag()?.ready || flight() ? "true" : undefined}
                    style={{ "--review-stamp-fill": drag()?.intensity ?? 0 }}>
                    <Icon name={direction() === "ok" ? "check" : "pencil"} />
                    <span>{direction() === "ok" ? "OK" : t("指摘", "Issue")}</span>
                  </div>
                </Show>
                <article class="review-paper" aria-labelledby="review-card-heading"
                  style={{ "--review-drag-x": `${drag()?.x ?? 0}px`, "--review-drag-y": `${drag()?.y ?? 0}px`,
                    "--review-rotate": `${drag()?.rotation ?? 0}deg`,
                    "--review-exit-x": `${(flight()?.width ?? 0) * (flight()?.direction === "ok" ? 1.2 : -1.2)}px` }}
                  onAnimationEnd={event => {
                    if (event.target !== event.currentTarget) return;
                    if (event.animationName === "review-card-out") finishFlight();
                    if (event.animationName === "review-card-in") setEntering(undefined);
                  }}>
                  <div class="review-paper-meta" data-drawing={editingMedia() ? "true" : undefined}>
                    <span class="mono" aria-label={t(`${props.deck.cards.length}枚中${index() + 1}枚目`, `Card ${index() + 1} of ${props.deck.cards.length}`)}>
                      {String(index() + 1).padStart(2, "0")} / {String(props.deck.cards.length).padStart(2, "0")}
                    </span>
                    <span class="review-paper-rule" />
                    <div class="review-paper-history" ref={node => { setHistoryMount(node); }} />
                    <Show when={phase() === "fix" || remark()}>
                      <span class="review-side-tag" data-positive={phase() !== "fix" && draft().verdict === "ok" ? "true" : undefined}>
                        {phase() === "fix" ? t("指摘", "Issue") : remark()}
                      </span>
                    </Show>
                    <Show when={hasVisual()}>
                      <button class="review-draw-action" type="button" disabled={locked() || !!flight() || drawingBusy()}
                        aria-pressed={editingMedia() ? "true" : "false"} aria-label={editingMedia() ? t("描画を終了", "Finish drawing") : undefined}
                        onClick={toggleDrawing}>
                        <Icon name="pencil" />{editingMedia() ? t("描画中", "Drawing") : draft().drawing ? t("描き足す", "Edit Sketch") : t("描き込む", "Annotate")}
                      </button>
                    </Show>
                  </div>
                  <h3 id="review-card-heading" tabindex={phase() === "inspect" ? 0 : -1}
                    aria-keyshortcuts={phase() === "inspect" ? "ArrowLeft ArrowRight" : undefined}
                    ref={cardHeading}>{paperHeading()}</h3>
                  <Show when={card().ask && card().ask !== card().title && card().ask.length > 48}>
                    <p class="review-card-title">{card().title}</p>
                  </Show>
                  <ReviewMedia card={card()} demo={props.demo} pin={draft().pin} marking={marking()}
                    drawing={draft().drawing} drawingOpen={drawingOpen()} historyMount={historyMount()}
                    onDrawingOpenChange={open => { if (visibleCardId === _id) updateDrawingMode(open); }}
                    onDrawingBusyChange={busy => { if (visibleCardId === _id) setDrawingBusy(busy); }}
                    onEditorActiveChange={active => { if (visibleCardId === _id) setEditorActive(active); }}
                    canDraw={!locked() && !flight()} onDrawing={drawing => {
                      if (visibleCardId !== _id) return;
                      changeDraft({ drawing });
                      if (drawing && phase() === "inspect") startFix(false, false);
                    }}
                    loadAsset={review.loadAsset}
                    onPin={(pin, committed = true) => {
                      changeDraft({ pin });
                      if (pin && committed) setMarking(false);
                    }} />
                </article>
              </div>
              <Show when={phase() === "fix"}>
                <section class="review-fix" aria-label={t("指摘の内容", "Issue details")} data-pinned={draft().pin || draft().drawing ? "true" : undefined}
                  data-drawing={editingMedia() ? "true" : undefined} data-enter={fixEnter() ? "true" : undefined}>
                  <div class="review-fix-heading">
                    <h4 tabindex={-1} ref={fixHeading}>
                      <Show when={draft().pin} fallback={draft().drawing ? t("手描きの指摘", "Drawn Feedback") : t("どう直す？", "What needs fixing?")}>{pin => (
                        <><span>{t("指摘", "Issue")}</span> / <span title={reviewPinText(pin())}>{pin().label || t("位置指定", "Pinned spot")}</span></>
                      )}</Show>
                    </h4>
                    <Show when={draft().pin}>
                      <button type="button" class="review-remove-pin" onClick={() => changeDraft({ pin: undefined })}>{t("場所を解除", "Clear Pin")}</button>
                    </Show>
                  </div>
                  <div class="review-reasons" role="group" aria-label={t("修正候補", "Suggested reasons")} data-pair="true"
                    data-compact={primaryReasons().length === 3 ? "true" : undefined}>
                    <For each={primaryReasons()}>{reason =>
                      <ReasonButton reason={reason} selected={draft().reasons?.includes(reason) ?? false} onToggle={toggleReason} />
                    }</For>
                  </div>
                  <div class="review-fix-tools">
                    <Show when={hasVisual() && (marking() || !draft().pin) && !editingMedia()}>
                      <button class="action-button review-place-button" type="button" aria-pressed={marking() ? "true" : "false"} onClick={() => {
                        const next = !marking();
                        setMarking(next);
                        if (next) focusContent("card");
                      }}><Icon name="map-pin" />{marking() && draft().pin ? t("場所を確定", "Confirm Pin") : t("場所を指定", "Pin Spot")}</button>
                    </Show>
                    <Show when={marking()}><span role="status" class="visually-hidden">{t("確認したい場所を押す", "Tap the spot to pin")}</span></Show>
                    <Show when={card().options?.length}>
                      <details class="review-common">
                        <summary>{t("ほかの指摘", "Other reasons")}</summary>
                        <div class="review-reasons" role="group" aria-label={t("ほかの修正候補", "Other suggested reasons")}>
                          <For each={reviewReasons(card()).filter(reason => !card().options?.includes(reason))}>{reason =>
                            <ReasonButton reason={reason} selected={draft().reasons?.includes(reason) ?? false} onToggle={toggleReason} />
                          }</For>
                        </div>
                      </details>
                    </Show>
                    <Show when={commenting()} fallback={
                      <button type="button" class="action-button review-comment-button" onClick={() => {
                        setCommenting(true);
                        requestAnimationFrame(() => { if (commentField?.isConnected) commentField.focus(); });
                      }}><Icon name="pencil" />{t("コメントを追加", "Add Comment")}</button>
                    }>
                      <label class="review-comment">{t("コメント", "Comment")}
                        <textarea ref={commentField} rows={2} placeholder={t("必要なら書き足す", "Add details if needed")} maxlength={reviewCommentLimit(draft().pin, draft().drawing)}
                          value={draft().comment ?? ""} onInput={event => changeDraft({ comment: event.currentTarget.value })} />
                      </label>
                    </Show>
                    <Show when={(draft().comment?.length ?? 0) > reviewCommentLimit(draft().pin, draft().drawing)}>
                      <p class="error-message" role="status">{t("場所の情報を添えるため、コメントを少し短くしてください。", "Please shorten your comment slightly to leave room for pin details.")}</p>
                    </Show>
                  </div>
                </section>
              </Show>
            </>
          )}</Show>
        }>
          <section class="review-summary" aria-labelledby="review-summary-heading">
            <h3 id="review-summary-heading" tabindex={-1} ref={summaryHeading}>{finished() ? t("回答を送りました", "Review Sent") : t("確認のまとめ", "Review Summary")}</h3>
            <p class="review-counts">
              <span>OK <b>{verdictCounts("ok")}</b></span>
              <span>{t("指摘", "Issues")} <b>{verdictCounts("fix")}</b></span>
              <span>{t("あとで", "Later")} <b>{verdictCounts("skip")}</b></span>
            </p>
            <Show when={props.deck.state === "open" && !touched() && !review.retryAvailable()}>
              <p class="review-no-verdict">{t("送る回答がありません。カードを押して回答できます。", "No verdicts to send yet. Select a card to review it.")}</p>
            </Show>
            <ol>
              <For each={props.deck.cards}>{(entry, position) => {
                const answer = () => recordedAnswers().find(item => item.cardId === entry.id);
                return (
                  <li>
                    <Show when={!locked()} fallback={<p class="review-summary-label">
                      <span>{entry.title}</span><VerdictLabel verdict={answer()?.verdict} /></p>}>
                      <button type="button" class="review-summary-label" onClick={() => openCard(position())}>
                        <span>{entry.title}</span><VerdictLabel verdict={answer()?.verdict} />
                      </button>
                    </Show>
                    <Show when={answer()?.verdict === "fix"}>
                      <Show when={drafts()[entry.id]?.drawing || /(?:手描き(?:画像|座標|の指摘)|Hand-drawn annotation)/.test(answer()?.note ?? "")}>
                        <p class="review-summary-drawing"><Icon name="pencil" /> {t("手描きの指摘あり", "Includes drawn feedback")}</p>
                      </Show>
                      <Show when={answer()?.reasons?.length}><p>{answer()?.reasons?.map(reviewReasonLabel).join(" / ")}</p></Show>
                      <Show when={answer()?.note}><p class="review-summary-note">{answer()?.note}</p></Show>
                    </Show>
                  </li>
                );
              }}</For>
            </ol>
            <Show when={props.deck.state === "superseded" || props.deck.state === "dismissed"}>
              <p role="status">{t("この確認カードは閉じられました。", "This review deck has been closed.")}</p>
            </Show>
          </section>
        </Show>
      </div>
      <footer class="review-footer">
        <Show when={review.error()}><p class="error-message" role="alert">{review.error()}</p></Show>
        <Show when={review.outcome()}><p class="review-outcome" role="status">{review.outcome()}</p></Show>
        <Show when={reviewSummary()} fallback={
          <Show when={phase() === "fix"} fallback={
            <>
              <div class="review-shortcuts">
                <button type="button" disabled={index() === 0 || !!flight() || drawingBusy()} onClick={back}><Icon name="arrow-back-up" />{t("戻る", "Back")}</button>
                <button type="button" disabled={locked() || !!flight() || drawingBusy()} onClick={() => finishCard("skip")}>{t("あとで", "Later")}</button>
                <button type="button" ref={verdictButton} disabled={locked() || !!flight() || drawingBusy()} aria-controls="review-verdict-choices"
                  aria-expanded={choiceOpen() ? "true" : "false"} onClick={() => {
                    const opened = !choiceOpen();
                    setChoiceOpen(opened);
                    if (opened) requestAnimationFrame(() => firstChoice?.focus());
                  }}>{t("判定を選ぶ", "Choose Verdict")}</button>
                <Show when={choiceOpen()}>
                  <div class="review-choice-panel" id="review-verdict-choices" role="group" aria-label={t("カードの判定", "Card verdict")}
                    onKeyDown={event => {
                      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeChoices(); }
                    }}>
                    <button type="button" ref={firstChoice} onClick={() => finishCard("ok")}><Icon name="check" />OK</button>
                    <button type="button" onClick={() => startFix()}><Icon name="pencil" />{t("指摘", "Issue")}</button>
                  </div>
                </Show>
              </div>
            </>
          }>
            <div class="review-progress-bar">
              <button class="action-button" type="button" disabled={drawingBusy()} onClick={back}>{t("戻る", "Back")}</button>
              <button class="review-cut review-cut-ok" type="button" disabled={locked() || drawingBusy() || !details().valid}
                onClick={() => finishCard("fix")}>{mainLabel()}<Icon name="arrow-right" /></button>
            </div>
          </Show>
        }>
          <div class="review-progress-bar">
            <button class="action-button" type="button" onClick={props.onClose}>{finished() ? t("会話に戻る", "Back to Session") : t("閉じる", "Close")}</button>
            <Show when={props.deck.state === "open"}>
              <button class="review-cut review-cut-ok" type="button" disabled={!review.canAnswer() || (!touched() && !review.retryAvailable())}
                onClick={() => void send()}>{review.sending() ? t("送信中…", "Sending…") : review.retryAvailable() ? t("同じ回答を再送", "Resend Review") : t("回答を送る", "Send Review")}
                <Icon name="arrow-right" /></button>
            </Show>
          </div>
        </Show>
      </footer>
    </Show>
  );
}

function ReasonButton(props: { reason: string; selected: boolean; onToggle: (reason: string) => void }) {
  return <button class="review-reason" type="button" aria-pressed={props.selected ? "true" : "false"} onClick={() => props.onToggle(props.reason)}>
    <span>{reviewReasonLabel(props.reason)}</span><Show when={props.selected}><Icon name="check" /></Show>
  </button>;
}

function VerdictLabel(props: { verdict?: "ok" | "fix" | "skip" }) {
  return <span class="review-verdict-label" data-verdict={props.verdict}>
    {props.verdict === "ok" ? "OK" : props.verdict === "fix" ? t("指摘", "Issue") : t("あとで", "Later")}
  </span>;
}
