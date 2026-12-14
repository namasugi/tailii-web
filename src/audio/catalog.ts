import type { Locale } from "../i18n/locale";

export const SFX_IDS = [
  "tap",
  "send",
  "receive",
  "complete",
  "approval",
  "question",
  "error",
  "pose",
  "pin",
  "reviewOk",
  "reviewIssue",
  "sheetOpen",
  "sheetClose",
] as const;

export type SfxId = (typeof SFX_IDS)[number];

export interface SfxSpec {
  id: SfxId;
  labelJa: string;
  labelEn: string;
  path: string;
}

export const VOICE_IDS = [
  "greet",
  "approval",
  "question",
  "complete",
  "error",
  "stand",
  "lie",
  "pin",
  "reviewReady",
  "connected",
  "disconnected",
  "notice",
] as const;

export type VoiceId = (typeof VOICE_IDS)[number];

export interface VoiceSpec {
  id: VoiceId;
  labelJa: string;
  labelEn: string;
  text: Record<Locale, string>;
  path: Record<Locale, string>;
}

export const SFX_CATALOG: Record<SfxId, SfxSpec> = {
  tap: { id: "tap", labelJa: "タップ", labelEn: "Tap", path: "sfx/tap.mp3" },
  send: { id: "send", labelJa: "送信", labelEn: "Send", path: "sfx/send.mp3" },
  receive: { id: "receive", labelJa: "受信", labelEn: "Receive", path: "sfx/receive.mp3" },
  complete: { id: "complete", labelJa: "完了", labelEn: "Complete", path: "sfx/complete.mp3" },
  approval: { id: "approval", labelJa: "承認依頼", labelEn: "Approval", path: "sfx/approval.mp3" },
  question: { id: "question", labelJa: "質問", labelEn: "Question", path: "sfx/question.mp3" },
  error: { id: "error", labelJa: "エラー", labelEn: "Error", path: "sfx/error.mp3" },
  pose: { id: "pose", labelJa: "姿勢切替", labelEn: "Pose Shift", path: "sfx/pose.mp3" },
  pin: { id: "pin", labelJa: "ピン留め", labelEn: "Pin", path: "sfx/pin.mp3" },
  reviewOk: { id: "reviewOk", labelJa: "レビューOK", labelEn: "Review OK", path: "sfx/reviewOk.mp3" },
  reviewIssue: { id: "reviewIssue", labelJa: "レビュー指摘", labelEn: "Review Issue", path: "sfx/reviewIssue.mp3" },
  sheetOpen: { id: "sheetOpen", labelJa: "シートを開く", labelEn: "Sheet Open", path: "sfx/sheetOpen.mp3" },
  sheetClose: { id: "sheetClose", labelJa: "シートを閉じる", labelEn: "Sheet Close", path: "sfx/sheetClose.mp3" },
};

export const VOICE_CATALOG: Record<VoiceId, VoiceSpec> = {
  greet: {
    id: "greet",
    labelJa: "あいさつ",
    labelEn: "Greeting",
    text: {
      ja: "ん……おかえり。見張っとくよ。",
      en: "Mmm... welcome back. I'll keep watch.",
    },
    path: {
      ja: "voice/ja/greet.mp3",
      en: "voice/en/greet.mp3",
    },
  },
  approval: {
    id: "approval",
    labelJa: "承認待ち",
    labelEn: "Approval",
    text: {
      ja: "……ほら、許可だって。",
      en: "Hey... needs your OK.",
    },
    path: {
      ja: "voice/ja/approval.mp3",
      en: "voice/en/approval.mp3",
    },
  },
  question: {
    id: "question",
    labelJa: "質問待ち",
    labelEn: "Question",
    text: {
      ja: "ねえ、なんか聞かれてる。",
      en: "Hey, they're asking you something.",
    },
    path: {
      ja: "voice/ja/question.mp3",
      en: "voice/en/question.mp3",
    },
  },
  complete: {
    id: "complete",
    labelJa: "作業完了",
    labelEn: "Complete",
    text: {
      ja: "終わったって。……おつかれ。",
      en: "All done. ...Nice work.",
    },
    path: {
      ja: "voice/ja/complete.mp3",
      en: "voice/en/complete.mp3",
    },
  },
  error: {
    id: "error",
    labelJa: "エラー",
    labelEn: "Error",
    text: {
      ja: "あー……こけた。",
      en: "Ahh... it tripped.",
    },
    path: {
      ja: "voice/ja/error.mp3",
      en: "voice/en/error.mp3",
    },
  },
  stand: {
    id: "stand",
    labelJa: "立つ",
    labelEn: "Stand",
    text: {
      ja: "よいしょ……歩くか。",
      en: "Up we go... quick patrol.",
    },
    path: {
      ja: "voice/ja/stand.mp3",
      en: "voice/en/stand.mp3",
    },
  },
  lie: {
    id: "lie",
    labelJa: "寝そべり",
    labelEn: "Lie Down",
    text: {
      ja: "ふぅ……ごろーん。",
      en: "Phew... stretch break.",
    },
    path: {
      ja: "voice/ja/lie.mp3",
      en: "voice/en/lie.mp3",
    },
  },
  pin: {
    id: "pin",
    labelJa: "ピン留め",
    labelEn: "Pin",
    text: {
      ja: "はいはい、覚えとく。",
      en: "Yeah, yeah, pinned it.",
    },
    path: {
      ja: "voice/ja/pin.mp3",
      en: "voice/en/pin.mp3",
    },
  },
  reviewReady: {
    id: "reviewReady",
    labelJa: "確認カード",
    labelEn: "Review Ready",
    text: {
      ja: "見てほしいやつ、来てるよ。",
      en: "Got something for you to check.",
    },
    path: {
      ja: "voice/ja/reviewReady.mp3",
      en: "voice/en/reviewReady.mp3",
    },
  },
  connected: {
    id: "connected",
    labelJa: "再接続",
    labelEn: "Connected",
    text: {
      ja: "あ、戻った。",
      en: "Oh, we're back.",
    },
    path: {
      ja: "voice/ja/connected.mp3",
      en: "voice/en/connected.mp3",
    },
  },
  disconnected: {
    id: "disconnected",
    labelJa: "切断",
    labelEn: "Disconnected",
    text: {
      ja: "あれ……切れた。",
      en: "Huh... lost the line.",
    },
    path: {
      ja: "voice/ja/disconnected.mp3",
      en: "voice/en/disconnected.mp3",
    },
  },
  notice: {
    id: "notice",
    labelJa: "お知らせ",
    labelEn: "Notice",
    text: {
      ja: "ん、なんか来た。",
      en: "Mm, something came in.",
    },
    path: {
      ja: "voice/ja/notice.mp3",
      en: "voice/en/notice.mp3",
    },
  },
};

export interface AudioManifest {
  version: 1;
  sfx: Partial<Record<SfxId, string>>;
  voice: {
    ja: Partial<Record<VoiceId, string>>;
    en: Partial<Record<VoiceId, string>>;
  };
}

export function emptyAudioManifest(): AudioManifest {
  return {
    version: 1,
    sfx: {},
    voice: {
      ja: {},
      en: {},
    },
  };
}
