import { createSignal } from "solid-js";

export type MinimizedKind = "web" | "files" | "images" | "media";
export type TuckSide = "left" | "right";

export interface MinimizedCardGroup {
  id: string;
  kinds: MinimizedKind[];
  y: number;
  tucked?: TuckSide;
  emergeFrom?: TuckSide;
}

const GROUPS_PREF_KEY = "tailii.web.minimized.groupsByDefault";

function readGroupsByDefault(): boolean {
  try {
    const raw = localStorage.getItem(GROUPS_PREF_KEY);
    return raw === null ? true : raw === "true";
  } catch {
    return true;
  }
}

export function createMinimizeStore() {
  const [groups, setGroups] = createSignal<MinimizedCardGroup[]>([]);
  const [groupsByDefault, setGroupsByDefaultState] = createSignal<boolean>(readGroupsByDefault());
  let seq = 0;

  function setGroupsByDefault(enabled: boolean): void {
    setGroupsByDefaultState(enabled);
    try { localStorage.setItem(GROUPS_PREF_KEY, String(enabled)); } catch {}
  }

  function safeTopInset(): number {
    if (typeof document === "undefined" || typeof getComputedStyle === "undefined") return 0;
    const raw = getComputedStyle(document.documentElement).getPropertyValue("--safe-top").trim();
    const parsed = Number.parseFloat(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }

  function viewportHeight(): number {
    if (typeof window === "undefined") return 760;
    return window.visualViewport?.height ?? window.innerHeight;
  }

  function minAnchorY(): number {
    return Math.max(56, Math.ceil(safeTopInset()) + 12);
  }

  function defaultAnchorY(): number {
    if (typeof window === "undefined") return 460;
    const h = viewportHeight();
    const minY = minAnchorY() + 16;
    // 下部の入力欄・ステータスバーに重ならない位置を既定にする
    return Math.max(minY, h - 320);
  }

  function nextFreeY(existing: readonly MinimizedCardGroup[]): number {
    const minY = minAnchorY();
    let y = defaultAnchorY();
    const used = existing.map(g => g.y);
    while (used.some(pos => Math.abs(pos - y) < 62) && y > minY + 20) y -= 68;
    return Math.max(minY, y);
  }

  function addKind(kind: MinimizedKind, tucked?: TuckSide): void {
    setGroups(list => {
      const existing = list.find(g => g.kinds.includes(kind));
      if (existing) {
        return tucked !== undefined
          ? list.map(g => g.id === existing.id ? { ...g, tucked, emergeFrom: undefined } : g)
          : list;
      }
      if (groupsByDefault() && list.length > 0) {
        const target = tucked
          ? list.find(g => g.tucked === tucked)
          : (list.find(g => !g.tucked) ?? list[0]);
        if (target) {
          return list.map(g => g.id === target.id
            ? { ...g, kinds: [...g.kinds, kind], ...(tucked ? { tucked, emergeFrom: undefined } : {}) }
            : g);
        }
      }
      return [...list, { id: `min-${++seq}`, kinds: [kind], y: nextFreeY(list), tucked }];
    });
  }

  function removeKind(kind: MinimizedKind): void {
    setGroups(list => list
      .map(g => ({ ...g, kinds: g.kinds.filter(item => item !== kind) }))
      .filter(g => g.kinds.length > 0));
  }

  function tuckGroup(id: string, side: TuckSide): void {
    setGroups(list => list.map(g => g.id === id ? { ...g, tucked: side, emergeFrom: undefined } : g));
  }

  function untuckGroup(id: string): void {
    setGroups(list => list.map(g => g.id === id ? { ...g, emergeFrom: g.tucked, tucked: undefined } : g));
  }

  function clearEmerge(id: string): void {
    setGroups(list => list.map(g => g.id === id && g.emergeFrom !== undefined ? { ...g, emergeFrom: undefined } : g));
  }

  function moveGroupY(id: string, y: number, cardHeight = 116): void {
    const minY = minAnchorY();
    const h = viewportHeight();
    const maxY = typeof window !== "undefined" ? Math.max(minY, h - Math.max(96, cardHeight + 16)) : 640;
    const clamped = Math.max(minY, Math.min(maxY, Math.round(y)));
    setGroups(list => list.map(g => g.id === id ? { ...g, y: clamped } : g));
  }

  function splitKind(kind: MinimizedKind): void {
    setGroups(list => {
      const owner = list.find(g => g.kinds.includes(kind));
      if (!owner || owner.kinds.length <= 1) return list;
      const updated = list.map(g => g.id === owner.id
        ? { ...g, kinds: g.kinds.filter(k => k !== kind) }
        : g);
      return [...updated, { id: `min-${++seq}`, kinds: [kind], y: nextFreeY(updated) }];
    });
  }

  function mergeAll(): void {
    setGroups(list => {
      if (list.length <= 1) return list;
      const kinds = Array.from(new Set(list.flatMap(g => g.kinds)));
      const first = list[0]!;
      return [{ id: first.id, kinds, y: first.y, tucked: first.tucked }];
    });
  }

  function clear(): void {
    setGroups([]);
  }

  return {
    groups, groupsByDefault, setGroupsByDefault,
    addKind, removeKind, tuckGroup, untuckGroup, clearEmerge, moveGroupY, splitKind, mergeAll, clear,
  };
}

export type MinimizeStore = ReturnType<typeof createMinimizeStore>;
