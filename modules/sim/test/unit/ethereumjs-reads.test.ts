import "../setup";
import { afterAll, beforeEach, expect, it } from "bun:test";
import { type Address, createPublicClient, numberToHex } from "viem";
import { createEthereumJSBackend } from "../../src/lib/ethereumjs-backend";
import { stubNode } from "../fixtures/stub-node";

// The fork stands on one block, so what the node says of it does not change:
// it is asked once, also when what the answer was for is undone.

const FROM: Address = "0x64c007ba4ab6184753dc1e8e7263e8d06831c5f6";
/** Reads its slot 0. */
const READER: Address = "0x00000000000000000000000000000000000e0001";
/** Calls READER, and reverts. */
const REVERTER: Address = "0x00000000000000000000000000000000000e0002";

const node = stubNode({
  [FROM]: { balance: 10n ** 18n },
  [READER]: { code: "0x5f545000", storage: { "0x0": 7n } },
  [REVERTER]: { code: `0x5f5f5f5f5f73${READER.slice(2)}5af15f5ffd` },
});
afterAll(() => node.stop());
beforeEach(() => {
  node.asked.length = 0;
});

const again = () => {
  const asked = node.asked.map((q) => JSON.stringify(q));
  return asked.filter((q, i) => asked.indexOf(q) < i);
};
const start = () =>
  createEthereumJSBackend({ upstreamRpcUrl: node.url, chainId: 100 });

it("asks for nothing twice when a call that read it reverts", async () => {
  const sim = (await start()).simContext!({ from: FROM });
  const call = () =>
    sim.call({
      ...{ caller: FROM, to: REVERTER, data: "0x", value: 0n },
      ...{ gas: 1_000_000n, isStatic: false },
    });
  await sim.checkpoint();
  for (let i = 0; i < 2; i++) {
    await sim.checkpoint();
    expect((await call()).success).toBe(false);
    await sim.revert();
  }
  await sim.commit();
  expect(node.asked.map((q) => q.method)).toContain("eth_getStorageAt");
  expect(again()).toEqual([]);
});

it("asks again for what the node failed to answer", async () => {
  const backend = await start();
  const send = () => backend.handleAction({ from: FROM, to: READER });
  node.failing.add(0n);
  await expect(send()).rejects.toThrow();
  node.failing.delete(0n);
  expect((await send())?.status).toBe("success");
});

/** Reads slots 0, 1 and 2, one after another. */
const CHAIN: Address = "0x00000000000000000000000000000000000e0003";
const slot = (n: bigint) => numberToHex(n, { size: 32 });

/** A call of CHAIN, and what was asked of a node that lists `slots` for it. */
async function listing(slots: bigint[], failing?: bigint) {
  const listed = stubNode({
    [CHAIN]: {
      code: "0x5f54600154016002540160005260205ff3",
      storage: { "0x0": 1n, "0x1": 2n, "0x2": 4n },
    },
  });
  try {
    listed.answers.eth_createAccessList = {
      accessList: [{ address: CHAIN, storageKeys: slots.map(slot) }],
    };
    if (failing !== undefined) listed.failing.add(failing);
    const backend = await createEthereumJSBackend({
      upstreamRpcUrl: listed.url,
      chainId: 100,
    });
    const client = createPublicClient({ transport: backend.transport });
    const call = async () =>
      BigInt((await client.call({ to: CHAIN, data: "0x01" })).data!);
    expect(await call()).toBe(7n);
    expect(await call()).toBe(7n);
    return listed.asked.map(({ method, params }) =>
      method === "eth_getStorageAt" ? Number(params[1]) : method,
    );
  } finally {
    listed.stop();
  }
}

it("fetches together what the node lists for a call, once", async () => {
  const asked = await listing([0n, 1n, 2n, 9n]);
  expect(asked.filter((q) => q === "eth_createAccessList")).toHaveLength(1);
  // Slot 9 is listed and never read: only the list can have asked for it.
  expect(asked).toContain(9);
  for (const n of [0, 1, 2])
    expect(asked.filter((q) => q === n)).toHaveLength(1);
});

it("reads by itself what the list leaves out or cannot bring", async () => {
  expect(await listing([1n])).toContain(2);
  expect(await listing([0n, 1n, 2n, 9n], 9n)).toContain(2);
});
