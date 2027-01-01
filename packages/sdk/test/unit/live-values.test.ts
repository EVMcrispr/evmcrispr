import { expect, it } from "bun:test";
import type { PublicClient } from "viem";
import {
  arithCombine,
  cmpCombine,
  compileOperand,
  constOperand,
  operandNode,
  scalarRead,
} from "../../src/onchain/compile";
import { resolveOperand } from "../../src/onchain/decode";
import { operandAs } from "../../src/onchain/def-types";
import { compileOnchainHelper } from "../../src/onchain/dispatch";
import { rawParam, toWord } from "../../src/onchain/erc8211";
import { liveArray, liveRead, runtimeValue } from "../../src/onchain/live";
import { isRuntimeValue } from "../../src/onchain/smart-types";
import type { CompileCtx } from "../../src/onchain/types";
import { type HelperFunctionNode, NodeType } from "../../src/types";
import { Num } from "../../src/utils/Num";
import { address, bytes, text, type Value } from "../../src/utils/value";

const ctx = {
  core: "0x0000000000000000000000000000000000000001",
  operators: "0x0000000000000000000000000000000000000002",
} as unknown as CompileCtx;

it("rejects a scalar where a definition expects a tuple with one field", () => {
  const word = liveRead(rawParam(toWord(1n)), "uint256");
  expect(() =>
    operandAs(
      ctx,
      "pair",
      { type: "tuple", components: [{ type: "uint256" }] },
      word,
    ),
  ).toThrow("pair is not a value");
});

it("uses the evaluated scalar itself for folded expressions", async () => {
  const hex = "0x1111111111111111111111111111111111111111";
  for (const known of [
    Num(5).withSigned(true),
    true,
    address(hex),
    bytes(hex),
    text(hex),
  ]) {
    const result: Value = constOperand(known);
    expect(result).toBe(known);
    expect(await resolveOperand({} as PublicClient, known)).toBe(known);
  }
  expect(cmpCombine(ctx, "Eq", Num(5).withSigned(true), Num(5))).toBe(true);
  expect(arithCombine(ctx, "Add", Num(1), Num(2))).toEqual(Num(3));
});

it("keeps a single ABI declaration and the source on the live value", async () => {
  const word = rawParam(toWord(5n));
  const read = scalarRead(word, { type: "int24" });
  expect(isRuntimeValue(read)).toBe(true);
  expect(read.param).toBe(word);
  expect(read.abiType.type).toBe("int24");
  expect("operand" in read || "cat" in read).toBe(false);
  const added = arithCombine(ctx, "Add", read, Num(1));
  if (!isRuntimeValue(added)) throw new Error("expected a live sum");
  expect(added.abiType.type).toBe("int256");
  const bound = await compileOperand(
    {
      ...ctx,
      interpreters: {
        interpretNode: async () => false,
      } as unknown as CompileCtx["interpreters"],
    },
    { type: NodeType.Bareword, value: "false" },
  );
  expect(bound).toBe(false);
  const folded = operandNode(false);
  expect(await compileOperand(ctx, folded)).toBe(false);
  expect(await compileOnchainHelper(ctx, folded as HelperFunctionNode)).toBe(
    false,
  );
});

it("keeps live values non-coercible when attaching read hints", () => {
  const read = scalarRead(rawParam(toWord(1n)), { type: "uint256" });
  expect(() => String({ ...read, scale: 2 })).toThrow(/runtime values/);
});

it("checks batch identity before composing a precompiled read", async () => {
  const value = runtimeValue(rawParam(toWord(1n)), { type: "uint256" }, "0x01");
  const other = {
    ...ctx,
    interpreters: { batchContext: { smartState: { plan: { salt: "0x02" } } } },
  } as unknown as CompileCtx;
  await expect(compileOperand(other, operandNode(value))).rejects.toThrow(
    /different smart batch/,
  );
});
it("describes packed records with the ABI of the full pair", () => {
  const lanes = [{ type: "uint256" }, { type: "bool" }];
  const pairs = liveArray(rawParam("0x"), {
    transport: "words",
    element: lanes[0],
    lanes,
  });
  expect(pairs.abiType).toEqual({ type: "tuple[]", components: lanes });
});
