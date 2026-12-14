import { describe, expect, it } from "vitest";
import { paneProgress } from "../src/domain/panePreview";
import type { MessageOf } from "../src/protocol/messages";

const frame = (text: string, mode?: string): MessageOf<"pane_preview"> => ({
  type: "pane_preview", v: 2, session: "test", seq: 1, active: true, mode, text,
});

describe("端末のライブ表示", () => {
  it("Claude の末尾から色付きの進捗、実際の経過、補足を読み取る", () => {
    expect(paneProgress(frame([
      "✻ Thought for 21s", "\x1b[36m✳ Thinking… (1m 3s · ↑ 121 tokens · esc to interrupt)\x1b[0m",
      "  ⎿ 変更した箇所を確認", "────────", "❯", "⏵⏵ esc to interrupt",
    ].join("\n")))).toEqual({ title: "考え中", metrics: ["1分3秒", "↑ 121 tokens"], details: ["変更した箇所を確認"] });
  });

  it("Codex は中断の案内付きの進捗だけを読み取る", () => {
    expect(paneProgress(frame("• Working (0s • esc to interrupt)\n└ Checking files\n› Input", "codex_terminal")))
      .toEqual({ title: "作業中", metrics: ["0秒"], details: ["Checking files"] });
    expect(paneProgress(frame("• Working (5s • esc to interrupt)\n• I checked the files…\n› Input", "codex_terminal"))).toBeUndefined();
  });

  it("完了した行や未対応画面を進捗とみなさない", () => {
    expect(paneProgress(frame("✶ Done for 7s\n────────\n❯"))).toBeUndefined();
    expect(paneProgress({ ...frame("✶ Working… (7s)"), active: false })).toBeUndefined();
    expect(paneProgress(frame("✶ Working… (7s)", "new_terminal"))).toBeUndefined();
    expect(paneProgress(frame("本文の生成中\n❯\n⏸ esc to interrupt"))).toEqual({ title: "返答を生成中", metrics: [], details: [] });
  });

  it("Codex の送信待ち入力は字下げで区別し、処理中と完了のどちらも上書きしない", () => {
    const running = "• Working (8s • esc to interrupt)";
    const queued = ["", "• Queued follow-up inputs", "  • Working (999s • esc to interrupt)", "    次の指示を待機中",
      "  › 1. Continue", "    Enter to select", "  ? 1 question", "    ⇧← to answer", "", "› Ask Codex to do anything"];
    expect(paneProgress(frame([running, ...queued].join("\n"), "codex_terminal")))
      .toEqual({ title: "作業中", metrics: ["8秒"], details: [] });
    expect(paneProgress(frame([running, "• 完了しました。", ...queued].join("\n"), "codex_terminal"))).toBeUndefined();
    expect(paneProgress(frame([running, "• Queued follow-up inputs", "キューの書式を説明しました。",
      "› Ask Codex to do anything"].join("\n"), "codex_terminal"))).toBeUndefined();
  });
});
