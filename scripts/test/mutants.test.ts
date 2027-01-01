import { describe, expect, it } from "bun:test";
import { mergeHits, parseLcov, toLcov } from "../coverage";
import { applyMutant, failedTest, mutantsOf, sample } from "../mutants";
import { ROOT, testSuites } from "../test-suites";

const broken = (source: string) =>
  mutantsOf(source, "a.ts").map((m) => applyMutant(source, m));

describe("ways to break a source", () => {
  it("turns conditions and operators around, one at a time", () => {
    expect(broken("f(a === b && c < 1);")).toEqual([
      "f(a !== b && c < 1);",
      "f(a === b || c < 1);",
      "f(a === b && c <= 1);",
    ]);
    expect(broken("if (a) b();")).toEqual(["if (false) b();"]);
    expect(broken("f(!a, true, a ?? b);")).toEqual([
      "f(a, true, a ?? b);",
      "f(!a, false, a ?? b);",
      "f(!a, true, a);",
    ]);
  });

  it("leaves types, strings, comments and clocks alone", () => {
    for (const source of [
      "type A = true | B<C>;",
      "let a: true;",
      'f("a === b", `x && y`); // a === b',
      'f("a" + b);',
      "f(until < Date.now());",
    ])
      expect(broken(source), source).toEqual([]);
    expect(broken("f((a as true) === b);")).toEqual(["f((a as true) !== b);"]);
  });

  it("is placed right after characters of several bytes", () => {
    const source = '// ═ é 🎉\nf("🎉", a === b);';
    expect(broken(source)).toEqual(['// ═ é 🎉\nf("🎉", a !== b);']);
    expect(mutantsOf(source, "a.ts")[0].line).toBe(2);
  });

  it("only swaps the operator outside comments between operands", () => {
    expect(broken("f(a /* > */ > /* > */ b);")).toEqual([
      "f(a /* > */ >= /* > */ b);",
    ]);
    expect(broken("f(a // &&\n && b);")).toEqual(["f(a // &&\n || b);"]);
    expect(broken("f(a /* units */ / b);")).toEqual(["f(a /* units */ * b);"]);
  });

  it("never samples an unchanged or duplicate literal condition", () => {
    expect(broken("if (false) f();")).toEqual(["if (true) f();"]);
    expect(broken("if (true) f();")).toEqual(["if (false) f();"]);
  });

  it("counts removal from a chain of negations only once", () => {
    expect(broken("f(!!x, !!!y);")).toEqual(["f(!x, !!!y);", "f(!!x, !!y);"]);
  });

  it("removes the entire fallback and preserves the left operand's grouping", () => {
    expect(broken("f(a ?? (b));")).toEqual(["f(a);"]);
    expect(broken("f((a as number) ?? 0);")).toEqual(["f((a as number));"]);
    expect(broken("f(a // ??\n ?? (b));")).toEqual(["f(a // ??\n );"]);
  });
});

describe("a sample", () => {
  it("is the same for the same seed, and repeats nothing", () => {
    const items = Array.from({ length: 50 }, (_, i) => i);
    const ten = sample(items, 10, 7);
    expect(sample(items, 10, 7)).toEqual(ten);
    expect(sample(items, 10, 8)).not.toEqual(ten);
    expect(new Set(ten).size).toBe(10);
    expect(sample(items, 99, 7)).toHaveLength(50);
  });
});

describe("coverage", () => {
  it("adds up what the suites ran of each source, and only of sources", () => {
    const one = parseLcov(
      "SF:src/a.ts\nDA:1,2\nDA:2,0\nend_of_record\nSF:test/b.ts\nDA:1,1\n",
      "/r/modules/x",
      "/r",
    );
    const two = parseLcov(
      "SF:../../modules/x/src/a.ts\nDA:2,1\n",
      "/r/packages/y",
      "/r",
    );
    expect(toLcov(mergeHits([one, two]))).toBe(
      "SF:modules/x/src/a.ts\nDA:1,2\nDA:2,1\nLF:2\nLH:2\nend_of_record\n",
    );
  });

  it("knows every workspace's suites", () => {
    const ids = testSuites().map((s) => s.id);
    expect(ids).toContain("modules/std/integration");
    expect(ids).toContain("apps/evmcrispr-terminal");
  });

  it("includes each discovered unit suite in the CI unit command", async () => {
    // Coverage invokes Bun directly. Turbo only runs workspaces declaring the task.
    const missing: string[] = [];
    for (const { pkg, dir } of testSuites()) {
      if (dir === "./test/integration") continue;
      const { scripts } = await Bun.file(`${ROOT}/${pkg}/package.json`).json();
      if (!scripts?.["test:unit"]?.trim()) missing.push(pkg);
    }
    expect(missing).toEqual([]);
  });
});

describe("judging mutation runs", () => {
  it("only credits a test that actually failed", () => {
    expect(failedTest("(fail) sums all transfers [1.01ms]\n")).toBe(
      "sums all transfers",
    );
    expect(
      failedTest(
        "error: Failed to start server. Is port 0 in use?\ncode: EADDRINUSE",
      ),
    ).toBeUndefined();
    expect(
      failedTest("Unhandled error between tests\n 1 fail"),
    ).toBeUndefined();
  });
});
