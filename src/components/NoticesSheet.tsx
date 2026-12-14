import { createMemo, createSignal } from "solid-js";
import { Show } from "@solidjs/web";
import { VList } from "virtua/solid";
import { formatNoticeTimestamp, type NoticeRow } from "../domain/notices";
import { t } from "../i18n/locale";
import { WoodblockSeal } from "./WoodblockSeal";

export interface NoticesSheetProps {
  rows: readonly NoticeRow[];
  unreadIds: ReadonlySet<string>;
  hiddenCategoryCount: number;
  canUpdate: (row: NoticeRow) => boolean;
  onUpdate: (row: NoticeRow) => void;
  onPreferences: () => void;
  onClose?: () => void;
}

function webLink(value: string | undefined): string | undefined {
  if (!value) return;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" || url.protocol === "http:") return url.href;
  } catch { /* 無効なリンクは表示しない。 */ }
}

function releaseNotes(row: NoticeRow): string | undefined {
  const version = row.version?.trim().replace(/^(?:rust-)?v(?=\d)/, "");
  const tag = version ? encodeURIComponent(version) : "";
  switch (row.target) {
    case "claude":
      return "https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md" + (tag ? "#" + tag.replaceAll(".", "") : "");
    case "codex":
      return "https://github.com/openai/codex/releases" + (tag ? "/tag/rust-v" + tag : "");
    case "host":
      return "https://github.com/namasugi/tailii-host/releases" + (tag ? "/tag/v" + tag : "");
  }
}

export function NoticesSheet(props: NoticesSheetProps) {
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set());
  const latestByTarget = createMemo(() => {
    const latest = new Map<NoticeRow["target"], string>();
    for (const row of props.rows) {
      if (row.kind === "update" && row.target && !latest.has(row.target)) latest.set(row.target, row.id);
    }
    return latest;
  });
  const toggleExpanded = (id: string) => setExpanded((previous) => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  return (
    <section class="notices-plane" aria-label={t("瓦版", "Notice Feed")}>
      <header class="notice-masthead">
        <h2 class="mono">{t("瓦版 // DISPATCH", "FEED // DISPATCH")}</h2>
        <WoodblockSeal glyph="報" class="notice-stamp" />
      </header>
      <Show when={props.rows.length} fallback={<p class="empty-state">{t("お知らせはありません", "No notices")}</p>}>
        <VList data={props.rows} style={{ height: "min(66dvh, 520px)" }}>
          {(row, index) => (
            <article class="notice-row" data-unread={props.unreadIds.has(row.id) || row.unread ? "true" : "false"}>
              <button class="notice-summary" aria-expanded={expanded().has(row.id) ? "true" : "false"} data-sheet-swipe-target="" onClick={() => toggleExpanded(row.id)}>
                <span class="notice-number" aria-hidden="true">{String(index() + 1).padStart(2, "0")}</span>
                <span class="notice-title">
                  <Show when={props.unreadIds.has(row.id) || row.unread}>
                    <span class="unread-dot" role="img" aria-label={t("未読", "Unread")} />
                  </Show>
                  {row.title}
                </span>
                <span class="mono muted">{formatNoticeTimestamp(row.timestamp)}</span>
                <span aria-hidden="true">{expanded().has(row.id) ? "−" : "+"}</span>
              </button>
              <Show when={expanded().has(row.id)}>
                <div class="notice-details">
                  <Show when={row.body}>{(body) => <p>{body()}</p>}</Show>
                  <Show when={row.version}><p class="mono">{t("版", "v")} {row.version}</p></Show>
                  <Show when={row.start}><p>{row.start === "automatic" ? t("自動更新", "Automatic update") : t("手動更新", "Manual update")}</p></Show>
                  <Show when={latestByTarget().get(row.target) === row.id && (row.target === "claude" || row.target === "codex") &&
                    row.canUpdate && (row.state === "available" || row.state === "failed")}>
                    <button class="action-button" disabled={!props.canUpdate(row)}
                      onClick={() => props.onUpdate(row)}>{row.state === "failed" ? t("再試行", "Retry") : t("更新", "Update")}</button>
                  </Show>
                  <Show when={webLink(row.updateUrl)}>
                    {(url) => <a class="action-button" href={url()} target="_blank" rel="noopener noreferrer">{row.kind === "appRelease" ? t("リリース情報", "Release Info") : t("更新方法", "How to Update")}</a>}
                  </Show>
                  <Show when={releaseNotes(row)}>
                    {(url) => <a class="action-button" href={url()} target="_blank" rel="noopener noreferrer">{t("リリースノート", "Release Notes")}</a>}
                  </Show>
                </div>
              </Show>
            </article>
          )}
        </VList>
      </Show>
      <Show when={props.hiddenCategoryCount > 0}>
        <div class="notice-hidden-summary">
          <p class="muted">{t(`${props.hiddenCategoryCount} 種類を非表示にしています`, `${props.hiddenCategoryCount} categories hidden`)}</p>
          <button class="action-button" onClick={() => props.onPreferences()}>{t("配電盤を開く", "Open Rules")}</button>
        </div>
      </Show>
    </section>
  );
}
