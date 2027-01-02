import { describe, expect, it } from "bun:test";
import { readPhrase } from "@evmcrispr/sdk/host";
import type { PublicClient } from "viem";
import { operationReader } from "../../src/follow";

const reader = (...timestamps: bigint[]) => {
  let i = 0;
  const read = operationReader(
    {
      readContract: async () =>
        timestamps[Math.min(i++, timestamps.length - 1)],
      // The chain's clock is the wall's.
      getBlock: async () => ({
        timestamp: BigInt(Math.floor(Date.now() / 1000)),
      }),
    } as unknown as PublicClient,
    "0x3333333333333333333333333333333333333333",
    `0x${"12".repeat(32)}`,
  );
  return async () => {
    const stage = await read();
    return {
      end: stage.end,
      detail: await readPhrase(stage.detail as any, {} as any),
    };
  };
};
const scheduled = { end: undefined, detail: "Scheduled" };
const cancelled = { end: "stopped", detail: "Cancelled on-chain" };

describe("Governor > where a timelock operation stands", () => {
  it("waits a few readings for one just scheduled to show", async () => {
    const read = reader(0n);
    expect(await read()).toEqual(scheduled as any);
    expect(await read()).toEqual(scheduled as any);
    expect(await read()).toEqual(cancelled as any);
  });

  it("is cancelled at once when it was there and is gone", async () => {
    const read = reader(BigInt(Math.floor(Date.now() / 1000) + 600), 0n);
    expect((await read()).end).toBeUndefined();
    expect(await read()).toEqual(cancelled as any);
  });

  it("is done when it was executed", async () => {
    expect(await reader(1n)()).toEqual({ end: "done", detail: "Executed" });
  });
});
