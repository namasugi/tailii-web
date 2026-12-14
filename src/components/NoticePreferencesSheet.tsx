import { For } from "@solidjs/web";
import { noticeCategories, type NoticeDisplay } from "../domain/notices";
import { t } from "../i18n/locale";

type Category = typeof noticeCategories[number];
type Kind = Category["kind"];

const groups = [...new Set(noticeCategories.map((category) => category.group))];
const choiceValues: readonly NoticeDisplay[] = ["bell", "quiet", "hidden"];

export interface NoticePreferencesSheetProps {
  preference: (kind: Kind) => NoticeDisplay;
  onPreference: (kind: Kind, display: NoticeDisplay) => void;
  onBack?: () => void;
  onClose?: () => void;
}

function choiceLabel(value: NoticeDisplay): string {
  switch (value) {
    case "bell": return t("ベル", "Bell");
    case "quiet": return t("静かに", "Quiet");
    case "hidden": return t("出さない", "Hidden");
  }
}

function choiceDescription(value: NoticeDisplay): string {
  switch (value) {
    case "bell": return t("ベルで知らせる", "Alert with bell badge");
    case "quiet": return t("一覧にだけ残す", "Keep in feed only");
    case "hidden": return t("一覧にも載せない", "Hide from feed");
  }
}

function groupLabel(group: string): string {
  switch (group) {
    case "更新とアプリ": return t("更新とアプリ", "Updates & App");
    case "タスクと Bot": return t("タスクと Bot", "Tasks & Bot");
    case "ホストの動き": return t("ホストの動き", "Host Activity");
    case "接続と通知": return t("接続と通知", "Connection & Alerts");
    case "会話の出来事": return t("会話の出来事", "Session Events");
    case "更新": return t("更新", "Updates");
    case "接続と機器": return t("接続と機器", "Connection & Devices");
    case "タスク": return t("タスク", "Tasks");
    default: return group;
  }
}

function categoryLabel(kind: Kind): string {
  switch (kind) {
    case "update": return t("更新", "Updates");
    case "appRelease": return t("アプリの新機能", "App Releases");
    case "taskSummary": return t("タスクのまとめ", "Task Summaries");
    case "tailiiBot": return t("Bot の知らせ", "Bot Notices");
    case "taskMerge": return t("タスクの取り込み", "Task Merges");
    case "cleanup": return t("自動の片付け", "Automatic Cleanup");
    case "deviceRegistration": return t("新しい端末の登録", "New Device Registration");
    case "transportFallback": return t("SSH への切り替え", "SSH Fallback");
    case "notificationUnavailable": return t("通知が届かない状態", "Notifications Unavailable");
    case "operationError": return t("操作のエラー", "Operation Errors");
  }
}

export function NoticePreferencesSheet(props: NoticePreferencesSheetProps) {
  return (
    <section class="preference-plane" aria-label={t("お知らせの設定", "Notice rules")}>
      <ul class="preference-legend">
        <For each={choiceValues}>
          {(value) => <li><strong>{choiceLabel(value)}</strong> {choiceDescription(value)}</li>}
        </For>
      </ul>
      <For each={groups}>
        {(group, index) => (
          <section class="preference-group">
            <h3><span aria-hidden="true">{["I", "II", "III", "IV"][index()]}</span>{groupLabel(group)}</h3>
            <For each={noticeCategories.filter((category) => category.group === group)}>
              {(category) => (
                <fieldset class="preference-category">
                  <legend>{categoryLabel(category.kind)}</legend>
                  <div class="preference-options">
                    <For each={choiceValues}>
                      {(value) => (
                        <label data-sheet-swipe-target="">
                          <input type="radio" name={"notice-" + category.kind} value={value} data-sheet-swipe-target=""
                            checked={props.preference(category.kind) === value}
                            disabled={category.kind === "deviceRegistration" && value === "hidden"}
                            onChange={(event) => {
                              if (event.currentTarget.checked) props.onPreference(category.kind, value);
                            }} />
                          <span>{choiceLabel(value)}</span>
                        </label>
                      )}
                    </For>
                  </div>
                </fieldset>
              )}
            </For>
          </section>
        )}
      </For>
    </section>
  );
}
