import { describe, expect, it } from "vitest";
import { createMinimizeStore } from "../src/stores/minimizeStore";

describe("minimizeStore", () => {
  it("既定で最小化カードを1グループにまとめ、分離・結合・端格納・復帰を管理できる", () => {
    const store = createMinimizeStore();
    store.setGroupsByDefault(true);
    store.addKind("web");
    store.addKind("files");
    expect(store.groups()).toHaveLength(1);
    expect(store.groups()[0]!.kinds).toEqual(["web", "files"]);

    store.splitKind("files");
    expect(store.groups()).toHaveLength(2);

    const firstId = store.groups()[0]!.id;
    store.tuckGroup(firstId, "right");
    expect(store.groups()[0]!.tucked).toBe("right");
    store.untuckGroup(firstId);
    expect(store.groups()[0]!.tucked).toBeUndefined();

    store.mergeAll();
    expect(store.groups()).toHaveLength(1);
    expect(store.groups()[0]!.kinds).toEqual(["web", "files"]);

    store.removeKind("web");
    expect(store.groups()[0]!.kinds).toEqual(["files"]);
    store.removeKind("files");
    expect(store.groups()).toHaveLength(0);
  });

  it("グループ化オフのときは種別ごとに別カードを作る", () => {
    const store = createMinimizeStore();
    store.setGroupsByDefault(false);
    store.addKind("images");
    store.addKind("media");
    expect(store.groups()).toHaveLength(2);
    store.clear();
    expect(store.groups()).toHaveLength(0);
  });
});
