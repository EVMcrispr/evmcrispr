import { afterAll, beforeAll, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { type LocalNode, startNode } from "@evmcrispr/test-utils";
import {
  type Address,
  createPublicClient,
  createTestClient,
  createWalletClient,
  encodeErrorResult,
  encodeFunctionData,
  http,
  keccak256,
  padHex,
  parseAbi,
  zeroAddress,
} from "viem";
import { deploySafe7579 } from "../../../../packages/test-utils/src/onchain/safe7579";
import { fixtureOwner } from "../../../../packages/test-utils/src/onchain/smart-account";

import { compileTreasuryExecutor } from "../../scripts/compile-treasury";
import {
  checkTreasuryBatch,
  reviewTreasuryBatch,
  treasuryModuleAction,
} from "../../src/treasury";
import fixture from "../fixtures/safe-policies.json";
import { installSafePolicies } from "./safe-policies";
import { context, signers, verify } from "./treasury-fork";

let node: LocalNode;
beforeAll(async () => {
  const source = readFileSync(
    new URL("../fixtures/Safe7579BatchPolicy.sol", import.meta.url),
  );
  expect(createHash("sha256").update(source).digest("hex")).toBe(
    fixture.localBatchSourceHash,
  );
  node = await startNode();
});
afterAll(() => node?.kill());

it("Safe{Policies} enforces the same recipients for native owners and Safe7579 Frames batches", async () => {
  const transport = http(node.url);
  const client = createPublicClient({ transport, pollingInterval: 10 });
  const owner = createWalletClient({ transport, account: fixtureOwner });
  const anvil = createTestClient({ transport, mode: "anvil" });
  const safe = await deploySafe7579(client, owner);
  const allowed = padHex("0x9991", { size: 20 });
  const denied = padHex("0x9992", { size: 20 });
  const compiled = compileTreasuryExecutor();
  const hash = await owner.deployContract({
    ...compiled,
    chain: null,
    args: [safe.address],
  });
  const executor = (await client.waitForTransactionReceipt({ hash }))
    .contractAddress!;
  const maxFee = 10n ** 16n;
  await anvil.setBalance({ address: executor, value: maxFee * 2n });
  const grant = {
    wallet: safe.address,
    executor,
    recipients: [allowed, denied],
    threshold: 2,
    keys: signers.map((s) => s.address),
    maxTotalValue: 20n,
    maxFee,
  };
  await safe.native(
    treasuryModuleAction(safe.address, executor, "safe7579", {
      install: grant,
    }),
  );
  const runtime = keccak256((await client.getCode({ address: executor }))!);
  const readRemaining = async (sim: Awaited<ReturnType<typeof context>>) => {
    const result = await sim.call({
      caller: fixtureOwner.address,
      to: executor,
      data: encodeFunctionData({
        abi: compiled.abi,
        functionName: "remaining",
      }),
      value: 0n,
      isStatic: true,
      gas: 30000n,
    });
    expect(result.success).toBe(true);
    return BigInt(result.returnData);
  };
  const accessDenied = encodeErrorResult({
    abi: parseAbi(["error AccessDenied(address policy)"]),
    errorName: "AccessDenied",
    args: [zeroAddress],
  });
  // Each execution starts from an independent fork of the local Anvil head.
  const run = async (
    payments: { to: Address; value: bigint }[],
    permitted: boolean,
    batchPolicy?: Address,
  ) => {
    const review = reviewTreasuryBatch(grant, {
      nonce: 1n,
      remaining: 20n,
      revision: 1n,
      signers: grant.keys.slice(0, 2),
      fees: { maxFeeWei: maxFee, maxPriorityFeePerGasWei: 1n },
      actions: payments,
    });
    await checkTreasuryBatch(client, runtime, review);
    const sim = await context(executor, node.url);
    const validation = await verify(sim, review.request);
    expect(validation.success).toBe(true);
    const frame = review.request.frames.at(-1)!;
    if (frame.mode !== 2) throw Error();
    const walletBefore = await sim.getBalance(safe.address);
    const body = await sim.call({
      caller: executor,
      to: executor,
      data: frame.data,
      value: 0n,
      gas: frame.limits.execution,
      stateGas: frame.limits.state,
      isStatic: false,
      schedule: "proof",
    });

    expect(body.success).toBe(permitted);
    if (!permitted) {
      expect(body.returnData).toBe(
        batchPolicy
          ? encodeErrorResult({
              abi: parseAbi([
                "error PolicyReverted(address policy, bytes reason)",
              ]),
              errorName: "PolicyReverted",
              args: [batchPolicy, accessDenied],
            })
          : accessDenied,
      );
      expect(body.logs).toEqual([]);
    }
    expect(walletBefore - (await sim.getBalance(safe.address))).toBe(
      permitted ? review.total : 0n,
    );
    expect(await readRemaining(sim)).toBe(permitted ? 20n - review.total : 20n);
    for (const { to, value } of payments)
      expect(await sim.getBalance(to)).toBe(permitted ? value : 0n);
  };
  const first = { to: allowed, value: 7n };
  const second = { to: denied, value: 12n };
  await run([first, second], true);
  const beforeGuards = await anvil.snapshot();
  await safe.native(second);
  expect(await client.getBalance({ address: denied })).toBe(second.value);
  await anvil.revert({ id: beforeGuards });
  const id = await anvil.snapshot();
  // NativeTransferPolicy alone cannot authorize Safe7579's outer delegatecall.
  await installSafePolicies(client, owner, safe, allowed);
  await run([first], false);
  await anvil.revert({ id });
  const { batchPolicy } = await installSafePolicies(
    client,
    owner,
    safe,
    allowed,
    true,
  );
  expect(batchPolicy).toBeDefined();
  await run([first], true);
  await run([second], false, batchPolicy);
  await run([first, second], false, batchPolicy);

  // Exercise the same pair on the owner's path through the other guard slot.
  await safe.native(first);
  expect(await client.getBalance({ address: allowed })).toBe(first.value);
  await expect(safe.native(second)).rejects.toThrow(
    "Fixture transaction reverted",
  );
  expect(await client.getBalance({ address: denied })).toBe(0n);
  const [failed] = (await client.getBlock({ blockTag: "latest" })).transactions;
  const trace = await client.transport.request({
    method: "debug_traceTransaction",
    params: [failed, { tracer: "callTracer" }],
  });
  expect(trace).toMatchObject({ output: accessDenied });
}, 60000);
