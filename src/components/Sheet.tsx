import { createEffect, createMemo, createSignal, onSettled, useContext } from "solid-js";
import { Portal, type JSX } from "@solidjs/web";
import { t } from "../i18n/locale";
import { createPressOrigin } from "../motion/origin";
import { playSheetMorph, type MorphOrigin, type SheetMorph } from "../motion/sheetMorph";
import { motionAllowed, springCurve } from "../motion/spring";
import { SheetContext } from "./sheetContext";
import { bindSheetCancelGuard, BOTTOM_ANCHORED_SHEET_SELECTOR, isBackdropOutsideSheet } from "./sheetDismissGuard";
import { bindSheetSwipe } from "./sheetSwipe";

export type SheetDismiss = (after?: () => void) => boolean;

export interface SheetProps {
  title: string;
  onClose: () => void;
  actions?: JSX.Element;
  children: JSX.Element;
  class?: string;
  headerClass?: string;
  header?: (dismiss: SheetDismiss) => JSX.Element;
  returnFocus?: HTMLElement;
  dismissRef?: (dismiss: SheetDismiss) => void;
  swipeToDismiss?: true | "header";
  swipeDownToDismiss?: "header" | "when-body-fits";
  preventClose?: boolean;
  /** 同じダイアログをDOMに残し、広い画面では会話列に表示する。 */
  inPane?: () => boolean;
  /**
   * 開いた元の部品。そこから開いてそこへ閉じる。開くときと閉じるときに 1 回ずつ呼ぶ。
   * 省くと、直前に押した部品を元にする。false なら元の部品を使わず、既定の入り方にする。
   */
  origin?: (() => MorphOrigin | undefined) | false;
}

const openSheets: HTMLDialogElement[] = [];
const [topSheetElement, setTopSheetElement] = createSignal<HTMLDialogElement | undefined>(undefined);

export { topSheetElement };

function syncTopSheet(): void {
  setTopSheetElement(openSheets.at(-1));
}

export function registerTopLayerDialog(dialog: HTMLDialogElement): void {
  const index = openSheets.indexOf(dialog);
  if (index !== -1) openSheets.splice(index, 1);
  openSheets.push(dialog);
  syncTopSheet();
}

export function unregisterTopLayerDialog(dialog: HTMLDialogElement): void {
  const index = openSheets.indexOf(dialog);
  if (index === -1) return;
  openSheets.splice(index, 1);
  syncTopSheet();
}

export function isTopSheet(dialog: Element | null | undefined): boolean {
  return !!dialog && openSheets.at(-1) === dialog;
}

export function isSheetInteractive(dialog: Element | null | undefined): boolean {
  return isTopSheet(dialog) || (!openSheets.length && !!dialog?.matches("dialog[open][data-in-pane]"));
}

export function isSheetBackgroundVisible(): boolean {
  if (!openSheets.length) return true;
  const [sheet] = openSheets;
  return openSheets.length === 1 && (sheet?.dataset.motion === "exit" || sheet?.dataset.swipe === "exit");
}

export function Sheet(props: SheetProps) {
  let dialog!: HTMLDialogElement;
  let header!: HTMLElement;
  let body!: HTMLDivElement;
  let opener: HTMLElement | undefined;
  let closing: (() => void) | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let beganOnBackdrop = false;
  let swipe: ReturnType<typeof bindSheetSwipe> | undefined;
  let cancelGuard: ReturnType<typeof bindSheetCancelGuard> | undefined;
  let previewingBackground = false;
  let revealedBackground = false;
  let morph: SheetMorph | undefined;
  const pressOrigin = createPressOrigin();
  const sheetOrigin = () => props.origin === false ? undefined : (props.origin ?? pressOrigin)();
  const context = useContext(SheetContext);
  const revealBackground = context?.revealBackground;

  function isLastSheet(): boolean {
    return openSheets.length === 1 && isTopSheet(dialog);
  }

  function restoreFocus(): void {
    // 開き直したシートと親シートのフォーカスを奪わない。
    queueMicrotask(() => {
      if (!opener?.isConnected) return;
      if (dialog.hasAttribute("data-in-pane") && document.activeElement !== document.body) return;
      const owner = opener.closest("dialog");
      if (owner ? isSheetInteractive(owner) : !openSheets.length) opener.focus({ preventScroll: true });
    });
  }

  function closeDialog(): boolean {
    const revealsBackground = isLastSheet() && !revealedBackground;
    if (dialog.open) dialog.close();
    unregisterTopLayerDialog(dialog);
    return revealsBackground;
  }

  function revealAfterClose(): void {
    // 外部の状態更新で直接閉じた場合も、次のシートがないときは一覧が見える。
    queueMicrotask(() => {
      if (!openSheets.length) revealBackground?.("dismiss");
    });
  }

  function finish(): void {
    const after = closing;
    if (!after) return;
    closing = undefined;
    clearTimeout(timeout);
    const revealsBackground = closeDialog();
    after();
    if (revealsBackground) revealAfterClose();
  }

  function resetMorph(): void {
    const active = morph;
    morph = undefined;
    active?.finish();
    delete dialog.dataset.motion;
    delete dialog.dataset.morph;
  }

  const dismiss: SheetDismiss = (after) => {
    if (!dialog?.open) return false;
    if (closing) return false;
    if (props.preventClose && !after) return false;
    closing = after ?? props.onClose;
    if (isLastSheet() && (!after || previewingBackground)) {
      revealedBackground = true;
      revealBackground?.("dismiss");
    }
    if (!motionAllowed()) {
      finish();
      return true;
    }
    header.inert = true;
    body.inert = true;
    // 指で払って閉じるときは、スタイル側のばねが終わるまで待つ。
    let wait = Math.max(240, springCurve("close").duration + 60);
    if (!swipe?.startExit()) {
      wait = 240;
      // 開く途中なら今の位置から巻き戻し、開き切っていれば元の部品へ閉じる。
      const rewind = morph?.reverse();
      if (rewind) {
        void rewind.closed.then(finish);
        wait = rewind.duration + 120;
      } else {
        resetMorph();
        // 既定の閉じ方（CSS）が先に始まらないよう、印を付けてから位置を測る。
        dialog.dataset.morph = "";
        morph = playSheetMorph({ dialog, header, body }, sheetOrigin(), "exit");
        if (morph) {
          dialog.dataset.morph = morph.kind ?? "";
          void morph.done.then(finish);
          wait = morph.duration + 120;
        } else {
          delete dialog.dataset.morph;
          if (dialog.hasAttribute("data-in-pane")) {
            finish();
            return true;
          }
        }
      }
      dialog.dataset.motion = "exit";
    }
    // モーションが途中で無効になった場合や、背景タブに移った場合も閉じる。
    timeout = setTimeout(finish, wait);
    return true;
  };

  function outside(event: MouseEvent): boolean {
    return isBackdropOutsideSheet({
      targetIsDialog: event.target === dialog,
      clientX: event.clientX,
      clientY: event.clientY,
      rect: dialog.getBoundingClientRect(),
      viewportWidth: window.innerWidth,
      keyboardOpen: document.documentElement.hasAttribute("data-tailii-keyboard"),
      isBottomAnchored: dialog.matches(BOTTOM_ANCHORED_SHEET_SELECTOR),
    });
  }

  function present(inPane: boolean): void {
    dialog.toggleAttribute("data-in-pane", inPane);
    if (inPane) {
      // show() だと会話を切り替えるたびに一覧からフォーカスが移る。
      dialog.open = true;
      dialog.setAttribute("role", "region");
      unregisterTopLayerDialog(dialog);
    } else {
      dialog.removeAttribute("role");
      dialog.showModal();
      registerTopLayerDialog(dialog);
    }
  }

  // 会話自身の登録・解除でこの切り替えを繰り返さない。
  const coveredByAnotherSheet = createMemo(() => {
    const top = props.inPane ? topSheetElement() : undefined;
    return !!top && top !== dialog;
  });
  createEffect(() => props.inPane && { inPane: props.inPane(), covered: coveredByAnotherSheet() }, (layout) => {
    if (!layout || !dialog?.open) return;
    const { inPane, covered } = layout;
    if (inPane === dialog.hasAttribute("data-in-pane")) {
      // 設定などが最前面に来たら、会話を開き切ってから隠す。
      // 尻尾のための途中なら、設定より上に前景 canvas を出す予約も取り消す。
      if (inPane && covered && !closing) resetMorph();
      return;
    }
    if (closing) {
      finish();
      return;
    }
    resetMorph();
    // 子シートやグローバル設定が閉じた時点で親の会話をモーダルに戻す。
    if (!inPane && covered) return;

    const active = document.activeElement;
    swipe?.reset();
    dialog.close();
    present(inPane);
    if (active instanceof HTMLElement && active !== document.activeElement
      && (dialog.contains(active) || isTopSheet(active.closest("dialog")))) {
      active.focus({ preventScroll: true });
    }
  });

  onSettled(() => {
    if (!dialog?.isConnected) return;
    const active = document.activeElement;
    opener = props.returnFocus ?? (active instanceof HTMLElement ? active : undefined);
    const inPane = props.inPane?.() ?? false;
    const origin = sheetOrigin();
    cancelGuard = bindSheetCancelGuard(dialog);
    present(inPane);
    // 元の部品が分かるときはそこから開く。分からないときは既定の入り方にする。
    const covered = inPane && openSheets.length > 0;
    if (covered) origin?.tail?.rest();
    const entering = covered ? undefined : playSheetMorph({ dialog, header, body }, origin, "enter");
    if (entering) {
      morph = entering;
      dialog.dataset.morph = entering.kind ?? "";
      dialog.dataset.motion = "enter";
      void entering.done.then(() => {
        if (morph !== entering || closing) return;
        morph = undefined;
        delete dialog.dataset.morph;
        if (dialog.dataset.motion === "enter") delete dialog.dataset.motion;
      });
    } else if (!inPane && motionAllowed()) {
      dialog.dataset.motion = "enter";
    }
    const onLayoutResize = () => {
      // 切り抜きと前景 canvas は開始時の位置に合わせている。
      if (closing) finish();
      else {
        resetMorph();
        swipe?.reset();
      }
    };
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const onMotionPreference = (event: MediaQueryListEvent) => { if (event.matches) onLayoutResize(); };
    let layoutResize: ResizeObserver | undefined;
    if (props.inPane) {
      let width = dialog.offsetWidth;
      let height = dialog.offsetHeight;
      layoutResize = new ResizeObserver(() => {
        if (!dialog.open || (width === dialog.offsetWidth && height === dialog.offsetHeight)) return;
        width = dialog.offsetWidth;
        height = dialog.offsetHeight;
        onLayoutResize();
      });
      // キーボードなどでビューポートのままシート本体の高さだけが変わる場合も拾う。
      layoutResize.observe(dialog);
      window.addEventListener("resize", onLayoutResize);
      reducedMotion?.addEventListener("change", onMotionPreference);
    }
    let bodyFitsRaf: number | undefined;
    const syncBodyFits = () => {
      if (!body.isConnected) return;
      const fits = body.scrollHeight <= body.clientHeight + 1;
      if (body.hasAttribute("data-sheet-body-fits") !== fits) {
        body.toggleAttribute("data-sheet-body-fits", fits);
      }
    };
    const updateBodyFits = () => {
      if (bodyFitsRaf !== undefined) return;
      bodyFitsRaf = requestAnimationFrame(() => {
        bodyFitsRaf = undefined;
        syncBodyFits();
      });
    };
    const bodyResize = props.swipeDownToDismiss === "when-body-fits" ? new ResizeObserver(updateBodyFits) : undefined;
    const bodyMutation = props.swipeDownToDismiss === "when-body-fits"
      ? new MutationObserver(records => {
        if (records.every(r => r.type === "attributes" && r.target === body && r.attributeName === "data-sheet-body-fits")) return;
        updateBodyFits();
      })
      : undefined;
    bodyResize?.observe(body);
    if (bodyMutation) {
      bodyMutation.observe(body, { childList: true, subtree: true, attributes: true });
      syncBodyFits();
    }
    if (props.swipeToDismiss) swipe = bindSheetSwipe(
      dialog, props.swipeToDismiss === "header" ? header : dialog,
      () => !closing && !props.preventClose && isTopSheet(dialog), dismiss,
      (progress) => {
        if (progress !== undefined) {
          // 開く途中で引き始めたら、開き切った姿から指に付ける。
          if (morph && !closing) morph.finish();
          if (!isLastSheet()) return;
          previewingBackground = true;
          revealBackground?.(progress);
        } else if (previewingBackground) {
          previewingBackground = false;
          revealBackground?.("cancel");
        }
      },
      props.swipeDownToDismiss ? target => header.contains(target)
        || (body.hasAttribute("data-sheet-body-fits") && body.contains(target) && body.scrollHeight <= body.clientHeight + 1)
        : undefined,
    );
    props.dismissRef?.(dismiss);
    return () => {
      clearTimeout(timeout);
      if (bodyFitsRaf !== undefined) cancelAnimationFrame(bodyFitsRaf);
      closing = undefined;
      // 外部の状態更新で途中のまま片付けるときも、動きの後始末（舞台の尻尾を戻すなど）を済ませる。
      resetMorph();
      layoutResize?.disconnect();
      if (props.inPane) {
        window.removeEventListener("resize", onLayoutResize);
        reducedMotion?.removeEventListener("change", onMotionPreference);
      }
      bodyResize?.disconnect();
      bodyMutation?.disconnect();
      swipe?.dispose();
      cancelGuard?.dispose();
      cancelGuard = undefined;
      if (closeDialog()) revealAfterClose();
      restoreFocus();
    };
  });

  const content = () => (
    <dialog
      ref={dialog}
      aria-label={props.title}
      class={["sheet", props.class]}
      data-swipe-dismiss={props.swipeToDismiss === true ? "sheet" : props.swipeToDismiss}
      data-swipe-down={props.swipeDownToDismiss ? "" : undefined}
      onCancel={(event) => {
        event.preventDefault();
        if (cancelGuard?.shouldSuppressCancel()) return;
        dismiss();
      }}
      onPointerDown={(event) => { beganOnBackdrop = outside(event); }}
      onPointerCancel={() => { beganOnBackdrop = false; }}
      onClick={(event) => {
        if (beganOnBackdrop && outside(event)) dismiss();
        beganOnBackdrop = false;
      }}
      onTransitionEnd={(event) => {
        if (event.target === dialog && event.propertyName === "transform" && dialog.dataset.swipe === "exit") finish();
      }}
      onAnimationEnd={(event) => {
        if (event.target !== dialog) return;
        if (event.animationName === "tailii-sheet-exit") finish();
        else if ((event.animationName === "tailii-sheet-enter" || event.animationName === "img-preview-in") && dialog.dataset.motion === "enter") {
          delete dialog.dataset.motion;
        }
      }}
      onAnimationCancel={(event) => {
        if (event.target !== dialog) return;
        if (event.animationName === "tailii-sheet-exit") finish();
        else if ((event.animationName === "tailii-sheet-enter" || event.animationName === "img-preview-in") && dialog.dataset.motion === "enter") {
          delete dialog.dataset.motion;
        }
      }}
    >
      <header class={props.headerClass ?? "sheet-header"} ref={header} data-sheet-header="">
        {props.header ? props.header(dismiss) : <>
          <h2>{props.title}</h2>
          <div class="sheet-actions">
            {props.actions}
            <button class="icon-button" aria-label={t("閉じる", "Close")} autofocus onClick={() => dismiss()}>×</button>
          </div>
        </>}
      </header>
      <div class="sheet-body" ref={body}>{props.children}</div>
    </dialog>
  );
  return props.inPane ? content() : <Portal>{content()}</Portal>;
}
