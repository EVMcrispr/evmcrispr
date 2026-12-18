import "../../setup";
import { afterAll, beforeAll } from "bun:test";
import { expect, TEST_ACCOUNT_ADDRESS } from "@evmcrispr/test-utils";
import { describeCommand } from "@evmcrispr/test-utils/evml";
import {
  decodeFunctionData,
  encodeFunctionData,
  getAddress,
  isAddressEqual,
  parseAbi,
  toHex,
} from "viem";
import { eezBaseAbi } from "../../../src/abis";
import { EEZ_CHAINS, EEZ_L2_MANAGER } from "../../../src/constants";
import {
  eezForks,
  L1_ID,
  L2_ID,
  L2_ROLLUP_ID,
  readTestnets,
  sendAs,
  USER,
  VALUE_BYTECODE,
} from "../../forks";

// The blocks are only built here, never sent, but they read proxies that
// the setup creates when missing: both run on the local forks.
const forks = await eezForks();
const l1 = forks.l1.client;
const l2 = forks.l2.client;
beforeAll(() => {
  for (const fork of [forks.l1, forks.l2])
    process.env[`EVMCRISPR_RPC_URL_${fork.chainId}`] = fork.url;
});
afterAll(() => readTestnets());

const createProxy = (
  side: "l1" | "l2",
  original: `0x${string}`,
  rollupId: bigint,
) =>
  sendAs(forks[side], USER, {
    to: EEZ_CHAINS[forks[side].chainId].registry,
    data: encodeFunctionData({
      abi: eezBaseAbi,
      functionName: "createCrossChainProxy",
      args: [original, rollupId],
    }),
  });

const valueAbi = parseAbi(["function setValue(uint256 v)"]);
const ownerAbi = parseAbi(["function setOwner(address a)"]);
const { registry } = EEZ_CHAINS[L1_ID];
const freshAddress = (offset: bigint): `0x${string}` =>
  `0x${toHex(BigInt(Date.now()) + offset, { size: 20 }).slice(2)}`;
/** Targets nobody has proxied: fresh per run, so the create action is emitted. */
const fresh = freshAddress(1n);
const fresh2 = freshAddress(2n);
const fresh4 = freshAddress(4n);
/** Stable target whose proxy the setup below makes sure exists. */
const KNOWN = "0x000000000000000000000000000000000000bEEF";

const proxyOf = (target: `0x${string}`) =>
  l1.readContract({
    address: registry,
    abi: eezBaseAbi,
    functionName: "computeCrossChainProxyAddress",
    args: [target, L2_ROLLUP_ID],
  });

const ensureKnownProxy = async () => {
  const proxy = await proxyOf(KNOWN);
  const code = await l1.getCode({ address: proxy });
  if (code && code !== "0x") return;
  await createProxy("l1", KNOWN, L2_ROLLUP_ID);
};

/** Make sure `original` (an address on the other side) has its proxy on
 *  `side`, and return that proxy: the building block of nested hops. */
const ensureProxyOn = async (
  side: "l1" | "l2",
  original: `0x${string}`,
): Promise<`0x${string}`> => {
  const [client, chainId, originalRollup] =
    side === "l1"
      ? ([l1, L1_ID, L2_ROLLUP_ID] as const)
      : ([l2, L2_ID, 0n] as const);
  const proxy = await client.readContract({
    address: EEZ_CHAINS[chainId].registry,
    abi: eezBaseAbi,
    functionName: "computeCrossChainProxyAddress",
    args: [original, originalRollup],
  });
  const code = await client.getCode({ address: proxy });
  if (code && code !== "0x") return proxy;
  await createProxy(side, original, originalRollup);
  return proxy;
};

const createProxyArgs = (data: `0x${string}`) => {
  const [original, rollupId] = decodeFunctionData({ abi: eezBaseAbi, data })
    .args as readonly [`0x${string}`, bigint];
  return [getAddress(original), rollupId];
};

const setValueArg = (data: `0x${string}`) =>
  decodeFunctionData({ abi: valueAbi, data }).args[0];

describeCommand("on", {
  module: "eez",
  preamble: "load eez",
  chainId: L1_ID,
  cases: [
    {
      name: "creates a missing proxy, then calls through it via the ingress",
      script: `eez:on chiadoX (\n  exec ${fresh} setValue(uint256) 42\n)`,
      validate: async (actions) => {
        expect(actions).to.have.lengthOf(2);
        const [create, call] = actions as any[];
        expect(isAddressEqual(create.to, registry)).to.be.true;
        expect(create.rpcUrl).to.be.undefined;
        expect(isAddressEqual(call.to, await proxyOf(fresh))).to.be.true;
        expect(call.rpcUrl).to.be.undefined;
        expect(call.chainId).to.be.undefined;
        // The gateway's quote sizes it when it is sent; the estimate for
        // the caller is the fallback: nothing at `fresh` on the rollup, so
        // the remote simulation is a plain call and the floor applies.
        expect(call.gas).to.be.undefined;
        expect(call.fallbackGas).to.be.a("bigint");
        expect(call.fallbackGas >= 300_000n).to.be.true;
        expect(setValueArg(call.data)).to.equal(42n);
      },
    },
    {
      name: "skips creation when the proxy already exists and honours the inner value and gas",
      script: `eez:on chiadoX (\n  exec ${KNOWN} setValue(uint256) 7 --value 1 --gas 700000\n)`,
      timeout: 120_000,
      setup: ensureKnownProxy,
      validate: async (actions) => {
        expect(actions).to.have.lengthOf(1);
        const [call] = actions as any[];
        expect(isAddressEqual(call.to, await proxyOf(KNOWN))).to.be.true;
        expect(call.value).to.equal(1n);
        expect(call.gas).to.equal(700000n);
        expect(call.fallbackGas).to.be.undefined;
        expect(call.rpcUrl).to.be.undefined;
      },
    },
    {
      name: "rewrites every call a loop produces",
      script: `eez:on chiadoX (\n  loop $i of [1 2] (\n    exec ${KNOWN} setValue(uint256) $i\n  )\n)`,
      timeout: 120_000,
      setup: ensureKnownProxy,
      validate: async (actions) => {
        expect(actions).to.have.lengthOf(2);
        const proxy = await proxyOf(KNOWN);
        for (const call of actions as any[]) {
          expect(isAddressEqual(call.to, proxy)).to.be.true;
        }
        expect((actions as any[]).map((a) => setValueArg(a.data))).to.eql([
          1n,
          2n,
        ]);
      },
    },
    {
      name: "creates each missing proxy once, however many calls target it",
      timeout: 120_000,
      script: [
        "eez:on chiadoX (",
        "  if true (",
        `    exec ${fresh2} setValue(uint256) 1`,
        "  )",
        `  exec ${fresh2} setValue(uint256) 2`,
        ")",
      ].join("\n"),
      validate: async (actions) => {
        expect(actions).to.have.lengthOf(3);
        const [create, first, second] = actions as any[];
        expect(isAddressEqual(create.to, registry)).to.be.true;
        const proxy = await proxyOf(fresh2);
        expect(isAddressEqual(first.to, proxy)).to.be.true;
        expect(isAddressEqual(second.to, proxy)).to.be.true;
        expect(setValueArg(first.data)).to.equal(1n);
        expect(setValueArg(second.data)).to.equal(2n);
      },
    },
    {
      name: "resolves helpers inside the block against the designated chain",
      // No `switch` inside: the block itself puts the script on the target
      // chain, so @eez:proxy computes with that chain's registry.
      script: `eez:on chiadoX (\n  exec ${KNOWN} setOwner(address) @eez:proxy(gnosisChiado ${KNOWN})\n)`,
      timeout: 120_000,
      setup: ensureKnownProxy,
      validate: async (actions) => {
        const [call] = actions as any[];
        const onL2 = await l2.readContract({
          address: EEZ_CHAINS[L2_ID].registry,
          abi: eezBaseAbi,
          functionName: "computeCrossChainProxyAddress",
          args: [KNOWN, 0n],
        });
        const [arg] = decodeFunctionData({
          abi: ownerAbi,
          data: call.data,
        }).args;
        expect(isAddressEqual(arg, onL2)).to.be.true;
      },
    },
    {
      name: "runs the block as the caller's proxy on the other chain",
      script: `eez:on chiadoX (\n  exec ${KNOWN} setOwner(address) @sender\n)`,
      timeout: 120_000,
      setup: ensureKnownProxy,
      validate: async (actions) => {
        const [call] = actions as any[];
        // The rollup sees L1 accounts through their proxy on the rollup's
        // own registry: proxy(me, rollup 0) computed on L2.
        const remoteProxy = await l2.readContract({
          address: EEZ_CHAINS[L2_ID].registry,
          abi: eezBaseAbi,
          functionName: "computeCrossChainProxyAddress",
          args: [TEST_ACCOUNT_ADDRESS, 0n],
        });
        const [owner] = decodeFunctionData({
          abi: ownerAbi,
          data: call.data,
        }).args;
        expect(isAddressEqual(owner, remoteProxy)).to.be.true;
      },
    },
    {
      name: "routes a nested block back home through a proxy of a proxy",
      // L1 → L2 → L1: the inner block's call to KNOWN goes through KNOWN's
      // proxy on L2, and that proxy's own proxy on L1 is what we send to.
      script: `eez:on chiadoX (\n  eez:on gnosisChiado (\n    exec ${KNOWN} setValue(uint256) 1\n  )\n)`,
      timeout: 120_000,
      setup: async () => {
        await ensureProxyOn("l1", await ensureProxyOn("l2", KNOWN));
      },
      validate: async (actions) => {
        expect(actions).to.have.lengthOf(1);
        const [call] = actions as any[];
        const hop = await ensureProxyOn("l2", KNOWN);
        expect(isAddressEqual(call.to, await proxyOf(hop))).to.be.true;
        expect(setValueArg(call.data)).to.equal(1n);
        // The inner leg's estimate (floored: nothing lives at KNOWN) plus
        // the sending chain's own overhead for the extra hop; the outer
        // block cannot simulate a leg that is itself a proxy call.
        expect(call.fallbackGas).to.equal(300_000n + 250_000n);
      },
    },
    {
      name: "creates the missing proxies of a nested block on both chains",
      script: `eez:on chiadoX (\n  eez:on gnosisChiado (\n    exec ${fresh4} setValue(uint256) 2\n  )\n)`,
      timeout: 120_000,
      validate: async (actions) => {
        expect(actions).to.have.lengthOf(5);
        const [toL2, createRemote, back, createHome, call] = actions as any[];
        const hop = await l2.readContract({
          address: EEZ_CHAINS[L2_ID].registry,
          abi: eezBaseAbi,
          functionName: "computeCrossChainProxyAddress",
          args: [fresh4, 0n],
        });
        // The L2 proxy of the target: a cross-chain call may not target the
        // manager (EEZDestinationForbidden), so a plain transaction on L2
        // creates it first, with the wallet switched there and back.
        expect(toL2.method).to.equal("wallet_switchEthereumChain");
        expect(toL2.params[0].chainId).to.equal(toHex(L2_ID));
        expect(createRemote.chainId).to.equal(L2_ID);
        expect(isAddressEqual(createRemote.to, EEZ_L2_MANAGER)).to.be.true;
        expect(createProxyArgs(createRemote.data)).to.eql([
          getAddress(fresh4),
          0n,
        ]);
        expect(back.params[0].chainId).to.equal(toHex(L1_ID));
        // The L1 proxy of the L2 hop: a plain transaction on L1.
        expect(isAddressEqual(createHome.to, registry)).to.be.true;
        expect(createProxyArgs(createHome.data)).to.eql([
          getAddress(hop),
          L2_ROLLUP_ID,
        ]);
        expect(isAddressEqual(call.to, await proxyOf(hop))).to.be.true;
        expect(setValueArg(call.data)).to.equal(2n);
        // Only the crossing is shown to Chiado's gateway for a price.
        expect(call.crossChain).to.equal(true);
        expect(createRemote.crossChain).to.equal(undefined);
        expect(createHome.crossChain).to.equal(undefined);
      },
    },
    {
      name: "nests three hops deep",
      // L1 → L2 → L1 → L2: the devnet composes it (probed 2026-09-03 to
      // four hops); each hop adds the sending chain's overhead.
      script: [
        "eez:on chiadoX (",
        "  eez:on gnosisChiado (",
        "    eez:on chiadoX (",
        `      exec ${KNOWN} setValue(uint256) 3`,
        "    )",
        "  )",
        ")",
      ].join("\n"),
      timeout: 120_000,
      setup: async () => {
        const first = await ensureProxyOn("l1", KNOWN);
        await ensureProxyOn("l1", await ensureProxyOn("l2", first));
      },
      validate: async (actions) => {
        expect(actions).to.have.lengthOf(1);
        const [call] = actions as any[];
        const first = await proxyOf(KNOWN);
        const second = await ensureProxyOn("l2", first);
        expect(isAddressEqual(call.to, await proxyOf(second))).to.be.true;
        expect(setValueArg(call.data)).to.equal(3n);
        expect(call.fallbackGas).to.equal(300_000n + 2n * 250_000n);
      },
    },
  ],
  errorCases: [
    {
      name: "refuses to run the block on the current chain",
      script: `eez:on gnosisChiado (\n  exec ${KNOWN} setValue(uint256) 1\n)`,
      error: "itself",
    },
    {
      name: "refuses a bare 1, which could mean mainnet or the rollup on it",
      script: `eez:on 1 (\n  exec ${KNOWN} setValue(uint256) 1\n)`,
      error: "a bare 1 is ambiguous here",
    },
    {
      name: "refuses a chain that is not an EEZ chain",
      script: `eez:on gnosis (\n  exec ${KNOWN} setValue(uint256) 1\n)`,
      error: "not a known EEZ chain",
    },
    {
      name: "refuses a switch inside the block",
      script: `eez:on chiadoX (\n  switch gnosisChiado\n  exec ${KNOWN} setValue(uint256) 1\n)`,
      error: "switch cannot be used inside eez:on",
    },
    {
      name: "refuses a deployment inside the block",
      script: `load contracts\neez:on chiadoX (\n  contracts:deploy $value ${VALUE_BYTECODE}\n)`,
      error: "cannot deploy a contract inside eez:on",
    },
    {
      name: "refuses a batch inside the block: the wallet batch goes outside",
      script: [
        "eez:on chiadoX (",
        "  batch (",
        `    exec ${KNOWN} setValue(uint256) 2`,
        `    exec ${KNOWN} setValue(uint256) 3`,
        "  )",
        ")",
      ].join("\n"),
      error: "batch cannot be used inside eez:on",
    },
  ],
  docCases: [
    {
      description:
        "From L1, set a value on a rollup contract in one atomic transaction",
      code: "switch gnosisChiado\neez:on chiadoX (\n  exec 0x000000000000000000000000000000000000bEEF setValue(uint256) 42\n)",
    },
  ],
});
