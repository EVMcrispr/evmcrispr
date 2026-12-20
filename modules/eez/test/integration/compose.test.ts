import { describe, expect, it } from "bun:test";
import type { Address, Hex } from "viem";
import { encodeFunctionData, parseAbi, toHex } from "viem";
import { eezBaseAbi } from "../../src/abis";
import { EEZ_CHAINS } from "../../src/constants";
import {
  ACCEPT_ANY_PROOF,
  type CrossChainCall,
  callHash,
  eezL1ComposeAbi,
  eezL2ComposeAbi,
  encodeL1Batch,
  encodeL2Incoming,
  encodeL2Table,
  l1ToL2,
  l2ToL1,
  staticOnL1,
} from "../../src/utils/compose";
import {
  deployValue,
  eezForks,
  type Fork,
  fund,
  L1_ID,
  L2_ID,
  sendAs,
  USER,
} from "../forks";

const valueAbi = parseAbi([
  "function value() view returns (uint256)",
  "function setValue(uint256)",
]);
/** Rollup 2's proof system on Chiado (read from its rollup contract). */
const PROOF_SYSTEM: Address = "0x1FB73B0954026B91D9771A378cCd6b0c71100D4c";

async function rpc(fork: Fork, method: string, params: unknown[]) {
  return fork.client.request({ method, params } as any);
}

/** Runtime `STATICCALL(calldata[0:20], calldata[20:])`, returning or
 *  reverting with what it got: a contract that reads through a proxy. */
const READER_BYTECODE: Hex = `0x${
  "602c80600b6000396000f3601436038060146000376000356060" +
  "1c60006000836000845afa3d600060003e6027573d6000fd5b3d6000f3"
}`;

/** Send `txs` from USER into one block of `fork`. */
async function inOneBlock(fork: Fork, txs: { to: Address; data: Hex }[]) {
  await rpc(fork, "anvil_impersonateAccount", [USER]);
  await rpc(fork, "evm_setAutomine", [false]);
  try {
    const hashes: Hex[] = [];
    for (const tx of txs)
      hashes.push(
        (await rpc(fork, "eth_sendTransaction", [
          { from: USER, ...tx, gas: toHex(5_000_000n) },
        ])) as Hex,
      );
    await rpc(fork, "evm_mine", []);
    return Promise.all(
      hashes.map((hash) => fork.client.getTransactionReceipt({ hash })),
    );
  } finally {
    await rpc(fork, "evm_setAutomine", [true]);
  }
}

async function proxyOf(fork: Fork, address: Address, rollupId: bigint) {
  const manager = EEZ_CHAINS[fork.chainId].registry;
  const read = (functionName: "computeCrossChainProxyAddress") =>
    fork.client.readContract({
      address: manager,
      abi: eezBaseAbi,
      functionName,
      args: [address, rollupId],
    });
  const proxy = await read("computeCrossChainProxyAddress");
  if ((await fork.client.getCode({ address: proxy })) === undefined)
    await sendAs(fork, USER, {
      to: manager,
      data: encodeFunctionData({
        abi: eezBaseAbi,
        functionName: "createCrossChainProxy",
        args: [address, rollupId],
      }),
    });
  return proxy;
}

async function rootOf(l1: Fork): Promise<Hex> {
  const [, root] = await l1.client.readContract({
    address: EEZ_CHAINS[L1_ID].registry,
    abi: eezL1ComposeAbi,
    functionName: "rollups",
    args: [2n],
  });
  return root;
}

async function systemOf(l2: Fork): Promise<Address> {
  const system = await l2.client.readContract({
    address: EEZ_CHAINS[L2_ID].registry,
    abi: eezL2ComposeAbi,
    functionName: "SYSTEM_ADDRESS",
  });
  await fund(l2, system);
  return system;
}

/** What `target` answers `data` with, called by `from` on `fork`. */
async function farResult(
  fork: Fork,
  from: Address,
  target: Address,
  data: Hex,
) {
  try {
    const returnData = (await rpc(fork, "eth_call", [
      { from, to: target, data },
      "latest",
    ])) as Hex;
    return { success: true, returnData };
  } catch (err) {
    const data = (err as { cause?: { data?: Hex }; data?: Hex }).cause?.data;
    return { success: false, returnData: data ?? ("0x" as Hex) };
  }
}

const CALL: CrossChainCall = {
  isStatic: false,
  source: "0x00000000000000000000000000000000000000a1",
  sourceRollupId: 0n,
  target: "0x00000000000000000000000000000000000000b2",
  targetRollupId: 2n,
  value: 5n,
  gas: 0n,
  data: "0x55241077000000000000000000000000000000000000000000000000000000000000002a" as Hex,
};

describe("Eez > composing on forks", () => {
  it("hashes a call as both managers do", async () => {
    const { l1, l2 } = await eezForks();
    for (const [fork, id] of [
      [l1, L1_ID],
      [l2, L2_ID],
    ] as const) {
      const onChain = await fork.client.readContract({
        address: EEZ_CHAINS[id].registry,
        abi: eezBaseAbi,
        functionName: "computeCrossChainCallHash",
        args: [
          CALL.isStatic,
          CALL.source,
          CALL.sourceRollupId,
          CALL.target,
          CALL.targetRollupId,
          CALL.value,
          CALL.gas,
          CALL.data,
        ],
      });
      expect(callHash(CALL)).toBe(onChain);
    }
  }, 120_000);
});

describe("Eez > composing on forks > by hand", () => {
  it("runs an L1 call to a rollup contract through its proxy", async () => {
    const { l1, l2 } = await eezForks();
    const L1 = EEZ_CHAINS[L1_ID].registry;
    const L2 = EEZ_CHAINS[L2_ID].registry;
    const value = await deployValue(l2);
    await sendAs(l1, USER, {
      to: L1,
      data: encodeFunctionData({
        abi: eezBaseAbi,
        functionName: "createCrossChainProxy",
        args: [value, 2n],
      }),
    });
    const proxy = await l1.client.readContract({
      address: L1,
      abi: eezBaseAbi,
      functionName: "computeCrossChainProxyAddress",
      args: [value, 2n],
    });
    const data = encodeFunctionData({
      abi: valueAbi,
      functionName: "setValue",
      args: [42n],
    });
    const call: CrossChainCall = {
      isStatic: false,
      source: USER,
      sourceRollupId: 0n,
      target: value,
      targetRollupId: 2n,
      value: 0n,
      gas: 0n,
      data,
    };

    // The far call, as the caller's proxy on L2 makes it.
    const farProxy = await l2.client.readContract({
      address: L2,
      abi: eezBaseAbi,
      functionName: "computeCrossChainProxyAddress",
      args: [USER, 0n],
    });
    const returnData = (await rpc(l2, "eth_call", [
      { from: farProxy, to: value, data },
      "latest",
    ])) as Hex;
    const [, root] = await l1.client.readContract({
      address: L1,
      abi: eezL1ComposeAbi,
      functionName: "rollups",
      args: [2n],
    });
    const entry = l1ToL2(call, { success: true, returnData }, root);
    const l1Batch = encodeL1Batch(2n, PROOF_SYSTEM, { entries: [entry.l1] });
    const l2Incoming = encodeL2Incoming(entry.l2);

    const system = await l2.client.readContract({
      address: L2,
      abi: eezL2ComposeAbi,
      functionName: "SYSTEM_ADDRESS",
    });
    await fund(l2, system);
    const incoming = await sendAs(l2, system, { to: L2, data: l2Incoming });
    expect(incoming.status).toBe("success");

    await rpc(l1, "anvil_setCode", [PROOF_SYSTEM, ACCEPT_ANY_PROOF]);
    await rpc(l1, "evm_setAutomine", [false]);
    try {
      await rpc(l1, "anvil_impersonateAccount", [USER]);
      const send = (tx: { to: Address; data: Hex }) =>
        rpc(l1, "eth_sendTransaction", [
          { from: USER, ...tx, gas: toHex(5_000_000n) },
        ]) as Promise<Hex>;
      const batchHash = await send({ to: L1, data: l1Batch });
      const userHash = await send({ to: proxy, data });
      await rpc(l1, "evm_mine", []);
      const batch = await l1.client.getTransactionReceipt({ hash: batchHash });
      const user = await l1.client.getTransactionReceipt({ hash: userHash });
      expect(batch.status).toBe("success");
      expect(user.status).toBe("success");
      expect(user.blockNumber).toBe(batch.blockNumber);
    } finally {
      await rpc(l1, "evm_setAutomine", [true]);
    }

    expect(
      await l2.client.readContract({
        address: value,
        abi: valueAbi,
        functionName: "value",
      }),
    ).toBe(42n);
  }, 180_000);
});

describe("Eez > composing on forks > by hand, the other way and reads", () => {
  it("runs a rollup call to a Chiado contract through its proxy", async () => {
    const { l1, l2 } = await eezForks();
    const value = await deployValue(l1);
    const proxy = await proxyOf(l2, value, 0n);
    const data = encodeFunctionData({
      abi: valueAbi,
      functionName: "setValue",
      args: [7n],
    });
    const call: CrossChainCall = {
      isStatic: false,
      source: USER,
      sourceRollupId: 2n,
      target: value,
      targetRollupId: 0n,
      value: 0n,
      gas: 0n,
      data,
    };
    const farProxy = await l1.client.readContract({
      address: EEZ_CHAINS[L1_ID].registry,
      abi: eezBaseAbi,
      functionName: "computeCrossChainProxyAddress",
      args: [USER, 2n],
    });
    const entry = l2ToL1(
      call,
      await farResult(l1, farProxy, value, data),
      await rootOf(l1),
    );

    await rpc(l1, "anvil_setCode", [PROOF_SYSTEM, ACCEPT_ANY_PROOF]);
    const posted = await sendAs(l1, USER, {
      to: EEZ_CHAINS[L1_ID].registry,
      data: encodeL1Batch(2n, PROOF_SYSTEM, {
        entries: [entry.l1],
        immediate: 1,
      }),
    });
    expect(posted.status).toBe("success");
    expect(
      await l1.client.readContract({
        address: value,
        abi: valueAbi,
        functionName: "value",
      }),
    ).toBe(7n);

    const system = await systemOf(l2);
    await rpc(l2, "anvil_impersonateAccount", [system]);
    await rpc(l2, "evm_setAutomine", [false]);
    try {
      const load = (await rpc(l2, "eth_sendTransaction", [
        {
          from: system,
          to: EEZ_CHAINS[L2_ID].registry,
          data: encodeL2Table([entry.l2], []),
          gas: toHex(5_000_000n),
        },
      ])) as Hex;
      await rpc(l2, "anvil_impersonateAccount", [USER]);
      const user = (await rpc(l2, "eth_sendTransaction", [
        { from: USER, to: proxy, data, gas: toHex(5_000_000n) },
      ])) as Hex;
      await rpc(l2, "evm_mine", []);
      for (const hash of [load, user])
        expect((await l2.client.getTransactionReceipt({ hash })).status).toBe(
          "success",
        );
    } finally {
      await rpc(l2, "evm_setAutomine", [true]);
    }
  }, 180_000);

  it("reads a rollup contract from a Chiado contract through its proxy", async () => {
    const { l1, l2 } = await eezForks();
    const value = await deployValue(l2);
    await sendAs(l2, USER, {
      to: value,
      data: encodeFunctionData({
        abi: valueAbi,
        functionName: "setValue",
        args: [99n],
      }),
    });
    const proxy = await proxyOf(l1, value, 2n);
    const reader = (await sendAs(l1, USER, { data: READER_BYTECODE }))
      .contractAddress!;
    const data = encodeFunctionData({ abi: valueAbi, functionName: "value" });
    const call: CrossChainCall = {
      isStatic: true,
      source: reader,
      sourceRollupId: 0n,
      target: value,
      targetRollupId: 2n,
      value: 0n,
      gas: 0n,
      data,
    };
    const farProxy = await l2.client.readContract({
      address: EEZ_CHAINS[L2_ID].registry,
      abi: eezBaseAbi,
      functionName: "computeCrossChainProxyAddress",
      args: [reader, 0n],
    });
    const result = await farResult(l2, farProxy, value, data);
    await rpc(l1, "anvil_setCode", [PROOF_SYSTEM, ACCEPT_ANY_PROOF]);
    const posted = await sendAs(l1, USER, {
      to: EEZ_CHAINS[L1_ID].registry,
      data: encodeL1Batch(2n, PROOF_SYSTEM, {
        staticEntries: [staticOnL1(call, result, await rootOf(l1))],
      }),
    });
    expect(posted.status).toBe("success");
    const read = (await rpc(l1, "eth_call", [
      { to: reader, data: `${proxy}${data.slice(2)}` },
      "latest",
    ])) as Hex;
    expect(BigInt(read)).toBe(99n);
  }, 180_000);

  it("reverts the Chiado transaction when the rollup call fails", async () => {
    const { l1, l2 } = await eezForks();
    const value = await deployValue(l2);
    const proxy = await proxyOf(l1, value, 2n);
    const data: Hex = "0xdeadbeef";
    const call: CrossChainCall = {
      isStatic: false,
      source: USER,
      sourceRollupId: 0n,
      target: value,
      targetRollupId: 2n,
      value: 0n,
      gas: 0n,
      data,
    };
    const farProxy = await l2.client.readContract({
      address: EEZ_CHAINS[L2_ID].registry,
      abi: eezBaseAbi,
      functionName: "computeCrossChainProxyAddress",
      args: [USER, 0n],
    });
    const result = await farResult(l2, farProxy, value, data);
    expect(result.success).toBe(false);
    const entry = l1ToL2(call, result, await rootOf(l1));
    const system = await systemOf(l2);
    // The rollup leg reverts too: nothing of the call stays on L2.
    const incoming = await sendAs(l2, system, {
      to: EEZ_CHAINS[L2_ID].registry,
      data: encodeL2Incoming(entry.l2),
    });
    expect(incoming.status).toBe("reverted");
    await rpc(l1, "anvil_setCode", [PROOF_SYSTEM, ACCEPT_ANY_PROOF]);
    const [batch, user] = await inOneBlock(l1, [
      {
        to: EEZ_CHAINS[L1_ID].registry,
        data: encodeL1Batch(2n, PROOF_SYSTEM, { entries: [entry.l1] }),
      },
      { to: proxy, data },
    ]);
    expect(batch.status).toBe("success");
    expect(user.status).toBe("reverted");
  }, 180_000);
});
