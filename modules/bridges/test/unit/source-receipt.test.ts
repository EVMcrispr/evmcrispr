import { describe, expect, it } from "bun:test";
import { custom } from "viem";
import { arbitrum, base, gnosis, mainnet } from "viem/chains";
import { findSourceReceipt } from "../../src/utils/receipts";

const HASH = `0x${"12".repeat(32)}` as const;
const receipt = {
  transactionHash: HASH,
  blockHash: HASH,
  blockNumber: "0x1",
  transactionIndex: "0x0",
  gasUsed: "0x1",
  cumulativeGasUsed: "0x1",
  effectiveGasPrice: "0x1",
  from: "0x00000000000000000000000000000000000A11cE",
  to: null,
  contractAddress: null,
  logsBloom: "0x",
  status: "0x1",
  type: "0x2",
  logs: [],
};

/** Chains where the transaction is on `where` and every other has none, or
 *  cannot answer. */
const module = (where: number | undefined) => {
  const asked = new Set<number>();
  return {
    asked,
    getChainId: async () => arbitrum.id,
    getTransport: (id: number) =>
      custom({
        async request() {
          asked.add(id);
          if (id === gnosis.id) throw new Error("this RPC is down");
          return id === where ? receipt : null;
        },
      }),
  } as any;
};

describe("Bridges > the transaction that started a transfer", () => {
  it("is looked for on every chain, one that does not answer included", async () => {
    expect(await findSourceReceipt(module(base.id), HASH)).toMatchObject({
      chainId: base.id,
      hash: HASH,
    });
  });

  it("is looked for only on the chain that is named", async () => {
    const mod = module(base.id);
    await expect(findSourceReceipt(mod, HASH, mainnet.id)).rejects.toThrow(
      `couldn't find transaction ${HASH} on Ethereum`,
    );
    expect([...mod.asked]).toEqual([mainnet.id]);
  });

  it("is not found, in words, when no chain has it", async () => {
    await expect(findSourceReceipt(module(undefined), HASH)).rejects.toThrow(
      "on any supported chain; pass --from-chain",
    );
  });
});
