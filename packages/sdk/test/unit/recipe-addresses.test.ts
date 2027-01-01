import { expect, test } from "bun:test";
import {
  COLLECTIONS_ADDRESS,
  CORE_ADDRESS,
  EXPRESSIONS_ADDRESS,
} from "../../src/onchain/addresses";
import { expressionsAddress } from "../../src/onchain/expressions";
import { zipParam } from "../../src/onchain/recipes";
import type { CompileCtx } from "../../src/onchain/types";

const ctx = { core: CORE_ADDRESS } as unknown as CompileCtx;

test("zip defaults to Collections and respects an explicit deployment", () => {
  const zip = (context: CompileCtx) => zipParam(context, "0x12", "0x34");
  const standard = zip({ ...ctx, collections: COLLECTIONS_ADDRESS });
  expect(zip(ctx)).toEqual(standard);
  expect(zip({ ...ctx, collections: CORE_ADDRESS })).not.toEqual(standard);
});

test("expressions default to the canonical deployment unless overridden", () => {
  expect(expressionsAddress(ctx)).toBe(EXPRESSIONS_ADDRESS);
  expect(expressionsAddress({ ...ctx, expressions: CORE_ADDRESS })).toBe(
    CORE_ADDRESS,
  );
});
