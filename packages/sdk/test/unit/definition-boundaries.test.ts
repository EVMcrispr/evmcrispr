import { expect, test } from "bun:test";
import { encodeAbiParameters, type Hex } from "viem";
import { applyValueLens, lensPath } from "../../src/onchain/compile";
import { bytesTail } from "../../src/onchain/layout";
import { plainForm, variablesOf } from "../../src/onchain/nodes";
import { type Node, NodeType } from "../../src/types";

test("literal byte tails match the ABI after the head offset", () => {
  for (const length of [0, 1, 15, 16, 17, 31, 32, 33, 63, 64, 65]) {
    const data: Hex = `0x${"af".repeat(length)}`;
    expect(bytesTail(data)).toBe(
      encodeAbiParameters([{ type: "bytes" }], [data]).slice(66),
    );
  }
});

test("a lens can use one rest per level and rejects ambiguous selections", () => {
  expect(lensPath(["...", ["...", "$", "_"]])).toEqual([-1, -2]);
  expect(() => lensPath([["...", "$", "..."]])).toThrow("at most one");
  expect(() => applyValueLens([1], ["_", "$"])).toThrow("out of bounds");
  expect(() => applyValueLens([1], ["...", "$", "_"])).toThrow("out of bounds");
});

test("the plain form preserves helper provenance and leaves inner definitions alone", () => {
  const helper = {
    type: NodeType.HelperFunctionExpression,
    name: "read!",
    args: [],
  } as unknown as Node;
  const inner = {
    type: NodeType.CommandExpression,
    name: "def",
    args: [helper, { type: NodeType.VariableIdentifier, value: "$inner" }],
  } as unknown as Node;
  const body = {
    type: NodeType.BlockExpression,
    body: [inner, helper],
  } as unknown as Node;
  expect(variablesOf(body)).toEqual([]);
  expect(plainForm(body)).toMatchObject({
    body: [inner, { name: "read", wasOnchain: true }],
  });
});
