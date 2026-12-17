import { describe, expect, it } from "vitest";
import { isSafeMarkdownUrl, parseInlineMarkdown, parseMarkdown, parseMarkdownCached } from "../src/domain/markdown";

describe("markdown parser", () => {
  it("parses headings, paragraphs, bold, italic, strikethrough, inline code, and safe links", () => {
    const blocks = parseMarkdown([
      "# Title",
      "",
      "Check **bold**, *italic*, ~~old~~, `const x = 1`, [docs](https://example.com/a(b)), and https://tailii.dev.",
    ].join("\n"));

    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toEqual({
      type: "heading",
      level: 1,
      children: [{ type: "text", value: "Title" }],
    });
    expect(blocks[1]).toEqual({
      type: "paragraph",
      children: [
        { type: "text", value: "Check " },
        { type: "strong", children: [{ type: "text", value: "bold" }] },
        { type: "text", value: ", " },
        { type: "em", children: [{ type: "text", value: "italic" }] },
        { type: "text", value: ", " },
        { type: "del", children: [{ type: "text", value: "old" }] },
        { type: "text", value: ", " },
        { type: "code", value: "const x = 1" },
        { type: "text", value: ", " },
        { type: "link", href: "https://example.com/a(b)", children: [{ type: "text", value: "docs" }] },
        { type: "text", value: ", and " },
        { type: "link", href: "https://tailii.dev", children: [{ type: "text", value: "https://tailii.dev" }] },
        { type: "text", value: "." },
      ],
    });
  });

  it("blocks unsafe URL schemes in markdown links", () => {
    expect(isSafeMarkdownUrl("https://example.com")).toBe(true);
    expect(isSafeMarkdownUrl("mailto:test@example.com")).toBe(true);
    expect(isSafeMarkdownUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeMarkdownUrl("data:text/html,<b>x</b>")).toBe(false);

    const inlines = parseInlineMarkdown("[click](javascript:alert(1))");
    expect(inlines).toEqual([{ type: "text", value: "[click](javascript:alert(1))" }]);
  });

  it("parses fenced code blocks including unclosed streaming fences", () => {
    const closed = parseMarkdown("```ts\nconst a = 1;\n```\n\n```py\nprint(1)");
    expect(closed).toEqual([
      { type: "code", lang: "ts", code: "const a = 1;" },
      { type: "code", lang: "py", code: "print(1)" },
    ]);
  });

  it("parses unordered, ordered, and task lists as well as blockquotes and horizontal rules", () => {
    const blocks = parseMarkdown([
      "- [x] Done task",
      "- [ ] Open task",
      "",
      "2. Second",
      "3. Third",
      "",
      "> Quoted **note**",
      "",
      "---",
    ].join("\n"));

    expect(blocks[0]).toMatchObject({
      type: "list",
      ordered: false,
      items: [
        { checked: true, blocks: [{ type: "paragraph", children: [{ type: "text", value: "Done task" }] }] },
        { checked: false, blocks: [{ type: "paragraph", children: [{ type: "text", value: "Open task" }] }] },
      ],
    });
    expect(blocks[1]).toMatchObject({
      type: "list",
      ordered: true,
      start: 2,
    });
    expect(blocks[2]).toEqual({
      type: "blockquote",
      blocks: [
        {
          type: "paragraph",
          children: [
            { type: "text", value: "Quoted " },
            { type: "strong", children: [{ type: "text", value: "note" }] },
          ],
        },
      ],
    });
    expect(blocks[3]).toEqual({ type: "hr" });
  });

  it("parses GFM tables with column alignments", () => {
    const blocks = parseMarkdown([
      "| Name | Value | Notes |",
      "| :--- | :---: | ---: |",
      "| `foo` | 42 | **ok** |",
    ].join("\n"));

    expect(blocks).toEqual([
      {
        type: "table",
        headers: [
          [{ type: "text", value: "Name" }],
          [{ type: "text", value: "Value" }],
          [{ type: "text", value: "Notes" }],
        ],
        alignments: ["left", "center", "right"],
        rows: [
          [
            [{ type: "code", value: "foo" }],
            [{ type: "text", value: "42" }],
            [{ type: "strong", children: [{ type: "text", value: "ok" }] }],
          ],
        ],
      },
    ]);
  });

  it("does not break snake_case or dunder identifiers with underscore syntax", () => {
    const inlines = parseInlineMarkdown("foo_bar_baz, foo__bar__baz, _italic_, and __bold__");
    expect(inlines).toEqual([
      { type: "text", value: "foo_bar_baz, foo__bar__baz, " },
      { type: "em", children: [{ type: "text", value: "italic" }] },
      { type: "text", value: ", and " },
      { type: "strong", children: [{ type: "text", value: "bold" }] },
    ]);
  });

  it("rejects scheme-relative URLs, prevents nested links, and strips Japanese trailing punctuation", () => {
    expect(isSafeMarkdownUrl("vbscript:msgbox(1)")).toBe(false);
    expect(isSafeMarkdownUrl("https:../secret")).toBe(false);
    expect(isSafeMarkdownUrl("http:javascript:alert(1)")).toBe(false);

    expect(parseInlineMarkdown("[](https://example.com)")).toEqual([
      { type: "link", href: "https://example.com", children: [{ type: "text", value: "https://example.com" }] },
    ]);
    expect(parseInlineMarkdown("[see https://b.com](https://a.com)")).toEqual([
      { type: "link", href: "https://a.com", children: [{ type: "text", value: "see https://b.com" }] },
    ]);
    expect(parseInlineMarkdown("詳細はhttps://example.com/docs。")).toEqual([
      { type: "text", value: "詳細は" },
      { type: "link", href: "https://example.com/docs", children: [{ type: "text", value: "https://example.com/docs" }] },
      { type: "text", value: "。" },
    ]);
  });

  it("handles C# headings, loose lists, code spans inside bold/tables, angle-bracket links, and deep nesting safely", () => {
    const blocks = parseMarkdown([
      "# C# Guide",
      "",
      "- First",
      "",
      "- Second",
      "",
      "**bold `a**b` end** and [ref](<https://example.com/a> \"title\")",
      "",
      "| Col | Val |",
      "| --- | --- |",
      "| ``a|b`` | ok |",
    ].join("\n"));

    expect(blocks[0]).toEqual({ type: "heading", level: 1, children: [{ type: "text", value: "C# Guide" }] });
    expect(blocks[1]).toMatchObject({ type: "list", ordered: false });
    expect((blocks[1] as { items: unknown[] }).items).toHaveLength(2);
    expect(blocks[2]).toEqual({
      type: "paragraph",
      children: [
        { type: "strong", children: [{ type: "text", value: "bold " }, { type: "code", value: "a**b" }, { type: "text", value: " end" }] },
        { type: "text", value: " and " },
        { type: "link", href: "https://example.com/a", children: [{ type: "text", value: "ref" }] },
      ],
    });
    expect(blocks[3]).toMatchObject({
      type: "table",
      rows: [[[{ type: "code", value: "a|b" }], [{ type: "text", value: "ok" }]]],
    });

    // Adversarial deeply nested blockquotes & unclosed delimiters never crash or hang
    const deep = parseMarkdown("> ".repeat(120) + "leaf");
    expect(deep).toHaveLength(1);
    const unclosed = parseInlineMarkdown("[".repeat(200) + "**".repeat(200) + "`".repeat(200));
    expect(unclosed.length).toBeGreaterThan(0);

    // M-8: 16,000 unbalanced '[' with trailing ']' must stay linear time (well under 100ms)
    const start = performance.now();
    const pathological = parseMarkdown("[".repeat(16_000) + "a]");
    expect(pathological).toHaveLength(1);
    expect(performance.now() - start).toBeLessThan(100);

    // M-8: Wide table (400 cols x 400 rows = 160,000 cells) must fall back to paragraph instead of exploding cells
    const wideTable = [
      "| a".repeat(400) + " |",
      "|---".repeat(400) + " |",
      ...Array.from({ length: 400 }, () => "| x |"),
    ].join("\n");
    const parsedWide = parseMarkdown(wideTable);
    expect(parsedWide).toHaveLength(1);
    expect(parsedWide[0]?.type).toBe("paragraph");

    // M-8: Repeated blockquotes with tables share the global 2,000 table-cell budget
    const oneQuotedTable = [
      "> " + "| a".repeat(20) + " |",
      "> " + "|---".repeat(20) + " |",
      ...Array.from({ length: 15 }, () => "> | x |"),
    ].join("\n");
    const quotedTables = Array.from({ length: 40 }, () => oneQuotedTable).join("\n\n");
    const parsedQuoted = parseMarkdown(quotedTables);
    let totalCells = 0;
    const countCells = (blocks: ReturnType<typeof parseMarkdown>) => {
      for (const b of blocks) {
        if (b.type === "table") totalCells += b.headers.length * (b.rows.length + 1);
        else if (b.type === "blockquote") countCells(b.blocks);
        else if (b.type === "list") b.items.forEach(item => countCells(item.blocks));
      }
    };
    countCells(parsedQuoted);
    expect(totalCells).toBeLessThanOrEqual(2_000);

    // M-8: Headings inside double blockquotes and massive lists are bounded by the shared MAX_BLOCKS budget (including fallback paragraphs)
    const countAllNodes = (blocks: ReturnType<typeof parseMarkdown>): number => {
      let n = 0;
      for (const b of blocks) {
        n += 1;
        if (b.type === "blockquote") n += countAllNodes(b.blocks);
        else if (b.type === "list") {
          for (const item of b.items) n += 1 + countAllNodes(item.blocks);
        }
      }
      return n;
    };

    const quotedHeadings = parseMarkdown(Array.from({ length: 2_000 }, (_, idx) => `> > # Heading ${idx}`).join("\n"));
    expect(countAllNodes(quotedHeadings)).toBeLessThanOrEqual(1_000);

    const repeatedQuotes = parseMarkdown(Array.from({ length: 2_000 }, (_, idx) => `> # Heading ${idx}`).join("\n\n"));
    expect(countAllNodes(repeatedQuotes)).toBeLessThanOrEqual(1_000);

    const hugeList = parseMarkdown(Array.from({ length: 2_000 }, (_, idx) => `- item ${idx}`).join("\n"));
    expect(countAllNodes(hugeList)).toBeLessThanOrEqual(1_000);

    // M-3: Autolinks stop before trailing Japanese text without whitespace
    expect(parseInlineMarkdown("https://example.com/docsを参照してください")).toEqual([
      { type: "link", href: "https://example.com/docs", children: [{ type: "text", value: "https://example.com/docs" }] },
      { type: "text", value: "を参照してください" },
    ]);

    // LRU キャッシュは同一本文の確定済みパース結果を再利用する
    const sample = "# Cached\n\n- **item**";
    const first = parseMarkdownCached(sample);
    const second = parseMarkdownCached(sample);
    expect(second).toBe(first);
    expect(first).toEqual(parseMarkdown(sample));

    // L-5: Heading parser stays linear-time on pathological long whitespace lines
    const headingStart = performance.now();
    const longHeading = parseMarkdown(`#${" ".repeat(50_000)}title`);
    expect(longHeading).toEqual([{ type: "heading", level: 1, children: [{ type: "text", value: "title" }] }]);
    expect(performance.now() - headingStart).toBeLessThan(100);
  });
});
