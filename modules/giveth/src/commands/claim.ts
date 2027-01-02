import { defineCommand, encodeAction } from "@evmcrispr/sdk";
import type Giveth from "..";
import { givpowerAbi, tokenDistroAbi } from "../abis";
import { GIVPOWER } from "../addresses";
import { requireDistro } from "../utils/givpower";
import { recordVirtual, virtualOf } from "../utils/ledger";

export default defineCommand({
  smartSupport: {
    kind: "static",
    reason:
      "Reward reads select which claim function to call; these decisions require build-time state.",
  },
  name: "claim",
  description:
    "Harvest GIV rewards: collect the accrued GIVpower staking rewards (when the chain has a staking contract) and claim the GIV the GIVstream has already released. Does nothing when there is nothing to claim.",
  args: [],
  async run(module: Giveth, _, { interpreters, report }) {
    const distro = await requireDistro(module);
    const chainId = await module.getChainId();
    const account = await module.getSender();
    const { batchContext } = interpreters;
    // Both getReward and claim sweep the same released balance. A second
    // read in a batch still sees the balance before the first transaction.
    if (
      virtualOf(module, batchContext, chainId, account, "claimed") > 0n ||
      virtualOf(module, batchContext, chainId, account, "harvested") > 0n
    )
      return;
    const client = await module.getClient();

    const actions = [];
    const lm = GIVPOWER[chainId]?.lm;
    let earned = 0n;
    if (lm) {
      earned = await client.readContract({
        address: lm,
        abi: givpowerAbi,
        functionName: "earned",
        args: [account],
      });
      if (earned > 0n) {
        actions.push(encodeAction(lm, "getReward()", []));
      }
    }

    const claimable = await client.readContract({
      address: distro,
      abi: tokenDistroAbi,
      functionName: "claimableNow",
      args: [account],
    });
    // When there are staking rewards, `getReward()` already claims: the
    // unipool allocates with the claim flag set and TokenDistro sweeps the
    // whole claimable balance in the same transaction, so a follow-up
    // `claim()` would revert with NOT_ENOUGH_TOKENS_TO_CLAIM.
    if (claimable > 0n && earned === 0n) {
      actions.push(encodeAction(distro, "claim()", []));
    }

    // The wallet also receives the slice of `earned` the GIVstream releases
    // on harvest; only the already-released `claimable` is recorded, so the
    // virtual balances underestimate — the safe direction for `max`.
    recordVirtual(module, interpreters, chainId, account, {
      claimed: claimable,
      harvested: earned,
      giv: claimable,
    });
    return report
      .task("Claim GIV rewards")
      .send("claim", actions, { noun: "claim" });
  },
});
