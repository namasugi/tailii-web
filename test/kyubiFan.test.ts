import { describe, expect, test } from "vitest";
import { stageWidth, standingTailPositions, tailPositions } from "../src/kyubi/stageLayout";

const root = { x: stageWidth / 2, y: 388 };
const phone = { left: -52, right: 442, top: 13, bottom: 467 };

describe("the centered standing fan", () => {
  test("one tail points up and two open into a broad V", () => {
    const [center] = standingTailPositions(tailPositions(1), root, phone);
    const [left, right] = standingTailPositions(tailPositions(2), root, phone);
    expect(center).toMatchObject({ x: root.x, angle: 0 });
    expect(left!.angle).toBeLessThan(-.5);
    expect(left!.angle + right!.angle).toBeCloseTo(0);
    expect(right!.x - left!.x).toBeGreaterThan(265);
  });

  test("uses the available width and lowers both outer tails symmetrically", () => {
    const narrow = standingTailPositions(tailPositions(4), root, phone);
    const wide = standingTailPositions(tailPositions(4), root, { ...phone, left: -96, right: 486 });
    const [innerLeft, innerRight, outerLeft, outerRight] = wide;
    expect(outerRight!.x - outerLeft!.x).toBeGreaterThan(narrow[3]!.x - narrow[2]!.x + 60);
    expect(outerLeft!.y).toBeGreaterThan(innerLeft!.y + 90);
    expect(outerRight!.y).toBeGreaterThan(innerRight!.y + 90);
    expect(outerLeft!.x + outerRight!.x).toBeCloseTo(root.x * 2);
  });

  test("keeps every slot in the same order and inside a short stage", () => {
    const short = { left: -150, right: 540, top: 20, bottom: 249 };
    const hip = { x: root.x, y: 177 };
    const original = tailPositions(9);
    const tails = standingTailPositions(original, hip, short);
    expect(tails.map(({ fanIndex }) => fanIndex)).toEqual(original.map(({ fanIndex }) => fanIndex));
    expect(tails[0]!.x).toBe(hip.x);
    for (const tail of tails) {
      expect(tail.x).toBeGreaterThan(short.left + 32);
      expect(tail.x).toBeLessThan(short.right - 32);
      expect(tail.y).toBeGreaterThan(short.top + 32);
      expect(hip.y - Math.cos(tail.angle) * tail.length * .55 + tail.width * .55).toBeLessThan(short.bottom);
    }
  });
});
