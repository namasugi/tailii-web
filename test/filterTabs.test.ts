import { describe, expect, it } from "vitest";
import {
  FilterTabStore, filterTabLimit, filterTabStorageKey, filtersEqual,
  findMatchingFilterTab, hasActiveFilters, normalizeFilterState, suggestFilterTabName,
} from "../src/domain/filterTabs";
import { defaultSessionFilters, type SessionFilterState } from "../src/domain/sessionFilters";

function conditions(values: Partial<SessionFilterState> = {}): SessionFilterState {
  return { ...defaultSessionFilters, ...values };
}

function memoryStorage(initial?: string) {
  const values = new Map<string, string>();
  if (initial !== undefined) values.set(filterTabStorageKey, initial);
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
}

describe("札の条件", () => {
  it("7つの状態を正規化し、検索入力の空白は保つ", () => {
    expect(normalizeFilterState({
      live: "only", turn: "exclude", unread: "off", worktree: "include",
      claude: true, codex: "only", api: "exclude", cwdScope: "", query: " 地図 ",
    })).toEqual(conditions({ live: "only", turn: "exclude", codex: "only", api: "exclude", query: " 地図 " }));
    expect(normalizeFilterState({ cwdScope: "/作業", query: 5 })).toEqual(conditions({ cwdScope: "/作業" }));
    expect(normalizeFilterState(null)).toEqual(defaultSessionFilters);
  });

  it("全条件を比較し、検索の前後の空白だけを無視する", () => {
    const filters = conditions({ cwdScope: "/作業", turn: "only", query: " 地図 " });
    expect(filtersEqual(filters, { ...filters, query: "地図" })).toBe(true);
    expect(filtersEqual(filters, { ...filters, turn: "exclude" })).toBe(false);
    expect(filtersEqual(filters, { ...filters, cwdScope: "/別" })).toBe(false);
    expect(filtersEqual(filters, { ...filters, query: "地 図" })).toBe(false);
    expect(hasActiveFilters(conditions({ query: " \t " }))).toBe(false);
    expect(hasActiveFilters(filters)).toBe(true);
    expect(hasActiveFilters(conditions({ api: "exclude" }))).toBe(true);
  });

  it("一致する札を順に探し、指定された同条件の札を優先する", () => {
    const filters = conditions({ live: "only", query: "地図" });
    const first = { id: "first", label: "先", filters };
    const second = { id: "second", label: "後", filters };
    const all = { id: "all", label: "全件", filters: conditions() };
    expect(findMatchingFilterTab([first, second, all], { ...filters, query: " 地図 " })).toBe(first);
    expect(findMatchingFilterTab([first, second, all], filters, second.id)).toBe(second);
    expect(findMatchingFilterTab([first, second, all], conditions())).toBe(all);
    expect(findMatchingFilterTab([first, second, all], conditions({ live: "exclude" }))).toBeUndefined();
  });

  it("名前に場所を先に出し、状態、取得元、検索語を短くまとめる", () => {
    expect(suggestFilterTabName(conditions())).toBe("すべて");
    expect(suggestFilterTabName(conditions({ turn: "only" }))).toBe("要対応");
    expect(suggestFilterTabName(conditions({ live: "only" }))).toBe("稼働中");
    expect(suggestFilterTabName(conditions({ cwdScope: "/作業/アプリ/", codex: "only", query: " 地図 " }))).toBe("アプリ・Codex・「地図」");
    expect(suggestFilterTabName(conditions({ claude: "exclude", codex: "only", api: "only" }))).toBe("Claudeを除外・Codex…");
    const longName = suggestFilterTabName(conditions({ cwdScope: "/非常に長いフォルダ名を使ったときの表示", query: "地図" }));
    expect(Array.from(longName).length).toBeLessThanOrEqual(16);
    expect(longName).toMatch(/…$/);
  });


});

describe("絞り込み札の保存", () => {
  it("初回だけプリセットを保存し、全削除した状態を引き継ぐ", () => {
    const storage = memoryStorage();
    const store = new FilterTabStore(storage);
    expect(store.list()).toEqual([
      { id: "preset-turn", label: "要対応", filters: conditions({ turn: "only" }) },
      { id: "preset-live", label: "稼働", filters: conditions({ live: "only" }) },
    ]);
    expect(store.remove("preset-turn")).toBe(true);
    expect(store.remove("preset-live")).toBe(true);
    expect(store.remove("preset-live")).toBe(false);
    expect(JSON.parse(storage.getItem(filterTabStorageKey) ?? "")).toEqual({ initialized: true, tabs: [] });
    expect(new FilterTabStore(storage).list()).toEqual([]);
  });

  it("追加と上書きを保存し、名前を空欄で上書きしても既存の名前を残す", () => {
    const storage = memoryStorage();
    const store = new FilterTabStore(storage, { defaultPresets: false });
    expect(store.list()).toEqual([]);
    const tab = store.add(conditions({ query: " 地図 " }), " 地図の相談 ");
    const other = store.add(conditions({ query: " 地図 " }));
    expect(other.label).toBe("「地図」");
    expect(other.id).not.toBe(tab.id);
    expect(tab).toEqual({ id: tab.id, label: "地図の相談", filters: conditions({ query: "地図" }) });
    expect(store.update(tab.id, conditions({ api: "only" }), "  ")).toEqual({
      id: tab.id, label: "地図の相談", filters: conditions({ api: "only" }),
    });
    expect(store.update("missing", conditions())).toBeUndefined();
    store.update(other.id, other.filters, " 新しい名前 ");
    expect(new FilterTabStore(storage).list()).toEqual(store.list());
    expect(store.list()[1]?.label).toBe("新しい名前");
  });

  it.each(["{", "null", "[]", '{"initialized":true,"tabs":null}'])("壊れた保存値 %s から再保存できる", (raw) => {
    const storage = memoryStorage(raw);
    const store = new FilterTabStore(storage);
    expect(store.list()).toEqual([]);
    const tab = store.add(conditions());
    expect(new FilterTabStore(storage).list()).toEqual([tab]);
  });

  it("項目ごとの不正な値を処理し、保存枚数の上限でも上書きできる", () => {
    const storage = memoryStorage(JSON.stringify({ initialized: true, tabs: [
      null,
      { id: "broken", label: 42, filters: {} },
      { id: "valid", label: "有効", filters: { turn: "only", live: "invalid", query: " 地図 " } },
      { id: "valid", label: "重複", filters: {} },
    ] }));
    const store = new FilterTabStore(storage);
    expect(store.list()).toEqual([{ id: "valid", label: "有効", filters: conditions({ turn: "only", query: "地図" }) }]);
    for (let i = 1; i < filterTabLimit; i++) store.add(conditions());
    expect(() => store.add(conditions())).toThrow(RangeError);
    expect(store.update("valid", conditions(), "上書き")?.label).toBe("上書き");
    expect(new FilterTabStore(storage).list()).toHaveLength(filterTabLimit);
  });
});
