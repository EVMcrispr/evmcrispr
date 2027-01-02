import { expect, test } from "bun:test";
import type { TransactionReceipt } from "viem";
import { computeFee } from "../../src/utils/txContext";

test("the total includes the blob gas actually charged and any L1 data fee", () => {
  const receipt = {
    gasUsed: 21_000n,
    effectiveGasPrice: 2n,
  } as TransactionReceipt;
  expect(computeFee(receipt)).toBe(42_000n);
  expect(
    computeFee({ ...receipt, blobGasPrice: 3n, blobGasUsed: 131_072n }),
  ).toBe(435_216n);
  const rollup = { ...receipt, l1Fee: 123n };
  expect(computeFee(rollup)).toBe(42_123n);
});
