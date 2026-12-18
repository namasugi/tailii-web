import { describe, expect, it } from "vitest";
import type { ChatRow } from "../src/domain/chatTimeline";
import { groupChatDisplayRows, summarizeToolGroup } from "../src/domain/chatToolGroup";

const toolRow = (id: string, name: string, extra: Partial<Extract<ChatRow, { kind: "tool" }>["tool"]> = {}): ChatRow => ({
  kind: "tool",
  id,
  tool: { id, name, label: `${name} ${id}`, ...extra },
});

const textRow = (id: string, role: "user" | "assistant", text: string): ChatRow => ({
  kind: "text",
  id,
  role,
  text,
  eof: true,
});

describe("chatToolGroup", () => {
  it("連続するツール行を 1 つのグループにまとめ、単体のツール行はそのまま残す", () => {
    const rows: ChatRow[] = [
      textRow("u1", "user", "確認して"),
      toolRow("t1", "Read"),
      textRow("a1", "assistant", "実行します"),
      toolRow("t2", "Bash", { command: "npm test" }),
      toolRow("t3", "Edit", { addedLines: 10, removedLines: 3 }),
      toolRow("t4", "Bash", { command: "npm run build" }),
      textRow("a2", "assistant", "完了しました"),
    ];

    const grouped = groupChatDisplayRows(rows);
    expect(grouped.map(item => item.kind)).toEqual(["text", "tool", "text", "toolGroup", "text"]);
    const group = grouped[3];
    expect(group?.kind).toBe("toolGroup");
    if (group?.kind === "toolGroup") {
      expect(group.tools.map(tool => tool.id)).toEqual(["t2", "t3", "t4"]);
      expect(group.rowKeys).toEqual(["tool:t2", "tool:t3", "tool:t4"]);
    }
  });

  it("コマンド・編集・読み取り・増減行数を要約する", () => {
    const summary = summarizeToolGroup([
      { id: "1", name: "Bash", label: "npm test", command: "npm test" },
      { id: "2", name: "run_command", label: "git status", command: "git status" },
      { id: "3", name: "Edit", label: "Edit a.ts", addedLines: 12, removedLines: 4 },
      { id: "4", name: "Read", label: "Read b.ts" },
    ]);
    expect(summary.count).toBe(4);
    expect(summary.addedLines).toBe(12);
    expect(summary.removedLines).toBe(4);
    expect(summary.text).toContain("2件のコマンドを実行");
    expect(summary.text).toContain("1件のファイルを変更");
    expect(summary.text).toContain("1件を読み取り");
  });

  it("TodoWrite / update_steps / TaskCreate / TaskUpdate を Todo 更新として要約する", () => {
    const summary = summarizeToolGroup([
      { id: "1", name: "TodoWrite", label: "Todoを更新しました" },
      { id: "2", name: "update_steps", label: "手順を更新しました" },
      { id: "3", name: "TaskCreate", label: "タスクを作成" },
      { id: "4", name: "TaskUpdate", label: "タスクを更新" },
    ]);
    expect(summary.count).toBe(4);
    expect(summary.text).toBe("Todoを更新");
  });
});
