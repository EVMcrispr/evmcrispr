import "../setup";
import { beforeEach, describe, expect, it } from "bun:test";
import {
  getPublicClient,
  getTransports,
  TEST_ACCOUNT_ADDRESS,
} from "@evmcrispr/test-utils";
import { evml } from "@evmcrispr/test-utils/evml";
import { encodeFunctionData, getAddress, hashMessage, parseAbi } from "viem";
import { gnosis } from "viem/chains";
import { CANONICAL_DEPLOYMENT } from "../../src/addresses";
import {
  multichainSafe,
  predictSafeAddress,
  SAFE_PROXY_CREATION_CODE,
} from "../../src/utils/deployment";
import { contentMessageSignable } from "../../src/utils/signables";
import { serviceState } from "../fixtures/msw-handlers";

/**
 * safe:propose, safe:confirm and safe:execute <hash> inside a simulation.
 * Nothing reaches the Safe Transaction Service and no wallet signs: the
 * queue is the simulation's, and each owner's confirmation is an approval
 * written into the Safe on the fork, which execTransaction really checks.
 */
const [A, B, C] = [
  "0x00000000000000000000000000000000005afea1",
  "0x00000000000000000000000000000000005afeb2",
  "0x00000000000000000000000000000000005afec3",
].map((a) => getAddress(a));
const tag = evml.with({
  account: TEST_ACCOUNT_ADDRESS,
  chainId: gnosis.id,
  transports: getTransports(),
});

/** Queue a threshold change, read its hash back from the queue, and let
 *  the lines given act on it. */
const flow = (safe: string, lines: string[]) =>
  [
    "load safe",
    "load sim",
    "load lang",
    `safe:propose ${safe} (\n  safe:change-threshold 1\n) --allow-change-threshold-to 1`,
    `set $hash @lang:at(@safe:queue(${safe}) 0)`,
    ...lines,
  ].join("\n");

// The in-browser engine, and the chain's own node (eth_simulateV1).
for (const using of ["ethereumjs", "rpc"] as const)
  describe(`Safe > propose, confirm and execute inside a simulation – ${using}`, () => {
    const simulate = async (script: string) =>
      tag.script(script).simulate({
        using,
        from: A,
        blockNumber: Number(await getPublicClient().getBlockNumber()),
      });
    beforeEach(() => serviceState.reset());

    it("proposing an execution on another Safe keeps the inner transaction queued until it runs", async () => {
      const inner = await deploySafe([A, B], 2n, 9001n);
      const outer = await deploySafe([B], 1n, 9020n);
      const result = await simulate(
        flow(inner, [
          `switch --as ${B}`,
          `safe:confirm ${inner} $hash --allow-change-threshold-to 1`,
          `safe:propose ${outer} (`,
          `  safe:execute ${inner} $hash --allow-change-threshold-to 1`,
          ")",
          `sim:expect @bool(@safe:nonce(${inner}) == 0)`,
          `sim:expect @bool(@lang:len(@safe:queue(${inner})) == 1)`,
          `set $outerHash @lang:at(@safe:queue(${outer}) 0)`,
          `safe:execute ${outer} $outerHash`,
          `sim:expect @bool(@safe:nonce(${inner}) == 1)`,
          `sim:expect @bool(@lang:len(@safe:queue(${inner})) == 0)`,
        ]),
      );
      expect(result.error).toBeUndefined();
    }, 240000);

    it("runs the whole flow, each owner confirming in turn", async () => {
      const safe = await deploySafe([A, B], 2n, 9001n);
      const result = await simulate(
        flow(safe, [
          `sim:expect @bool(@safe:threshold(${safe}) == 2)`,
          `switch --as ${B}`,
          `safe:confirm ${safe} $hash --allow-change-threshold-to 1`,
          `safe:execute ${safe} $hash --allow-change-threshold-to 1`,
          `sim:expect @bool(@safe:threshold(${safe}) == 1)`,
          `sim:expect @bool(@safe:nonce(${safe}) == 1)`,
        ]),
      );
      expect(result.error).toBeUndefined();
      const logs = result.logs.join("\n");
      expect(logs).toContain(`Proposed and confirmed by ${A} on the fork`);
      expect(logs).toContain(`${B} confirms it on the fork`);
      // Nothing left the run.
      expect(serviceState.proposals).toHaveLength(0);
      expect(serviceState.confirmations).toHaveLength(0);
    }, 240000);

    it("does not execute below the threshold, nor for an account that is no owner", async () => {
      const safe = await deploySafe([A, B], 2n, 9001n);
      const alone = await simulate(
        flow(safe, [
          `switch --as ${C}`,
          `safe:execute ${safe} $hash --allow-change-threshold-to 1`,
        ]),
      );
      expect(alone.error).toContain("1 of 2");
      const stranger = await simulate(
        flow(safe, [
          `switch --as ${C}`,
          `safe:confirm ${safe} $hash --allow-change-threshold-to 1`,
        ]),
      );
      expect(stranger.error).toContain("not an owner");
    }, 240000);

    it("an owner Safe confirms through its own queue", async () => {
      // `parent` is owned by A and by `owner`, a 2-of-2 Safe of B and C.
      const owner = await deploySafe([B, C], 2n, 9002n);
      const parent = await deploySafe([A, owner], 2n, 9003n);
      const result = await simulate(
        flow(parent, [
          // B cannot complete `owner` alone: its approval is queued there.
          `switch --as ${B}`,
          `safe:confirm ${parent} $hash --allow-change-threshold-to 1`,
          `set $approval @lang:at(@safe:queue(${owner}) 0)`,
          `switch --as ${C}`,
          `safe:confirm ${owner} $approval --allow-change-threshold-to 1`,
          `safe:execute ${owner} $approval --allow-change-threshold-to 1`,
          `safe:execute ${parent} $hash --allow-change-threshold-to 1`,
          `sim:expect @bool(@safe:threshold(${parent}) == 1)`,
        ]),
      );
      expect(result.error).toBeUndefined();
      expect(serviceState.proposals).toHaveLength(0);
    }, 240000);

    it("owners confirm a message, and the Safe answers for it", async () => {
      const safe = await deploySafe([A, B], 2n, 9001n);
      const message = contentMessageSignable(gnosis.id, safe, "hello");
      if (message.kind !== "message") throw new Error("expected a message");
      const hash = message.safeMessageHash;
      const result = await simulate(
        [
          "load safe",
          "load sim",
          `safe:propose ${safe} "hello"`,
          `switch --as ${B}`,
          `safe:confirm ${safe} ${hash} --message true`,
          // The dapp signature, checked by the Safe itself (EIP-1271).
          `set $signature @safe:signature(${safe} ${hash} message:true)`,
          `sim:expect @bool(@get(${safe} "isValidSignature(bytes32,bytes)(bytes4)" ${hashMessage("hello")} $signature) == 0x1626ba7e)`,
        ].join("\n"),
      );
      expect(result.error).toBeUndefined();
      expect(serviceState.messageProposals).toHaveLength(0);
      expect(serviceState.messageSignatures).toHaveLength(0);

      // One confirmation is not a signature of a 2-of-2 Safe.
      const early = await simulate(
        [
          "load safe",
          "load sim",
          `safe:propose ${safe} "hello"`,
          `set $signature @safe:signature(${safe} ${hash} message:true)`,
        ].join("\n"),
      );
      expect(early.error).toContain("is not ready");
    }, 240000);

    it("a delegate proposes without confirming, until it is removed", async () => {
      const safe = await deploySafe([A, B], 2n, 9001n);
      const propose = `safe:propose ${safe} (\n  safe:change-threshold 1\n) --allow-change-threshold-to 1`;
      const result = await simulate(
        [
          "load safe",
          "load sim",
          "load lang",
          `safe:delegate add ${safe} ${C}`,
          `sim:expect @bool(@lang:len(@safe:delegates(${safe})) == 1)`,
          `switch --as ${C}`,
          propose,
          `set $hash @lang:at(@safe:queue(${safe}) 0)`,
          // The delegate's proposal carries no confirmation: both owners
          // still have to give theirs.
          `switch --as ${A}`,
          `safe:confirm ${safe} $hash --allow-change-threshold-to 1`,
          `switch --as ${B}`,
          `safe:confirm ${safe} $hash --allow-change-threshold-to 1`,
          `safe:execute ${safe} $hash --allow-change-threshold-to 1`,
          `sim:expect @bool(@safe:threshold(${safe}) == 1)`,
        ].join("\n"),
      );
      expect(result.error).toBeUndefined();
      expect(result.logs.join("\n")).toContain(`as a delegate of ${A}`);
      expect(serviceState.delegates).toHaveLength(0);

      const removed = await simulate(
        [
          "load safe",
          "load sim",
          `safe:delegate add ${safe} ${C}`,
          `safe:delegate remove ${safe} ${C}`,
          `switch --as ${C}`,
          propose,
        ].join("\n"),
      );
      expect(removed.error).toContain("nor a delegate of one of its owners");
      // Outside a simulation it was never a delegate.
      expect(serviceState.delegateRemovals).toHaveLength(0);
    }, 240000);

    it("owners confirm offline in turn, and the JSON executes", async () => {
      const safe = await deploySafe([A, B], 2n, 9001n);
      const result = await simulate(
        [
          "load safe",
          "load sim",
          `safe:propose-offline ${safe} (\n  safe:change-threshold 1\n) => [$tx]`,
          `safe:confirm-offline ${safe} $tx --allow-change-threshold-to 1 => [$first]`,
          `switch --as ${B}`,
          `safe:confirm-offline ${safe} $first --allow-change-threshold-to 1 => [$second]`,
          `switch --as ${C}`,
          `safe:execute ${safe} $second --allow-change-threshold-to 1`,
          `sim:expect @bool(@safe:threshold(${safe}) == 1)`,
        ].join("\n"),
      );
      expect(result.error).toBeUndefined();

      const short = await simulate(
        [
          "load safe",
          "load sim",
          `safe:propose-offline ${safe} (\n  safe:change-threshold 1\n) => [$tx]`,
          `safe:confirm-offline ${safe} $tx --allow-change-threshold-to 1 => [$first]`,
          `switch --as ${C}`,
          `safe:execute ${safe} $first --allow-change-threshold-to 1`,
        ].join("\n"),
      );
      expect(short.error).toContain("1 of 2");
    }, 240000);
  });

/** A v1.5.0 Safe on the test node, deployed before the run. */
async function deploySafe(
  owners: `0x${string}`[],
  threshold: bigint,
  salt: bigint,
) {
  const client = getPublicClient();
  const deployment = CANONICAL_DEPLOYMENT;
  const { singleton, initializer } = multichainSafe(
    deployment,
    owners,
    threshold,
  );
  const address = predictSafeAddress(
    deployment,
    SAFE_PROXY_CREATION_CODE,
    initializer,
    salt,
    singleton,
  );
  if ((await client.getCode({ address }))?.length) return address;
  await client.request({
    method: "anvil_impersonateAccount" as never,
    params: [TEST_ACCOUNT_ADDRESS] as never,
  });
  await client.request({
    method: "anvil_setBalance" as never,
    params: [TEST_ACCOUNT_ADDRESS, "0xde0b6b3a7640000"] as never,
  });
  const hash = (await client.request({
    method: "eth_sendTransaction" as never,
    params: [
      {
        from: TEST_ACCOUNT_ADDRESS,
        to: deployment.proxyFactory,
        data: encodeFunctionData({
          abi: parseAbi([
            "function createProxyWithNonce(address,bytes,uint256) returns (address)",
          ]),
          functionName: "createProxyWithNonce",
          args: [singleton, initializer, salt],
        }),
      },
    ] as never,
  })) as `0x${string}`;
  const receipt = await client.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error("the Safe was not created");
  return address;
}
