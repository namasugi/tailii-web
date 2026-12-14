import { createSignal } from "solid-js";

export type MinimizedKind = "web" | "files" | "images" | "media";
export type TuckSide = "left" | "right";

export interface MinimizedCardGroup {
  id: string;
  kinds: MinimizedKind[];
  y: number;
  tucked?: TuckSide;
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

  function nextFreeY(existing: readonly MinimizedCardGroup[]): number {
    let y = 120;
    const used = existing.map(g => g.y);
    while (used.some(pos => Math.abs(pos - y) < 62) && y < 520) y += 68;
    return y;
  }

  function addKind(kind: MinimizedKind, tucked?: TuckSide): void {
    setGroups(list => {
      const existing = list.find(g => g.kinds.includes(kind));
      if (existing) {
        return tucked !== undefined
          ? list.map(g => g.id === existing.id ? { ...g, tucked } : g)
          : list;
      }
      if (groupsByDefault() && list.length > 0) {
        const target = list.find(g => (tucked ? g.tucked === tucked : !g.tucked)) ?? list[0]!;
        return list.map(g => g.id === target.id
          ? { ...g, kinds: [...g.kinds, kind], ...(tucked ? { tucked } : {}) }
          : g);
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
    setGroups(list => list.map(g => g.id === id ? { ...g, tucked: side } : g));
  }

  function untuckGroup(id: string): void {
    setGroups(list => list.map(g => g.id === id ? { ...g, tucked: undefined } : g));
  }

  function moveGroupY(id: string, y: number): void {
    const maxY = typeof window !== "undefined" ? Math.max(120, window.innerHeight - 140) : 640;
    const clamped = Math.max(56, Math.min(maxY, Math.round(y)));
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
    addKind, removeKind, tuckGroup, untuckGroup, moveGroupY, splitKind, mergeAll, clear,
  };
}

export type MinimizeStore = ReturnType<typeof createMinimizeStore>;
