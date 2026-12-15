import { For, Show } from "@solidjs/web";
import { createSignal } from "solid-js";
import {
  SFX_CATALOG,
  SFX_IDS,
  VOICE_CATALOG,
  VOICE_IDS,
  type SfxId,
  type VoiceId,
} from "../audio/catalog";
import { locale, setLocale, t, type Locale } from "../i18n/locale";
import type { AudioEventTriggers, AudioStore } from "../stores/audioStore";
import type { WebUpdateStatus } from "../protocol/messages";
import { ApiIcon } from "./ApiIcon";
import { UiIcon } from "./UiIcon";
import "./settingsSheet.css";

export interface SettingsSheetProps {
  audio: AudioStore;
  onOpenAuth?: () => void;
  /** Web サーバーの版と更新の状態。見張り役つき（`tailii web` から起動）のときだけ節を出す。 */
  webUpdate?: WebUpdateStatus;
  onSetWebAutoUpdate?: (autoUpdate: boolean) => void;
}

/** 設定の「Web クライアントの更新」の節に出す、いまの状態の 1 行。 */
export function webUpdateSummary(status: WebUpdateStatus): string {
  const latest = status.latestVersion ?? "";
  switch (status.state) {
    case "available":
      return t(`新しい版 ${latest} があります。お知らせから更新できます。`, `Version ${latest} is available. Update from Notices.`);
    case "ready":
      return t(
        `新しい版 ${latest} を取得済みです。どの画面もつないでいないときに入れ替えます。`,
        `Version ${latest} is downloaded and will be swapped in when no browser is connected.`,
      );
    case "updating":
      return t("更新しています…", "Updating…");
    case "failed":
      return t(`${latest || "新しい版"} への更新に失敗しました。お知らせから再試行できます。`, `Failed to update${latest ? " to " + latest : ""}. Retry from Notices.`);
    case "needsHost":
      return t(
        `新しい版 ${latest} には tailii-host ${status.requiredHost ?? "?"} 以降が必要です。`,
        `Version ${latest} requires tailii-host ${status.requiredHost ?? "?"} or later.`,
      );
    default:
      return t("最新の版です。", "Up to date.");
  }
}

const PREVIEW_SFX: readonly SfxId[] = [
  "tap",
  "send",
  "complete",
  "approval",
  "question",
  "error",
  "pin",
  "reviewOk",
];

const PREVIEW_VOICES: readonly VoiceId[] = [
  "greet",
  "approval",
  "question",
  "complete",
  "error",
  "stand",
  "lie",
];

const TRIGGER_KEYS: readonly (keyof AudioEventTriggers)[] = [
  "approval",
  "question",
  "complete",
  "error",
  "interaction",
  "notice",
  "connection",
];

function triggerLabel(key: keyof AudioEventTriggers): string {
  switch (key) {
    case "approval": return t("承認待ち", "Approvals");
    case "question": return t("質問待ち", "Questions");
    case "complete": return t("作業完了", "Task completed");
    case "error": return t("エラー発生", "Errors");
    case "interaction": return t("九尾の操作・ピン留め", "Kyubi & pins");
    case "notice": return t("お知らせ・確認カード", "Notices & reviews");
    case "connection": return t("接続・切断", "Connection changes");
  }
}

function sfxLabel(id: SfxId): string {
  const spec = SFX_CATALOG[id];
  return locale() === "en" ? spec.labelEn : spec.labelJa;
}

function voiceLabel(id: VoiceId): string {
  const spec = VOICE_CATALOG[id];
  return locale() === "en" ? spec.labelEn : spec.labelJa;
}

export function SettingsSheet(props: SettingsSheetProps) {
  const audio = props.audio;
  const [reloading, setReloading] = createSignal(false);
  const [activeVoiceId, setActiveVoiceId] = createSignal<VoiceId | undefined>(undefined);
  const [lastPreviewMissing, setLastPreviewMissing] = createSignal(false);

  const prefs = () => audio.preferences();
  const sfxPercent = () => Math.round(prefs().sfxVolume * 100);
  const voicePercent = () => Math.round(prefs().voiceVolume * 100);
  const sfxCount = () => audio.sfxAssetCount();
  const voiceCount = () => audio.voiceAssetCount(locale());

  const activeSubtitle = () => {
    const id = activeVoiceId();
    if (!id) return undefined;
    return VOICE_CATALOG[id].text[locale()];
  };

  function chooseLocale(next: Locale): void {
    setLocale(next);
    void audio.playSfx("tap");
  }

  function toggleSfx(): void {
    const next = !prefs().sfxEnabled;
    audio.setSfxEnabled(next);
    if (next) void audio.playSfx("tap", { force: true });
  }

  function toggleVoice(): void {
    const next = !prefs().voiceEnabled;
    audio.setVoiceEnabled(next);
    void audio.playSfx("tap");
  }

  function toggleTrigger(key: keyof AudioEventTriggers): void {
    audio.setTrigger(key, !prefs().triggers[key]);
    void audio.playSfx("tap");
  }

  async function previewVoice(id: VoiceId): Promise<void> {
    setActiveVoiceId(id);
    const result = await audio.playVoice(id, { force: true });
    setLastPreviewMissing(result.source === "missing");
  }

  function stopPreview(): void {
    audio.stopVoice();
    setActiveVoiceId(undefined);
    setLastPreviewMissing(false);
  }

  async function reloadAssets(): Promise<void> {
    if (reloading()) return;
    setReloading(true);
    try {
      await audio.reloadManifest();
    } finally {
      setReloading(false);
    }
  }

  return (
    <section class="settings-plane" aria-label={t("環境設定", "Preferences")}>
      <header class="settings-hero">
        <div class="settings-outline" aria-hidden="true">{locale() === "en" ? "FX" : "音"}</div>
        <svg class="settings-wave" viewBox="0 0 320 56" preserveAspectRatio="none" aria-hidden="true">
          <path
            d="M0 32H44L54 16L66 44L78 10L90 48L102 22L114 38L126 32H172L182 20L194 42L206 14L218 46L230 24L240 32H320"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            vector-effect="non-scaling-stroke"
          />
        </svg>
        <p class="mono">TAILII // PREFS</p>
        <h2>{t("環境設定", "Preferences")}</h2>
      </header>

      <div class="settings-sections">
        <Show when={props.onOpenAuth}>
          {(openAuth) => (
            <section class="settings-section" aria-labelledby="settings-auth-heading">
              <div class="settings-section-head">
                <h3 id="settings-auth-heading">
                  <span class="mono settings-index" aria-hidden="true">00</span>
                  {t("アカウント・MCP 認証", "Account & MCP Auth")}
                </h3>
                <span class="settings-badge mono">OAUTH</span>
              </div>
              <button
                type="button"
                class="settings-auth-entry"
                onClick={() => openAuth()()}
              >
                <span class="settings-auth-kanji" aria-hidden="true">鍵</span>
                <span class="settings-auth-entry-copy">
                  <strong>CLAUDE / CODEX / AGY / MCP</strong>
                </span>
                <ApiIcon name="arrow-up-right" size={17} />
              </button>
            </section>
          )}
        </Show>
        <section class="settings-section" aria-labelledby="settings-lang-heading">
          <div class="settings-section-head">
            <h3 id="settings-lang-heading">
              <span class="mono settings-index" aria-hidden="true">01</span>
              {t("言語", "Language")}
            </h3>
            <span class="settings-badge mono">{locale().toUpperCase()}</span>
          </div>
          <div class="connection-lever settings-lever" role="group" aria-label={t("表示言語", "Display language")}>
            <button
              type="button"
              aria-pressed={locale() === "ja" ? "true" : "false"}
              onClick={() => chooseLocale("ja")}
            >
              日本語
            </button>
            <button
              type="button"
              aria-pressed={locale() === "en" ? "true" : "false"}
              onClick={() => chooseLocale("en")}
            >
              English
            </button>
          </div>
          <p class="settings-hint">
            {t("表示言語と九尾の音声言語を切り替えます。", "Switches UI copy and Kyubi voice language.")}
          </p>
        </section>

        <section class="settings-section" aria-labelledby="settings-sfx-heading">
          <div class="settings-section-head">
            <h3 id="settings-sfx-heading">
              <span class="mono settings-index" aria-hidden="true">02</span>
              {t("効果音", "Sound Effects")}
            </h3>
            <button
              type="button"
              class="settings-switch"
              aria-pressed={prefs().sfxEnabled ? "true" : "false"}
              onClick={toggleSfx}
            >
              <UiIcon name={prefs().sfxEnabled ? "volume" : "volume-mute"} size={15} />
              <span class="mono">{prefs().sfxEnabled ? "ON" : "OFF"}</span>
            </button>
          </div>

          <div class="settings-slider-row" data-sheet-no-swipe="" data-disabled={!prefs().sfxEnabled ? "true" : undefined}>
            <label for="settings-sfx-volume">{t("音量", "Volume")}</label>
            <input
              id="settings-sfx-volume"
              class="settings-range"
              type="range"
              min="0"
              max="100"
              step="1"
              value={sfxPercent()}
              data-sheet-no-swipe=""
              aria-label={t("効果音の音量", "Sound effects volume")}
              onInput={(event) => audio.setSfxVolume(Number(event.currentTarget.value) / 100)}
            />
            <span class="mono settings-volume-value">{sfxPercent()}%</span>
          </div>

          <div class="settings-asset-bar">
            <span class="settings-source-badge mono" data-source={sfxCount() > 0 ? "asset" : "synth"}>
              {sfxCount() > 0 ? t(`音声アセット (${sfxCount()}/${SFX_IDS.length})`, `Audio (${sfxCount()}/${SFX_IDS.length})`) : "Web Audio Synth"}
            </span>
            <Show when={sfxCount() === 0}>
              <span class="settings-asset-note">
                {t("Web Audio 合成音で自動再生されます。", "Synthesized effects are active automatically.")}
              </span>
            </Show>
          </div>

          <div class="settings-chip-group" role="group" aria-label={t("効果音の試聴", "Test sound effects")}>
            <For each={PREVIEW_SFX}>
              {(id) => (
                <button
                  type="button"
                  class="settings-chip"
                  onClick={() => void audio.playSfx(id, { force: true })}
                >
                  <ApiIcon name="player-play" size={13} />
                  <span>{sfxLabel(id)}</span>
                </button>
              )}
            </For>
          </div>
        </section>

        <section class="settings-section" aria-labelledby="settings-voice-heading">
          <div class="settings-section-head">
            <h3 id="settings-voice-heading">
              <span class="mono settings-index" aria-hidden="true">03</span>
              {t("九尾の音声", "Kyubi Voice")}
            </h3>
            <button
              type="button"
              class="settings-switch"
              aria-pressed={prefs().voiceEnabled ? "true" : "false"}
              onClick={toggleVoice}
            >
              <UiIcon name={prefs().voiceEnabled ? "audio" : "volume-mute"} size={15} />
              <span class="mono">{prefs().voiceEnabled ? "ON" : "OFF"}</span>
            </button>
          </div>

          <div class="settings-slider-row" data-sheet-no-swipe="" data-disabled={!prefs().voiceEnabled ? "true" : undefined}>
            <label for="settings-voice-volume">{t("音量", "Volume")}</label>
            <input
              id="settings-voice-volume"
              class="settings-range"
              type="range"
              min="0"
              max="100"
              step="1"
              value={voicePercent()}
              data-sheet-no-swipe=""
              aria-label={t("九尾の音声の音量", "Kyubi voice volume")}
              onInput={(event) => audio.setVoiceVolume(Number(event.currentTarget.value) / 100)}
            />
            <span class="mono settings-volume-value">{voicePercent()}%</span>
          </div>

          <div class="settings-voice-status" data-empty={voiceCount() === 0 ? "true" : undefined}>
            <div class="settings-voice-status-head">
              <span class="mono settings-source-badge" data-source={voiceCount() > 0 ? "asset" : "missing"}>
                {t(`音声 (${locale().toUpperCase()}) ${voiceCount()}/${VOICE_IDS.length}`, `Voice (${locale().toUpperCase()}) ${voiceCount()}/${VOICE_IDS.length}`)}
              </span>
              <button
                type="button"
                class="settings-reload-button"
                disabled={reloading()}
                onClick={() => void reloadAssets()}
              >
                <ApiIcon name={reloading() ? "loader-2" : "refresh"} size={14} class={reloading() ? "settings-spin" : undefined} />
                <span>{t("再読み込み", "Reload")}</span>
              </button>
            </div>
            <Show when={voiceCount() === 0}>
              <p class="settings-hint">
                {t(
                  "音声アセットが読み込めないため、字幕と口パクのみで応答します。",
                  "Voice assets are unavailable; captions and lip-sync remain active.",
                )}
              </p>
            </Show>
          </div>

          <div class="settings-subsection">
            <h4 class="settings-subhead">{t("音声・効果音の通知イベント", "Event Triggers")}</h4>
            <div class="settings-trigger-grid" role="group" aria-label={t("通知イベントの切り替え", "Toggle event triggers")}>
              <For each={TRIGGER_KEYS}>
                {(key) => (
                  <button
                    type="button"
                    class="settings-trigger-pill"
                    aria-pressed={prefs().triggers[key] ? "true" : "false"}
                    onClick={() => toggleTrigger(key)}
                  >
                    <span class="settings-trigger-dot" aria-hidden="true" />
                    <span>{triggerLabel(key)}</span>
                  </button>
                )}
              </For>
            </div>
          </div>

          <div class="settings-subsection">
            <div class="settings-preview-head">
              <h4 class="settings-subhead">{t("九尾のボイス試聴", "Voice Preview")}</h4>
              <button type="button" class="settings-stop-button" onClick={stopPreview}>
                <ApiIcon name="player-stop" size={13} />
                <span>{t("停止", "Stop")}</span>
              </button>
            </div>
            <div class="settings-chip-group" role="group" aria-label={t("九尾のボイスを試聴", "Preview Kyubi voice lines")}>
              <For each={PREVIEW_VOICES}>
                {(id) => (
                  <button
                    type="button"
                    class="settings-chip settings-voice-chip"
                    data-active={activeVoiceId() === id ? "true" : undefined}
                    onClick={() => void previewVoice(id)}
                  >
                    <ApiIcon name="player-play" size={13} />
                    <span>{voiceLabel(id)}</span>
                  </button>
                )}
              </For>
            </div>
            <Show when={activeSubtitle()}>
              {(line) => (
                <div class="settings-subtitle" role="status" aria-live="polite">
                  <span class="mono settings-subtitle-tag">KYUBI</span>
                  <p>
                    {locale() === "en" ? `"${line()}"` : `「${line()}」`}
                    <Show when={lastPreviewMissing()}>
                      <small class="settings-subtitle-note">
                        {t("（音声未生成・口パクのみ）", "(Audio not generated — lip-sync cue only)")}
                      </small>
                    </Show>
                  </p>
                </div>
              )}
            </Show>
          </div>
        </section>

        <Show when={props.webUpdate?.supervised ? props.webUpdate : undefined}>
          {(status) => (
            <section class="settings-section" aria-labelledby="settings-web-update-heading">
              <div class="settings-section-head">
                <h3 id="settings-web-update-heading">
                  <span class="mono settings-index" aria-hidden="true">04</span>
                  {t("Web クライアントの更新", "Web Client Updates")}
                </h3>
                <button
                  type="button"
                  class="settings-switch"
                  aria-pressed={status().autoUpdate ? "true" : "false"}
                  aria-label={t("Web クライアントを自動で更新", "Update the web client automatically")}
                  onClick={() => props.onSetWebAutoUpdate?.(!status().autoUpdate)}
                >
                  <span class="mono">{status().autoUpdate ? "AUTO" : "OFF"}</span>
                </button>
              </div>
              <p class="settings-hint">
                {status().autoUpdate
                  ? t(
                    "新しい版が出ると自動で入れ替えます。入れ替えるのは、起動するときと、どの画面もつないでいないときです。",
                    "New versions are installed automatically, at startup and while no browser is connected.",
                  )
                  : t(
                    "新しい版が出るとお知らせに出します。「更新」を押すと入れ替えます。",
                    "New versions appear in Notices. Press Update to install.",
                  )}
              </p>
              <p class="settings-hint">
                <span class="mono">v{status().version}</span>
                {" — "}
                {webUpdateSummary(status())}
              </p>
            </section>
          )}
        </Show>
      </div>
    </section>
  );
}
