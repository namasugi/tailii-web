import { Show } from "@solidjs/web";
import { t } from "../i18n/locale";
import type { AppStore } from "../stores/appStore";
import "./reviewAutoSwitch.css";

type ReviewStore = AppStore["chat"]["review"];

export function ReviewAutoSwitch(props: { review: ReviewStore; compact?: boolean }) {
  return (
    <Show when={props.review.canSetAuto()}>
      <button class="review-auto" type="button" role="switch" aria-label={t("確認カードの自動生成", "Auto-generate review cards")} aria-checked={props.review.auto() ? "true" : "false"}
        onClick={() => props.review.setAuto(!props.review.auto())}>
        {props.compact ? t("自動", "Auto") : t("カード自動", "Auto Cards")} <span aria-hidden="true" class="review-switch" />
      </button>
    </Show>
  );
}
