import { describe, expect, it } from "bun:test";
import { compileOperand, constOperand } from "../../src/onchain/compile";
import type { CompileCtx } from "../../src/onchain/types";
import { NodeType } from "../../src/types/ast";

/** A quoted literal that looks numeric is still a string: the decimal
 *  strings @num.format! produces compare against `"1.5"`, not 1.5. */
const ctx = {
  interpreters: {
    interpretNode: async (n: any) => n?.value,
    interpretNodes: async (ns: any[]) => ns.map((n) => n?.value),
  },
} as unknown as CompileCtx;

describe("quoted numeric literals", () => {
  it("keeps a string literal node a String operand", async () => {
    const o = await compileOperand(ctx, {
      type: NodeType.StringLiteral,
      value: "1.5",
    } as any);
    expect(o).toEqual({ kind: "const", cat: "String", value: "1.5" });
  });

  it("takes text for text, and a number or a boolean for what it is", () => {
    expect(constOperand("1.5").cat).toBe("String");
    expect(constOperand("true").cat).toBe("String");
    expect(constOperand(-2).cat).toBe("Int");
    expect(constOperand(true).cat).toBe("Bool");
  });

  it("still classifies quoted addresses and hex", () => {
    expect(constOperand("0x6B175474E89094C44Da98b954EedeAC495271d0F").cat).toBe(
      "Address",
    );
    expect(constOperand("0xabcd").cat).toBe("Bytes");
  });
});
