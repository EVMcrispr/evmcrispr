import "../../setup";
import { afterAll, beforeAll, describe, it } from "bun:test";
import { Interpreter } from "@evmcrispr/core";
import {
  CORE_ADDRESS,
  encodeResolve,
  FETCHER_TYPE,
} from "@evmcrispr/sdk/onchain";
import { expect, getTransports } from "@evmcrispr/test-utils";
import { createInterpreter, evml } from "@evmcrispr/test-utils/evml";
import { compileExpression } from "@evmcrispr/test-utils/onchain";
import { decodeAbiParameters, encodeFunctionData, isAddressEqual } from "viem";
import { eezBaseAbi } from "../../../src/abis";
import { EEZ_CHAINS } from "../../../src/constants";
import {
  eezForks,
  L1_ID,
  L2_ID,
  L2_ROLLUP_ID,
  readTestnets,
  sendAs,
  USER,
} from "../../forks";

// Compiled here, never sent (sim.test.ts runs an assertion end to end); the
// proxies it reads are created when missing, so all of it runs on the
// local forks.
const forks = await eezForks();
beforeAll(() => {
  for (const fork of [forks.l1, forks.l2])
    process.env[`EVMCRISPR_RPC_URL_${fork.chainId}`] = fork.url;
});
afterAll(() => readTestnets());

/**
 * `@eez:on!`: a synchronous cross-rollup read inside an assertion. The
 * inner expression compiles against the other chain and is evaluated
 * there through the proxy, on the sending chain, of the Assertions core
 * deployed over there — a static call that the EEZ composer resolves
 * inline. That only happens inside a transaction, so an assert carrying
 * one is emitted as a transaction rather than an `eth_call`.
 */

/** Anvil #1: funded on both chains. */
const FUNDED = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const env = () => ({
  module: "eez",
  chainId: L1_ID,
  transports: getTransports(),
});

const param = (operand: unknown) => {
  expect((operand as { kind: string }).kind).to.equal("call");
  return (
    operand as { param: { fetcherType: number; paramData: `0x${string}` } }
  ).param;
};

describe("@eez:on! (on-chain face)", () => {
  /** The L1 proxy of the Assertions core deployed on L2. */
  let coreProxy: `0x${string}`;

  /** Create the proxy of `target` (an address on rollup `rollupId`) on
   *  `chainId`, unless it exists. Returns the proxy address. */
  const ensureProxy = async (
    chainId: number,
    target: `0x${string}`,
    rollupId: bigint,
  ) => {
    const { registry } = EEZ_CHAINS[chainId];
    const fork = chainId === L1_ID ? forks.l1 : forks.l2;
    const client = fork.client;
    const proxy = await client.readContract({
      address: registry,
      abi: eezBaseAbi,
      functionName: "computeCrossChainProxyAddress",
      args: [target, rollupId],
    });
    const code = await client.getCode({ address: proxy });
    if (code && code !== "0x") return proxy;
    await sendAs(fork, USER, {
      to: registry,
      data: encodeFunctionData({
        abi: eezBaseAbi,
        functionName: "createCrossChainProxy",
        args: [target, rollupId],
      }),
    });
    return proxy;
  };

  beforeAll(async () => {
    // The read goes out through the L2 core's proxy on L1, and is resolved
    // on L2 as a static call from the L1 core's proxy there. Static
    // resolution cannot deploy a proxy, so both must exist up front.
    coreProxy = await ensureProxy(L1_ID, CORE_ADDRESS, L2_ROLLUP_ID);
    await ensureProxy(L2_ID, CORE_ADDRESS, 0n);
  }, 180_000);

  it("reads the other chain through the proxy of the Assertions core there", async () => {
    const { operand, ctx } = await compileExpression(
      `@eez:on!(chiadoX @balance!(ETH ${FUNDED}))`,
      env(),
    );
    const inner = await compileExpression(`@balance!(ETH ${FUNDED})`, {
      ...env(),
      chainId: L2_ID,
    });

    const p = param(operand);
    expect((operand as { cat: string }).cat).to.equal("Uint");
    expect(p.fetcherType).to.equal(FETCHER_TYPE.StaticCall);
    const [target, data] = decodeAbiParameters(
      [{ type: "address" }, { type: "bytes" }],
      p.paramData,
    );
    expect(isAddressEqual(target, coreProxy)).to.be.true;
    expect(data).to.equal(encodeResolve(param(inner.operand) as never));
    // Only a transaction reaches the composer, and it crosses chains.
    expect(ctx.hints?.transact).to.be.true;
    expect(ctx.hints?.crossChain).to.be.true;
  });

  it("passes a constant through untouched", async () => {
    const { operand, ctx } = await compileExpression(
      "@eez:on!(chiadoX 7)",
      env(),
    );
    expect(operand.kind).to.equal("const");
    expect(String((operand as { value: unknown }).value)).to.equal("7");
    expect(ctx.hints?.transact).to.not.be.true;
  });

  it("is the plain face on the current chain", async () => {
    const wrapped = await compileExpression(
      `@eez:on!(gnosisChiado @balance!(XDAI ${FUNDED}))`,
      env(),
    );
    const plain = await compileExpression(`@balance!(XDAI ${FUNDED})`, env());
    expect(wrapped.operand).to.eql(plain.operand);
    expect(wrapped.ctx.hints?.transact).to.not.be.true;
  });

  it("turns a standalone assert into a cross-chain transaction", async () => {
    const [crossChain] = await createInterpreter(
      `load eez\nassert @eez:on!(chiadoX @balance!(ETH ${FUNDED})) > 0`,
      undefined as never,
      { chainId: L1_ID },
    ).interpret();
    expect((crossChain as { readOnly?: boolean }).readOnly).to.be.false;
    // So the chain's gateway prices it: nothing in its revert or its
    // target (the Assertions core) would show that.
    expect((crossChain as { crossChain?: boolean }).crossChain).to.be.true;

    const [local] = await createInterpreter(
      `load eez\nassert @balance!(XDAI ${FUNDED}) > 0`,
      undefined as never,
      { chainId: L1_ID },
    ).interpret();
    expect((local as { readOnly?: boolean }).readOnly).to.be.true;
    expect((local as { crossChain?: boolean }).crossChain).to.be.undefined;
  });

  it("marks a smart batch that reads another chain", async () => {
    // The batch's one transaction crosses chains: its gateway must price
    // it, and an `eth_call` of it can only fail.
    const compile = async (body: string) =>
      (
        await new Interpreter(evml.registry, {
          account: USER,
          chainId: L1_ID,
          transports: getTransports(),
        }).interpret(`load eez\nbatch !(\n${body}\n)`)
      )[0] as { type: string; plan: { crossChain?: boolean } };
    const crossing = await compile(
      `assert @eez:on!(chiadoX @balance!(ETH ${FUNDED})) > 0`,
    );
    expect(crossing.type).to.equal("smartBatch");
    expect(crossing.plan.crossChain).to.be.true;
    const local = await compile(`assert @balance!(XDAI ${FUNDED}) > 0`);
    expect(local.type).to.equal("smartBatch");
    expect(local.plan.crossChain).to.be.undefined;
  });
});
