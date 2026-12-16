import { describe, expect, it } from "bun:test";
import type { Log } from "viem";
import {
  arbExecutableBlock,
  findL2ToL1Tx,
} from "../../src/adapters/lib/arbWithdrawal";
import realLog from "../fixtures/arb-l2-to-l1-tx.json";

// ArbSys's L2ToL1Tx from a real withdrawal on Arbitrum One (December 2026).
const log = realLog as unknown as Log;

describe("Bridges > Arbitrum withdrawals", () => {
  it("reads the withdrawal from ArbSys's L2ToL1Tx", () => {
    const withdrawal = findL2ToL1Tx([log]);
    expect(withdrawal?.position).toBe(168546n);
    expect(withdrawal?.destination.toLowerCase()).toBe(
      "0xa3a7b6f88361f48403514059f1f16c8e78d60eec",
    );
  });

  it("ignores the same event from any contract but ArbSys", () => {
    const forged = {
      ...log,
      address: "0x0000000000000000000000000000000000000065",
    } as Log;
    expect(findL2ToL1Tx([forged])).toBeUndefined();
  });

  it("dates a covered message to its assertion's confirmation", () => {
    expect(
      arbExecutableBlock({
        currentBlock: 1_000n,
        confirmPeriodBlocks: 45_818n,
        coveringAssertionCreatedAt: 900n,
      }),
    ).toBe(900n + 45_818n + 20n);
  });

  it("dates an uncovered message a full period after the next assertion", () => {
    expect(
      arbExecutableBlock({
        currentBlock: 1_000n,
        confirmPeriodBlocks: 45_818n,
      }),
    ).toBe(1_000n + 45_818n + 75n + 20n);
  });
});
