import { describe, expect, it } from "bun:test";
import { parseRunnerArgs, runPool } from "../test-pool";

describe("the test runner's arguments", () => {
  it("takes filters and options in any order", () => {
    expect(
      parseRunnerArgs(["std", "--jobs", "3", "--no-cache", "ens"]),
    ).toEqual({ filters: ["std", "ens"], noCache: true, jobs: 3 });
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
