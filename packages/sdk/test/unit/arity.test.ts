import { describe, expect, it } from "bun:test";
import type { Node } from "../../src/types/ast";
import { NodeType } from "../../src/types/ast";
import { ComparisonType, checkComparisonError } from "../../src/utils/args";
import { computeCommandArity } from "../../src/utils/arity";
import type { ArgDef } from "../../src/utils/schema";

// Minimal arg nodes (only `type` matters to the arity computation).
const lit = (): Node => ({ type: NodeType.StringLiteral, value: "x" });
const block = (): Node => ({ type: NodeType.BlockExpression, body: [] }) as any;
const args = (...ns: Node[]): Node[] => ns;

describe("computeCommandArity", () => {
  it("respects a range with zero as both endpoints", () => {
    const range = { type: ComparisonType.Between, minValue: 0, maxValue: 0 };
    expect(checkComparisonError(0, range)).toBe(false);
    expect(checkComparisonError(1, range)).toBe(true);
  });

  it("identifies which required trailing block is missing", () => {
    const defs: ArgDef[] = [
      { name: "before", type: "block" },
      { name: "after", type: "block" },
      { name: "cleanup", type: "block", optional: true },
    ];
    expect(computeCommandArity(defs, []).missingBlockName).toBe("before");
    expect(computeCommandArity(defs, [block()]).missingBlockName).toBe("after");
    expect(
      computeCommandArity(defs, [block(), block()]).missingBlockName,
    ).toBeUndefined();
  });
  it("requires an exact count for fixed args", () => {
    const defs: ArgDef[] = [
      { name: "a", type: "string" },
      { name: "b", type: "string" },
    ];
    expect(computeCommandArity(defs, args(lit())).isError).toBe(true);
    expect(computeCommandArity(defs, args(lit(), lit())).isError).toBe(false);
    expect(computeCommandArity(defs, args(lit(), lit(), lit())).isError).toBe(
      true,
    );
  });

  it("allows a range for optional args", () => {
    const defs: ArgDef[] = [
      { name: "a", type: "string" },
      { name: "b", type: "string", optional: true },
    ];
    expect(computeCommandArity(defs, args(lit())).isError).toBe(false);
    expect(computeCommandArity(defs, args(lit(), lit())).isError).toBe(false);
    expect(computeCommandArity(defs, args()).isError).toBe(true);
  });

  it("allows any count at or above the minimum for rest args", () => {
    const defs: ArgDef[] = [
      { name: "a", type: "string" },
      { name: "rest", type: "string", rest: true },
    ];
    expect(computeCommandArity(defs, args()).isError).toBe(true);
    expect(computeCommandArity(defs, args(lit())).isError).toBe(false);
    expect(
      computeCommandArity(defs, args(lit(), lit(), lit(), lit())).isError,
    ).toBe(false);
  });

  it("extracts a trailing block and reports a missing required block", () => {
    const defs: ArgDef[] = [
      { name: "cond", type: "bool" },
      { name: "body", type: "block" },
    ];
    const withBlock = computeCommandArity(defs, args(lit(), block()));
    expect(withBlock.isError).toBe(false);
    expect(withBlock.blockNodes[0]).toBeDefined();
    expect(withBlock.effectiveArgCount).toBe(1);

    const missing = computeCommandArity(defs, args(lit()));
    expect(missing.missingBlockName).toBe("body");
  });

  it("treats a union block that received no block as a regular arg", () => {
    // `def`-style: `<name> <params> <body:[expression, block]>`
    const defs: ArgDef[] = [
      { name: "name", type: "string" },
      { name: "body", type: ["expression", "block"] },
    ];
    const asExpr = computeCommandArity(defs, args(lit(), lit()));
    expect(asExpr.useFullDefs).toBe(true);
    expect(asExpr.isError).toBe(false);

    const asBlock = computeCommandArity(defs, args(lit(), block()));
    expect(asBlock.useFullDefs).toBe(false);
    expect(asBlock.isError).toBe(false);
  });
});
