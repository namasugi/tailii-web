import { describe, expect, it } from "vitest";
import { sessionRecoveryText } from "../src/components/sessionRecovery";

describe("作業状態の再接続表示", () => {
  it.each([
    [undefined, "作業中"],
    ["reconnecting", "作業中・再接続中"],
    ["stale", "最終確認時は作業中"],
    ["syncing", "状態を確認中"],
  ] as const)("接続状態が %s のときのラベル", (recovery, label) => {
    expect(sessionRecoveryText("作業中", recovery)).toBe(label);
  });
});
