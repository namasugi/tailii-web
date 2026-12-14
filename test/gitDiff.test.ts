import { describe, expect, it } from "vitest";
import { buildAiCommitPrompt, parseUnifiedDiff } from "../src/domain/unifiedDiff";
import { createGitDiffStore } from "../src/stores/gitDiffStore";

describe("unifiedDiff & gitDiffStore", () => {
  it("Unified Diff をファイル単位・旧新行番号つきでパースする", () => {
    const sample = [
      "diff --git a/a.ts b/a.ts",
      "--- a/a.ts",
      "+++ b/a.ts",
      "@@ -10,3 +10,4 @@",
      " const x = 1;",
      "-const y = 2;",
      "+const y = 3;",
      "+const z = 4;",
    ].join("\n");
    const parsed = parseUnifiedDiff(sample);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]!.path).toBe("a.ts");
    expect(parsed[0]!.additions).toBe(2);
    expect(parsed[0]!.deletions).toBe(1);
    const addLines = parsed[0]!.lines.filter(l => l.kind === "add");
    expect(addLines.map(l => l.newLine)).toEqual([11, 12]);
    const delLines = parsed[0]!.lines.filter(l => l.kind === "del");
    expect(delLines.map(l => l.oldLine)).toEqual([11]);
  });

  it("ハンク内の --- や +++ 行をファイルヘッダと誤認せず削除・追加行として扱う", () => {
    const sample = [
      "diff --git a/query.sql b/query.sql",
      "--- a/query.sql",
      "+++ b/query.sql",
      "@@ -1,2 +1,2 @@",
      "--- old sql comment",
      "+++ b/not-a-header",
      " SELECT 1;",
    ].join("\n");
    const parsed = parseUnifiedDiff(sample);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]!.path).toBe("query.sql");
    expect(parsed[0]!.deletions).toBe(1);
    expect(parsed[0]!.additions).toBe(1);
    expect(parsed[0]!.lines.some(l => l.kind === "del" && l.text === "-- old sql comment")).toBe(true);
    expect(parsed[0]!.lines.some(l => l.kind === "add" && l.text === "++ b/not-a-header")).toBe(true);
  });

  it("AI コミット依頼プロンプトに対象ファイルと補足を含め、push しない指示を入れる", () => {
    const prompt = buildAiCommitPrompt(["a.ts", "b.ts"], "テスト済み");
    expect(prompt).toContain("a.ts");
    expect(prompt).toContain("テスト済み");
    expect(prompt).toContain("push はしないでください");
  });

  it("デモモードでステータス・差分・履歴・ブランチ・破棄を操作できる", async () => {
    const store = createGitDiffStore(() => undefined, () => 2, () => true);
    store.open("/Users/demo/project");
    await Promise.resolve();
    expect(store.presented()).toBe(true);
    expect(store.status()?.branch).toBe("feat/web-tools");
    expect(store.status()?.files).toHaveLength(3);

    await store.loadDiff({ file: "src/index.ts" });
    expect(store.diffState()?.parsed.length).toBe(1);

    await store.discardFiles(["src/app.tsx"]);
    expect(store.status()?.files).toHaveLength(2);

    await store.checkoutBranch("feat/next", true);
    expect(store.status()?.branch).toBe("feat/next");
  });
});
