import "../../setup";
import { it } from "bun:test";
import { Num } from "@evmcrispr/sdk";
import { expect } from "@evmcrispr/test-utils";
import { describeHelper, evml, Interpreter } from "@evmcrispr/test-utils/evml";
import { custom, toHex } from "viem";
import { helpers } from "../../../src/_generated";

describeHelper(
  "@block",
  {
    cases: [
      {
        name: "should return [number, timestamp] for the latest block",
        input: "@block()",
        validate: (result) => {
          expect(result).to.be.an("array");
          expect(result).to.have.lengthOf(2);
          const [blockNum, timestamp] = result;
          expect(Number(blockNum)).to.be.greaterThan(0);
          expect(Number(timestamp)).to.be.greaterThan(0);
        },
      },
      {
        name: "should return [number, timestamp] for a specific block",
        input: "@block(1)",
        validate: (result) => {
          expect(result).to.be.an("array");
          expect(result).to.have.lengthOf(2);
          expect(result[0].eq(Num(1n))).to.be.true;
          expect(Number(result[1])).to.be.greaterThan(0);
        },
      },
    ],
    errorCases: [
      {
        name: "checks the block number before display rounding",
        input: "@block(@num(1 + 1 / 1e20))",
        error: "block number must be a non-negative integer",
      },
      {
        name: "does not ask for a negative block",
        input: "@block(-1)",
        error: "block number must be a non-negative integer",
      },
    ],
    docCases: [
      {
        description: "Get latest block number and timestamp",
        code: `set [$num $timestamp] @block()\nprint $num\nprint $timestamp`,
      },
      {
        description: "Get a specific block's timestamp",
        code: `set [$num $timestamp] @block(1)\nprint $timestamp`,
      },
    ],
    sampleArgs: ["1"],
  },
  helpers.block.argDefs,
);

it("@block checks the block a node returned, including genesis", async () => {
  const interpreter = new Interpreter(evml.registry, {
    chainId: 1,
    transports: {
      1: custom({
        request: async () => ({
          hash: toHex(9n, { size: 32 }),
          number: "0x1",
          timestamp: "0x3",
          transactions: [],
        }),
      }),
    },
  });
  const error = await interpreter.interpret("print @block(0)").then(
    () => "",
    (e: Error) => e.message,
  );
  expect(error).to.include("asked for block 0");
});
