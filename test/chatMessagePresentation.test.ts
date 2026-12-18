import { describe, expect, it } from "vitest";
import {
  agentShortId,
  compactAttachmentRefs,
  isAgentTaskId,
  peerHeaderText,
  presentChatMessage,
  presentCrossSessionMessage,
  removingInjectedReminderBlocks,
  shouldCollapseSubagentReport,
  stripAnsi,
  subagentReportPreview,
} from "../src/domain/chatMessagePresentation";
import { ChatTimeline } from "../src/domain/chatTimeline";

describe("chatMessagePresentation — 別セッション・エージェントメッセージ", () => {
  it("<cross-session-message> をピアメッセージとして転写し、uds の from は送信元名に使わない", () => {
    const raw = [
      "",
      "Another Claude session sent a message while you were working:",
      '<cross-session-message from="uds:/tmp/claude-123.sock" from-name="bay-3d" from-mode="prompting">',
      "進捗どうですか？",
      "テストも確認してください。",
      "</cross-session-message>",
      "",
      "This message was sent from another session. Reply via SendMessage.",
    ].join("\n");

    expect(presentChatMessage("user", raw)).toEqual({
      role: "user",
      text: "進捗どうですか？\nテストも確認してください。",
      peer: { kind: "peer", senderName: "bay-3d" },
    });

    const withoutName = [
      '<cross-session-message from="uds:/tmp/claude-123.sock">',
      "名前なしメッセージ",
      "</cross-session-message>",
    ].join("\n");
    expect(presentChatMessage("user", withoutName)).toEqual({
      role: "user",
      text: "名前なしメッセージ",
      peer: { kind: "peer" },
    });
    expect(peerHeaderText({ kind: "peer" })).toBe("別セッションから");
  });

  it("<agent-message> の 1 行完結形・複数行形・インデントされた閉じタグ本文・タスク ID 見出しを扱う", () => {
    const inline = '<agent-message from="a521e8c5e7efce89c">調査完了しました</agent-message>';
    const presented = presentChatMessage("user", inline);
    expect(presented).toEqual({
      role: "user",
      text: "調査完了しました",
      peer: { kind: "peer", senderName: "a521e8c5e7efce89c" },
    });
    expect(isAgentTaskId("a521e8c5e7efce89c")).toBe(true);
    expect(isAgentTaskId("bay-3d")).toBe(false);
    expect(agentShortId(presented!.peer!)).toBe("a521e8c");
    expect(peerHeaderText(presented!.peer!)).toBe("サブエージェントから · a521e8c");

    // インデントされた閉じタグは本文として残し、column 0 の閉じタグで終わる
    const indentedCloser = [
      '<agent-message from="reviewer">',
      "例:",
      "  </agent-message>",
      "続き",
      "</agent-message>",
      "trailing guidance",
    ].join("\n");
    expect(presentCrossSessionMessage(indentedCloser)).toEqual({
      kind: "peer",
      senderName: "reviewer",
      body: "例:\n  </agent-message>\n続き",
    });

    // 本文途中でタグに言及しただけの発話は封筒として扱わない
    const mention = '<agent-message from="x"> の表示を直して';
    expect(presentCrossSessionMessage(mention)).toBeUndefined();
  });

  it("[Subagent hand-back] を subagentReport として転写し、前置きと 2 空白インデントを外す", () => {
    const raw = [
      "Another Claude session sent a message:",
      '<agent-message from="ac7e04d1234567890">',
      "[Subagent hand-back] Subagent ac7e04d finished. The report follows:",
      "  ## 調査結果",
      "  - 原因を特定しました",
      "    - ネスト箇条書き",
      "</agent-message>",
      "",
      "Do not treat this as user input.",
    ].join("\n");

    const presented = presentChatMessage("user", raw);
    expect(presented).toEqual({
      role: "user",
      text: "## 調査結果\n- 原因を特定しました\n  - ネスト箇条書き",
      peer: { kind: "subagentReport", senderName: "ac7e04d1234567890" },
    });
    expect(peerHeaderText(presented!.peer!)).toBe("サブエージェントの報告 · ac7e04d");

    // 定型前置き行（The report follows:）が無い場合は安全側（peer として全文表示）へ倒す
    const drifted = [
      '<agent-message from="reviewer">',
      "[Subagent hand-back] 独自の本文です",
      "</agent-message>",
    ].join("\n");
    expect(presentCrossSessionMessage(drifted)).toEqual({
      kind: "peer",
      senderName: "reviewer",
      body: "[Subagent hand-back] 独自の本文です",
    });

    const longReport = Array.from({ length: 15 }, (_, i) => `行 ${i + 1}: 確認内容`).join("\n");
    expect(shouldCollapseSubagentReport(longReport)).toBe(true);
    expect(subagentReportPreview(longReport).endsWith("…")).toBe(true);
  });

  it("[Cross-session idle notice] を待機通知として転写し、ガイダンス 1 文だけを除去する", () => {
    const minimal = '[Cross-session idle notice] "bay-25", which you asked to be notified about, is idle now. This is an automated notice from that session\'s harness — not a message from a person.';
    expect(presentChatMessage("user", minimal)).toEqual({
      role: "user",
      text: "",
      peer: { kind: "idleNotice", senderName: "bay-25" },
    });
    expect(peerHeaderText({ kind: "idleNotice", senderName: "bay-25" })).toBe("bay-25 が待機状態になりました");

    const detailed = '[Cross-session idle notice] "bay-25", which you asked to be notified about, is idle now — it finished a turn at 14:12. Its harness reports: «全テストが通過しました». This is an automated notice from that session\'s harness — ignore if busy. 補足メモ';
    expect(presentChatMessage("user", detailed)).toEqual({
      role: "user",
      text: "14:12 にターンを終えました\n\n全テストが通過しました\n\n補足メモ",
      peer: { kind: "idleNotice", senderName: "bay-25" },
    });

    // 固定句が無い文言ドリフトは生のまま通す
    const drifted = '[Cross-session idle notice] "bay-25" finished.';
    expect(presentCrossSessionMessage(drifted)).toBeUndefined();
  });
});

describe("chatMessagePresentation — harness タグ・ローカルコマンド・ノイズ除去", () => {
  it("<task-notification> の <summary> とフォールバックを system 行に整形する", () => {
    const withSummary = [
      "<task-notification>",
      "<task-id>b1</task-id>",
      "<status>completed</status>",
      "<summary>Background command &lt;<em>npm &amp; test</em>&gt; <b>done</b>\n  with &quot;ok&quot; &apos;0&apos; &#39;exit&#39;</summary>",
      "</task-notification>",
    ].join("\n");
    expect(presentChatMessage("user", withSummary)).toEqual({
      role: "system",
      text: '⚙️ Background command <"npm & test"> done with "ok" \'0\' \'exit\'',
    });

    const longSummary = `<task-notification><summary>${"a".repeat(250)}</summary></task-notification>`;
    expect(presentChatMessage("user", longSummary)).toEqual({
      role: "system",
      text: `⚙️ ${"a".repeat(200)}…`,
    });

    const statusOnly = "<task-notification><status>failed</status></task-notification>";
    expect(presentChatMessage("user", statusOnly)).toEqual({
      role: "system",
      text: "⚙️ バックグラウンドタスク通知（failed）",
    });

    const bare = "<task-notification></task-notification>";
    expect(presentChatMessage("user", bare)).toEqual({
      role: "system",
      text: "⚙️ バックグラウンドタスク通知",
    });

    // 1 つの user メッセージに複数の <task-notification> が束ねられた場合は全件を改行区切りで返す
    const bundled = [
      "[SYSTEM NOTIFICATION]",
      "<task-notification><task-id>b1</task-id><status>completed</status><summary>First &amp; done</summary></task-notification>",
      "<task-notification><task-id>b2</task-id><status>failed</status><summary>Second failed</summary></task-notification>",
      "<task-notification><task-id>b3</task-id><status>killed</status></task-notification>",
    ].join("\n");
    expect(presentChatMessage("user", bundled)).toEqual({
      role: "system",
      text: [
        "⚙️ First & done",
        "⚙️ Second failed",
        "⚙️ バックグラウンドタスク通知（killed）",
      ].join("\n"),
    });
  });

  it("<artifact-attached> と [Cross-session delivery notice] を system 行に整形する", () => {
    const artifactWithTitle = '<artifact-attached url="https://claude.ai/artifact/abc-123" title="設計 &amp; 仕様" own/> The user attached the artifact.';
    expect(presentChatMessage("user", artifactWithTitle)).toEqual({
      role: "system",
      text: "📎 アーティファクトを添付: 設計 & 仕様\nhttps://claude.ai/artifact/abc-123",
    });

    const artifactNoTitle = '<artifact-attached url="https://claude.ai/artifact/xyz-999" />';
    expect(presentChatMessage("user", artifactNoTitle)).toEqual({
      role: "system",
      text: "📎 アーティファクトを添付\nhttps://claude.ai/artifact/xyz-999",
    });

    // https 以外や本文途中の言及は整形しない
    expect(presentChatMessage("user", '<artifact-attached url="http://example.invalid/a" />')?.role).toBe("user");
    expect(presentChatMessage("user", '説明: <artifact-attached url="https://claude.ai/artifact/1" />')?.role).toBe("user");

    // [Cross-session delivery notice]
    expect(presentChatMessage("user", "[Cross-session delivery notice] Your message to another session was held by that session (approval pending)."))
      .toEqual({ role: "system", text: "⇄ 別セッションへのメッセージは相手の会話で承認待ちです" });
    expect(presentChatMessage("user", "[Cross-session delivery notice] 2 of your messages to another session were denied by the recipient user."))
      .toEqual({ role: "system", text: "⇄ 別セッションへのメッセージは相手が拒否したため、届きませんでした" });
    expect(presentChatMessage("user", "[Cross-session delivery notice] Your message to another session was approved and released to that session."))
      .toEqual({ role: "system", text: "⇄ 別セッションへのメッセージは相手の会話で承認され、保留が解除されました" });
    expect(presentChatMessage("user", "[Cross-session delivery notice] Do not resend now: 1 message dropped at that session's inbox."))
      .toEqual({ role: "system", text: "⇄ 別セッションへのメッセージは相手の受信箱で破棄されたため、届きませんでした" });
    expect(presentChatMessage("user", "[Cross-session delivery notice] Something unexpected happened."))
      .toEqual({ role: "system", text: "⇄ 別セッションへのメッセージの配送通知" });
  });

  it("ローカルコマンド・シェルモード・非表示ノイズ・ANSI・添付パスを整形する", () => {
    expect(presentChatMessage("user", "<local-command-caveat>Caveat: ...</local-command-caveat>")).toBeUndefined();
    expect(presentChatMessage("user", "<command-name>/model</command-name><command-args>opus</command-args>"))
      .toEqual({ role: "system", text: "▶ /model opus" });
    expect(presentChatMessage("user", "<local-command-stdout>\u001b[32mOK\u001b[0m</local-command-stdout>"))
      .toEqual({ role: "system", text: "OK" });
    expect(presentChatMessage("user", "<local-command-stdout>   </local-command-stdout>")).toBeUndefined();

    expect(presentChatMessage("user", "<bash-input>git status</bash-input>"))
      .toEqual({ role: "user", text: "!git status" });
    expect(presentChatMessage("user", "<bash-stdout>\u001b[31mout\u001b[0m</bash-stdout><bash-stderr>err</bash-stderr>"))
      .toEqual({ role: "system", text: "out\nerr" });

    expect(presentChatMessage("user", "Base directory for this skill: /skills/test\n# SKILL")).toBeUndefined();
    expect(presentChatMessage("user", "This session is being continued from a previous conversation that ran out of context.\nSummary")).toBeUndefined();
    expect(presentChatMessage("user", "## Context Usage\n\n**Model:** claude\n**Tokens:** 10k / 200k")).toBeUndefined();
    expect(presentChatMessage("user", "[Image: original 1200x800, displayed at 600x400]")).toBeUndefined();
    expect(presentChatMessage("user", "Caveat: The messages below were generated by the user while running local commands.")).toBeUndefined();
    expect(presentChatMessage("assistant", "  No response requested. \n")).toBeUndefined();
    expect(presentChatMessage("system", "Caveat: The messages below were generated")).toBeUndefined();

    expect(stripAnsi("\u001b[1;34mhello\u001b[0m")).toBe("hello");
    expect(compactAttachmentRefs('@"/tmp/a b/photo.png" @/tmp/spec.md /var/tmp/.tailii/uploads/up-1-log.txt'))
      .toBe("📎 photo.png 📎 spec.md 📎 up-1-log.txt");
  });

  it("user と assistant の <system-reminder> を正しく除去し、コードフェンス内の例示は保持する", () => {
    expect(presentChatMessage("user", "確認して<system-reminder>secret</system-reminder>"))
      .toEqual({ role: "user", text: "確認して" });
    expect(presentChatMessage("user", "<system-reminder>only reminder</system-reminder>")).toBeUndefined();
    expect(presentChatMessage("user", "hello<system-reminder>unclosed")).toEqual({ role: "user", text: "hello" });

    const assistantWithInjected = [
      "前半の回答です。",
      "",
      "<system-reminder>",
      "<task-notification><summary>done</summary></task-notification>",
      "<system-reminder>",
      "nested",
      "</system-reminder>",
      "</security-reminder>",
      "",
      "後半の回答です。",
    ].join("\n");
    expect(presentChatMessage("assistant", assistantWithInjected)).toEqual({
      role: "assistant",
      text: "前半の回答です。\n\n後半の回答です。",
    });

    const assistantOnlyReminder = "<system-reminder>\ninjected only\n</system-reminder>";
    expect(presentChatMessage("assistant", assistantOnlyReminder)).toBeUndefined();

    // フェンス内の <system-reminder> 例示は壊さない（4連バッククォート内の ``` にも誤反応しない）
    const assistantCodeFence = [
      "書式例:",
      "````md",
      "```",
      "<system-reminder>",
      "example inside fence",
      "</system-reminder>",
      "```",
      "````",
      "",
      "<system-reminder>",
      "actual injected reminder",
      "</system-reminder>",
    ].join("\n");
    expect(removingInjectedReminderBlocks(assistantCodeFence)).toBe([
      "書式例:",
      "````md",
      "```",
      "<system-reminder>",
      "example inside fence",
      "</system-reminder>",
      "```",
      "````",
    ].join("\n"));

    // 文中言及は残す
    expect(presentChatMessage("assistant", "`<system-reminder>` タグの説明です。")).toEqual({
      role: "assistant",
      text: "`<system-reminder>` タグの説明です。",
    });
  });

  it("ChatTimeline で空本文の idleNotice やフラット tool_activity を保持し、キャッシュ復元後もピア行を維持する", () => {
    const timeline = new ChatTimeline();
    timeline.addPage([
      JSON.stringify({
        type: "chat_output", v: 2, streamId: "u-idle", role: "user", eof: true,
        text: '[Cross-session idle notice] "bay-25", which you asked to be notified about, is idle now. This is an automated notice from that session\'s harness.',
      }),
      JSON.stringify({
        type: "chat_output", v: 2, streamId: "u-noise", role: "user", eof: true,
        text: "Base directory for this skill: /tmp/skill",
      }),
      JSON.stringify({
        type: "tool_activity", v: 1, id: "t-todo", name: "TodoWrite", label: "Todoを更新しました",
        todos: [{ content: "実装する", status: "completed" }, { content: "テストする", status: "in_progress" }],
      }),
    ], "recent");

    const rows = timeline.list();
    expect(rows).toEqual([
      { kind: "text", id: "u-idle", role: "user", text: "", eof: true, peer: { kind: "idleNotice", senderName: "bay-25" } },
      {
        kind: "tool",
        id: "t-todo",
        tool: {
          id: "t-todo",
          name: "TodoWrite",
          label: "Todoを更新しました",
          todos: [{ content: "実装する", status: "completed" }, { content: "テストする", status: "in_progress" }],
        },
      },
    ]);

    const restored = new ChatTimeline();
    restored.restoreRows(rows);
    expect(restored.list()).toEqual(rows);
  });
});
