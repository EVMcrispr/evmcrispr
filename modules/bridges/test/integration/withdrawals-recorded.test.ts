import "../setup";
import { afterAll, beforeAll, describe, it, spyOn } from "bun:test";
import { join } from "node:path";
import { expect } from "@evmcrispr/test-utils";
import {
  createPublicClient,
  decodeFunctionData,
  encodeFunctionData,
  http,
  parseAbi,
} from "viem";
import { arbitrum, base, mainnet } from "viem/chains";
import { getEndpoint } from "../../../../scripts/anvil-config";
import {
  type RecordedRpc,
  serveRecordedRpc,
} from "../../../../scripts/rpc-recording";
import {
  buildArbWithdrawalClaim,
  getArbWithdrawalStatus,
} from "../../src/adapters/lib/arbWithdrawal";
import {
  buildOpWithdrawalClaim,
  getOpWithdrawalStatus,
} from "../../src/adapters/lib/opWithdrawal";
import { ARB_OUTBOX, OP_ROUTES } from "../../src/addresses";

/**
 * Two real withdrawals, read from the chains as they were on 19 December
 * 2026 (recorded: no RPC is called). Each claim is then put to the real
 * contract, which checks its proof: a wrong one reverts.
 *
 * To record them again, put here a withdrawal that can be proven now and one
 * that can be claimed now, and run this file with EVMCRISPR_RPC_RECORD=1.
 */
/** Base to Ethereum, sent 9 hours before and not proven yet. */
const BASE_TX =
  "0x3ceebf5d3c25f66456877a55e5de79df8385ed95d43a67fd20cbbacd30fceb03";
/** Arbitrum to Ethereum, sent 10 days before and not executed yet. */
const ARBITRUM_TX =
  "0xa43f5ea915d429a9ca690f44b849916883d4157010333124ea16bbf6c4d7a75a";

// viem proves against a game it picks at random among those that can be:
// always the same one here, the one the recording holds.
const random = spyOn(Math, "random");
beforeAll(() => {
  random.mockReturnValue(0);
});

const rpcs: RecordedRpc[] = [];
const recorded = (name: string, chainId: number) => {
  const rpc = serveRecordedRpc({
    upstream: getEndpoint(chainId) ?? "",
    file: join(import.meta.dir, "../fixtures", `${name}.json.gz`),
  });
  rpcs.push(rpc);
  return http(rpc.url, { retryCount: 0, timeout: 60_000 });
};
afterAll(() => {
  random.mockRestore();
  for (const rpc of rpcs) {
    rpc.save();
    rpc.stop();
  }
  // Nothing was read from the chains: the recordings held it all.
  expect(rpcs.flatMap((rpc) => rpc.missed)).to.eql([]);
});

const l1 = recorded("withdrawals-mainnet", mainnet.id);
const transports: Record<number, ReturnType<typeof http>> = {
  [mainnet.id]: l1,
  [base.id]: recorded("withdrawals-base", base.id),
  [arbitrum.id]: recorded("withdrawals-arbitrum", arbitrum.id),
};
const client = createPublicClient({ chain: mainnet, transport: l1 });
const module = {
  getChainId: async () => mainnet.id,
  getClient: async () => client,
  getTransport: (chainId: number) => transports[chainId],
} as any;
const proveAbi = parseAbi([
  "struct WithdrawalTransaction { uint256 nonce; address sender; address target; uint256 value; uint256 gasLimit; bytes data; }",
  "struct OutputRootProof { bytes32 version; bytes32 stateRoot; bytes32 messagePasserStorageRoot; bytes32 latestBlockhash; }",
  "function proveWithdrawalTransaction(WithdrawalTransaction tx, uint256 disputeGameIndex, OutputRootProof outputRootProof, bytes[] withdrawalProof)",
]);
/** Any wallet can prove or execute a withdrawal. */
const ANYONE = "0x000000000000000000000000000000000000dEaD";

describe("Bridges > real withdrawals, put to the contracts that check them", () => {
  it("proves a withdrawal from Base that the portal accepts", async () => {
    expect(await getOpWithdrawalStatus(module, base.id, BASE_TX)).to.equal(
      "claimable",
    );
    const claim = await buildOpWithdrawalClaim(module, base.id, BASE_TX);
    expect(claim.step).to.eql({ does: "prove it", noun: "proof" });
    expect(claim.before).to.equal(2);
    const [action] = claim.actions as { to: `0x${string}`; data: any }[];
    expect(action.to).to.equal(OP_ROUTES[base.id].portal);
    await client.call({ account: ANYONE, to: action.to, data: action.data });
    // Proven against another state root it is refused: the call above passes
    // because the portal checked the proof.
    const { args } = decodeFunctionData({ abi: proveAbi, data: action.data });
    const refused = await client
      .call({
        account: ANYONE,
        to: action.to,
        data: encodeFunctionData({
          abi: proveAbi,
          args: [
            args[0],
            args[1],
            { ...args[2], stateRoot: `0x${"11".repeat(32)}` },
            args[3],
          ],
        }),
      })
      .then(
        () => undefined,
        (err: Error) => err,
      );
    expect(refused?.message).to.include("revert");
  }, 120_000);

  it("executes a withdrawal from Arbitrum that the Outbox accepts", async () => {
    const l2 = createPublicClient({
      chain: arbitrum,
      transport: transports[arbitrum.id],
    });
    const { logs } = await l2.getTransactionReceipt({ hash: ARBITRUM_TX });
    expect(await getArbWithdrawalStatus(module, logs)).to.equal("claimable");
    const claim = await buildArbWithdrawalClaim(module, arbitrum.id, logs);
    expect(claim.step).to.eql({ does: "receive it", noun: "claim" });
    const [action] = claim.actions as { to: `0x${string}`; data: any }[];
    expect(action.to).to.equal(ARB_OUTBOX);
    await client.call({ account: ANYONE, to: action.to, data: action.data });
    const { args } = decodeFunctionData({
      abi: parseAbi([
        "function executeTransaction(bytes32[] proof, uint256 index, address l2Sender, address to, uint256 l2Block, uint256 l1Block, uint256 l2Timestamp, uint256 value, bytes data)",
      ]),
      data: action.data,
    });
    expect(args[0].length).to.be.greaterThan(0);
  }, 120_000);
});
