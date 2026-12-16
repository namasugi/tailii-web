import { describe, expect, it, vi } from "vitest";
import { createLazyPreview, createPreviewRequests } from "../src/components/lazyPreview";

describe("プレビューの遅延読み込み", () => {
  it("最初に開くときだけ読み込み、リセットまでは同じストアを使う", async () => {
    const module = { id: "preview" };
    const load = vi.fn(async () => module);
    const create = vi.fn((value: typeof module) => ({ ...value }));
    const preview = createLazyPreview(load, create);
    const action = vi.fn();
    const onError = vi.fn();
    expect(load).not.toHaveBeenCalled();
    expect(preview.current()).toBeUndefined();

    preview.open(action, () => true, onError);
    await Promise.resolve();
    const store = preview.current();
    expect(action).toHaveBeenCalledWith(store);
    preview.open(action, () => true, onError);
    expect(load).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(1);
    expect(action).toHaveBeenNthCalledWith(2, store);
    expect(onError).not.toHaveBeenCalled();

    const close = vi.fn();
    preview.reset(close);
    expect(close).toHaveBeenCalledWith(store);
    expect(preview.current()).toBeUndefined();
  });

  it("読み込み中に画面を離れた要求を実行せず、次の要求で開ける", async () => {
    const load = vi.fn(async () => ({ id: "preview" }));
    const create = vi.fn((module: { id: string }) => module);
    const preview = createLazyPreview(load, create);
    const oldAction = vi.fn();
    const newAction = vi.fn();
    let current = true;
    preview.open(oldAction, () => current, vi.fn());
    current = false;
    await Promise.resolve();
    expect(create).not.toHaveBeenCalled();
    expect(oldAction).not.toHaveBeenCalled();

    preview.open(newAction, () => true, vi.fn());
    await Promise.resolve();
    expect(newAction).toHaveBeenCalledWith(preview.current());
  });

  it("読み込みに失敗したときは、現在の要求だけにエラーを知らせる", async () => {
    const preview = createLazyPreview(() => Promise.reject(new Error("chunk failed")), () => ({}));
    const staleError = vi.fn();
    const currentError = vi.fn();
    let original = true;
    preview.open(vi.fn(), () => original, staleError);
    original = false;
    preview.open(vi.fn(), () => true, currentError);
    await Promise.resolve();
    expect(staleError).not.toHaveBeenCalled();
    expect(currentError).toHaveBeenCalledOnce();
    expect(preview.current()).toBeUndefined();
  });

  it("別のプレビューを選ぶと、先の読み込みが完了しても開かない", async () => {
    const requests = createPreviewRequests<"conversation" | "files">(() => "demo");
    let finishFirst!: (value: string) => void;
    const firstLoad = new Promise<string>(resolve => { finishFirst = resolve; });
    const first = createLazyPreview(() => firstLoad, value => ({ value }));
    const second = createLazyPreview(async () => "second", value => ({ value }));
    const firstAction = vi.fn();
    const secondAction = vi.fn();
    first.open(firstAction, ...requests.intent({ origin: "conversation", isOpen: () => true }));
    second.open(secondAction, ...requests.intent({ origin: "files", isOpen: () => true }));
    await Promise.resolve();
    expect(secondAction).toHaveBeenCalledWith({ value: "second" });

    finishFirst("first");
    await firstLoad;
    expect(firstAction).not.toHaveBeenCalled();
    expect(first.current()).toBeUndefined();
  });

  it("失敗を要求元に表示し、新しい操作で消す", async () => {
    const requests = createPreviewRequests<"conversation" | "files">(() => "demo");
    const preview = createLazyPreview(() => Promise.reject(new Error("chunk failed")), () => ({}));
    preview.open(vi.fn(), ...requests.intent({ origin: "conversation", isOpen: () => true }));
    await Promise.resolve();
    expect(requests.failure()).toBe("conversation");

    preview.open(vi.fn(), ...requests.intent({ origin: "files", isOpen: () => true }));
    expect(requests.failure()).toBeUndefined();
    await Promise.resolve();
    expect(requests.failure()).toBe("files");
    requests.invalidate();
    expect(requests.failure()).toBeUndefined();
  });

  it("接続先や操作元が変わると待っていた要求を無効にする", () => {
    let endpoint = "host-a";
    let isOpen = true;
    const requests = createPreviewRequests(() => endpoint);
    const origin = { origin: "files", isOpen: () => isOpen };
    const [first] = requests.intent(origin);
    expect(first()).toBe(true);
    endpoint = "host-b";
    expect(first()).toBe(false);

    const [second] = requests.intent(origin);
    expect(second()).toBe(true);
    isOpen = false;
    expect(second()).toBe(false);
  });
});
