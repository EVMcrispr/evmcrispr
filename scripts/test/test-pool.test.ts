import { describe, expect, it } from "bun:test";
import { parseRunnerArgs, partsOf, runPool, splitFiles } from "../test-pool";

describe("the test runner's arguments", () => {
  it("takes filters and options in any order", () => {
    expect(
      parseRunnerArgs(["std", "--jobs", "3", "--no-cache", "ens"]),
    ).toEqual({ filters: ["std", "ens"], noCache: true, jobs: 3, files: [] });
    expect(parseRunnerArgs(["--jobs=2"]).jobs).toBe(2);
  });

  it("refuses what it does not know", () => {
    expect(() => parseRunnerArgs(["--job", "3"])).toThrow("unknown option");
    for (const jobs of ["0", "1.5", "many"])
      expect(() => parseRunnerArgs(["--jobs", jobs])).toThrow("whole number");
  });
});

describe("running N at a time", () => {
  it("starts them in order, never more than N, and each once", async () => {
    let now = 0;
    let most = 0;
    const order: number[] = [];
    await runPool([1, 2, 3, 4, 5], 2, async (n) => {
      order.push(n);
      most = Math.max(most, ++now);
      await Bun.sleep(5);
      now--;
    });
    expect(order).toEqual([1, 2, 3, 4, 5]);
    expect(most).toBe(2);
  });
});

describe("splitting a suite", () => {
  const file = (name: string, weight: number) => ({ name, weight });

  it("puts every file in one part, and evens the parts out", () => {
    const parts = splitFiles(
      [file("a", 1), file("b", 5), file("c", 4), file("d", 2)],
      2,
    );
    expect(parts.map((part) => part.map(({ name }) => name).sort())).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
  });

  it("makes no empty part", () => {
    expect(splitFiles([file("a", 1)], 3)).toEqual([[file("a", 1)]]);
  });

  it("splits only a suite that is much of the whole", () => {
    expect(partsOf([40, 5, 5, 10], 4)).toEqual([5, 1, 1, 1]);
    expect(partsOf([40, 5], 1)).toEqual([1, 1]);
    expect(partsOf([0, 0], 4)).toEqual([1, 1]);
  });
});
