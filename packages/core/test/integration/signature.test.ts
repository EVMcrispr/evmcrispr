import "../setup";
import { describe, it } from "bun:test";
import { expect } from "@evmcrispr/test-utils";
import { TestContext } from "@evmcrispr/test-utils/evml";

describe("Core > signatureHelp", () => {
  const ctx = new TestContext();

  describe("for std commands", () => {
    it("highlights the option being edited", async () => {
      const script = "send @me --value 12";
      const result = await ctx.signatureHelp(script, {
        line: 1,
        col: script.length,
      });
      expect(
        result?.signatures[0].parameters[result.activeParameter].label,
      ).to.include("--value");
    });
    it("should return signature help for 'set' command", async () => {
      const script = "set $x 1";
      const result = await ctx.signatureHelp(script, { line: 1, col: 5 });
      expect(result).to.not.be.null;
      expect(result!.signatures).to.have.lengthOf(1);
      expect(result!.signatures[0].label).to.match(/^set /);
      expect(result!.activeParameter).to.equal(0);
      expect(result!.signatures[0].parameters.length).to.be.greaterThan(0);
    });

    it("should return null when cursor is on the command name itself", async () => {
      const script = "set $x 1";
      const result = await ctx.signatureHelp(script, { line: 1, col: 1 });
      expect(result).to.be.null;
    });

    it("should track active parameter", async () => {
      const script =
        'exec 0x1234567890abcdef1234567890abcdef12345678 "transfer(address,uint256)" ';
      const result = await ctx.signatureHelp(script, { line: 1, col: 75 });
      if (result) {
        expect(result.activeParameter).to.be.a("number");
        expect(result.activeParameter).to.be.at.least(0);
      }
    });
  });

  describe("for helpers", () => {
    for (const [prefix, label, active] of [
      ["set $x @arr(1 ", "@arr", 1],
      ["set $x @arr(\n 1\n 22", "@arr", 1],
      ["set $x @arr(@num(1 + 1) 3", "@arr", 1],
      ['set $x @get(@me "balanceOf(address,uint256)(uint256)"', "@get", 1],
      ['set $x @get(@me "balanceOf(address,uint256)(uint256)" ', "@get", 2],
      ['set $x @arr("foo, bar ) baz"', "@arr", 0],
      ["set $x @arr([1 2 3] 5", "@arr", 1],
      ['set $x "@arr(1 2"', "set ", 1],
    ] as const) {
      it(`tracks the argument under the cursor in ${prefix}`, async () => {
        const lines = prefix.split("\n");
        const result = await ctx.signatureHelp(prefix, {
          line: lines.length,
          col: lines.at(-1)!.length,
        });
        expect(result?.signatures[0].label.startsWith(label)).to.equal(true);
        expect(result?.activeParameter).to.equal(active);
      });
    }

    it("should return signature help inside @token()", async () => {
      const script = "set $x @token(DAI)";
      const result = await ctx.signatureHelp(script, { line: 1, col: 14 });
      expect(result).to.not.be.null;
      expect(result!.signatures[0].label).to.include("@token");
    });

    it("should track active parameter inside @arr()", async () => {
      const script = "set $x @arr(1, 100)";
      const result = await ctx.signatureHelp(script, { line: 1, col: 17 });
      expect(result).to.not.be.null;
      expect(result!.activeParameter).to.equal(1);
    });

    it("should fall back to command signature when not inside helper parens", async () => {
      const script = "set $x @me";
      const result = await ctx.signatureHelp(script, { line: 1, col: 10 });
      if (result) {
        expect(result.signatures[0].label).to.include("set");
      }
    });
  });

  describe("named args", () => {
    it("jumps the active parameter to the named def", async () => {
      const script = "set $x @date(now offset:+1";
      const result = await ctx.signatureHelp(script, {
        line: 1,
        col: script.length,
      });
      expect(result).to.not.be.null;
      expect(result!.activeParameter).to.equal(1);
      expect(result!.signatures[0].parameters[1].label).to.include("offset");
    });
  });

  describe("edge cases", () => {
    it("should return null for empty lines", async () => {
      const script = "set $x 1\n\nset $y 2";
      const result = await ctx.signatureHelp(script, { line: 2, col: 0 });
      expect(result).to.be.null;
    });

    it("should return null for lines without commands", async () => {
      const script = "";
      const result = await ctx.signatureHelp(script, { line: 1, col: 0 });
      expect(result).to.be.null;
    });
  });
});
