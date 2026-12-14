import { t } from "../i18n/locale";
import { defaultSessionFilters, writeStored, type BrowserStorage, type SessionFilterKey, type SessionFilterState } from "./sessionFilters";

export type SavedFilterTab = { id: string; label: string; filters: SessionFilterState };
type FilterTabStoreOptions = { defaultPresets?: boolean };

const filterKeys = ["live", "turn", "unread", "worktree", "claude", "codex", "agy", "api"] as const;
export const sessionFilterNames: Record<SessionFilterKey, string> = {
  get live() { return t("稼働中", "Active"); },
  get turn() { return t("要対応", "Needs attention"); },
  get unread() { return t("未読", "Unread"); },
  get worktree() { return t("ワークツリー", "Worktree"); },
  claude: "Claude",
  codex: "Codex",
  agy: "Antigravity",
  get api() { return t("API経由", "Via API"); },
};

export const filterTabStorageKey = "tailii.web.filterTabs.v1";
export const filterTabLimit = 20;

export function normalizeFilterState(value: unknown): SessionFilterState {
  const data = value as Partial<Record<keyof SessionFilterState, unknown>> | null | undefined;
  const filters = { ...defaultSessionFilters };
  for (const key of filterKeys) {
    const mode = data?.[key];
    if (mode === "only" || mode === "exclude") filters[key] = mode;
  }
  if (typeof data?.cwdScope === "string" && data.cwdScope) filters.cwdScope = data.cwdScope;
  if (typeof data?.query === "string") filters.query = data.query;
  return filters;
}

function normalizedForStorage(value: unknown): SessionFilterState {
  const filters = normalizeFilterState(value);
  return { ...filters, query: filters.query.trim() };
}

export function filtersEqual(left: SessionFilterState, right: SessionFilterState): boolean {
  return left.cwdScope === right.cwdScope && left.query.trim() === right.query.trim()
    && filterKeys.every(key => left[key] === right[key]);
}

export function hasActiveFilters(filters: SessionFilterState): boolean {
  return !filtersEqual(filters, defaultSessionFilters);
}

export function findMatchingFilterTab(
  tabs: readonly SavedFilterTab[], filters: SessionFilterState, preferredId?: string,
): SavedFilterTab | undefined {
  return tabs.find(tab => tab.id === preferredId && filtersEqual(tab.filters, filters))
    ?? tabs.find(tab => filtersEqual(tab.filters, filters));
}

export function filterFolderName(path: string): string {
  return path.split("/").filter(Boolean).at(-1) ?? path;
}

export function suggestFilterTabName(filters: SessionFilterState): string {
  const parts: string[] = [];
  if (filters.cwdScope) parts.push(filterFolderName(filters.cwdScope));
  for (const key of ["turn", "live", "unread", "worktree", "claude", "codex", "agy", "api"] as const) {
    if (filters[key] === "only") parts.push(sessionFilterNames[key]);
    if (filters[key] === "exclude") parts.push(t(`${sessionFilterNames[key]}を除外`, `Exclude ${sessionFilterNames[key]}`));
  }
  if (filters.query.trim()) parts.push(t(`「${filters.query.trim()}」`, `"${filters.query.trim()}"`));
  const separator = t("・", " · ");
  const label = Array.from(parts.join(separator) || t("すべて", "All"));
  return label.length > 16 ? label.slice(0, 15).join("").replace(/(?:・|\s*·\s*)$/, "") + "…" : label.join("");
}

function defaultFilterPresets(): readonly SavedFilterTab[] {
  return [
    { id: "preset-turn", label: t("要対応", "Attention"), filters: { ...defaultSessionFilters, turn: "only" } },
    { id: "preset-live", label: t("稼働", "Active"), filters: { ...defaultSessionFilters, live: "only" } },
  ];
}

function browserStorage(): BrowserStorage | undefined {
  try { return globalThis.localStorage; } catch { return undefined; }
}

export class FilterTabStore {
  private readonly storage: BrowserStorage | undefined;
  private tabs: SavedFilterTab[] = [];
  private nextId = 0;

  constructor(storage = browserStorage(), { defaultPresets = true }: FilterTabStoreOptions = {}) {
    this.storage = storage;
    try {
      const raw = storage?.getItem(filterTabStorageKey) ?? null;
      if (raw === null) {
        this.tabs = defaultPresets ? this.validTabs(defaultFilterPresets()) : [];
        this.persist();
        return;
      }
      const data = JSON.parse(raw);
      if (data?.initialized === true && Array.isArray(data.tabs)) this.tabs = this.validTabs(data.tabs);
    } catch { /* 壊れた保存値や使えない保存領域でも、条件の操作を続けられる。 */ }
  }

  list(): SavedFilterTab[] {
    return this.tabs.map(tab => ({ ...tab, filters: { ...tab.filters } }));
  }

  add(filters: SessionFilterState, label?: string): SavedFilterTab {
    if (this.tabs.length >= filterTabLimit) throw new RangeError(t("保存できる条件の上限に達しました", "Saved filter limit reached"));
    let id: string;
    do {
      id = globalThis.crypto?.randomUUID?.()
        ?? ["tab", Date.now().toString(36), (++this.nextId).toString(36), Math.random().toString(36).slice(2)].join("-");
    } while (this.tabs.some(tab => tab.id === id));
    const tab = this.makeTab(id, filters, label);
    this.tabs = [...this.tabs, tab];
    this.persist();
    return { ...tab, filters: { ...tab.filters } };
  }

  update(id: string, filters: SessionFilterState, label?: string): SavedFilterTab | undefined {
    const index = this.tabs.findIndex(tab => tab.id === id);
    if (index === -1) return undefined;
    const tab = this.makeTab(id, filters, label?.trim() || this.tabs[index]?.label);
    this.tabs = this.tabs.map((entry, position) => position === index ? tab : entry);
    this.persist();
    return { ...tab, filters: { ...tab.filters } };
  }

  remove(id: string): boolean {
    const remaining = this.tabs.filter(tab => tab.id !== id);
    if (remaining.length === this.tabs.length) return false;
    this.tabs = remaining;
    this.persist();
    return true;
  }

  private makeTab(id: string, filters: unknown, label?: string): SavedFilterTab {
    const normalized = normalizedForStorage(filters);
    return { id, label: label?.trim() || suggestFilterTabName(normalized), filters: normalized };
  }

  private validTabs(entries: readonly unknown[]): SavedFilterTab[] {
    const tabs: SavedFilterTab[] = [];
    for (const entry of entries) {
      if (tabs.length >= filterTabLimit) break;
      const value = entry as Partial<SavedFilterTab> | null;
      if (typeof value?.id !== "string" || !value.id.trim() || typeof value.label !== "string"
        || tabs.some(tab => tab.id === value.id)) continue;
      tabs.push(this.makeTab(value.id, value.filters, value.label));
    }
    return tabs;
  }

  private persist(): void {
    writeStored(this.storage, filterTabStorageKey, { initialized: true, tabs: this.tabs });
  }
}
