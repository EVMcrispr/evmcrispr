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
const module = (
  where: number | number[] | undefined,
  answer: unknown = receipt,
) => {
  const asked = new Set<number>();
  return {
    asked,
    getChainId: async () => arbitrum.id,
    getTransport: (id: number) =>
      custom({
        async request() {
          asked.add(id);
          if (id === gnosis.id) throw new Error("this RPC is down");
          return (Array.isArray(where) ? where.includes(id) : id === where)
            ? answer
            : null;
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

  it("does not choose a source by probe order when two chains return the hash", async () => {
    const mod = module([mainnet.id, base.id]);
    await expect(findSourceReceipt(mod, HASH)).rejects.toThrow(
      /several chains.*from-chain/,
    );
    expect(await findSourceReceipt(mod, HASH, base.id)).toMatchObject({
      chainId: base.id,
    });
  });

  it.each([
    [{ status: "0x0" }, "reverted"],
    [{ transactionHash: `0x${"ef".repeat(32)}` }, "another transaction"],
    [{ logs: [{ removed: true }] }, "removed log"],
    [
      { logs: [{ transactionHash: `0x${"ab".repeat(32)}` }] },
      "inconsistent log",
    ],
  ] as const)(
    "refuses an unusable source receipt %j",
    async (change, reason) => {
      const mod = module(base.id, { ...receipt, ...change });
      await expect(findSourceReceipt(mod, HASH, base.id)).rejects.toThrow(
        reason,
      );
    },
  );

  it("only accepts logs at the transaction's index in its block", async () => {
    const log = {
      transactionHash: HASH,
      blockHash: HASH,
      blockNumber: "0x1",
      transactionIndex: "0x0",
    };
    const source = (transactionIndex: string) =>
      module(base.id, { ...receipt, logs: [{ ...log, transactionIndex }] });
    expect(
      (await findSourceReceipt(source("0x0"), HASH, base.id)).logs,
    ).toHaveLength(1);
    await expect(
      findSourceReceipt(source("0x1"), HASH, base.id),
    ).rejects.toThrow("inconsistent log");
  });

  it("is not found, in words, when no chain has it", async () => {
    await expect(findSourceReceipt(module(undefined), HASH)).rejects.toThrow(
      "on any supported chain; pass --from-chain",
    );
  });
});
