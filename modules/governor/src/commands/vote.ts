import type { Action, Given, Phrase } from "@evmcrispr/sdk";
import {
  defineCommand,
  encodeAction,
  Num,
  phrase,
  unwrap,
} from "@evmcrispr/sdk";
import { boundedRuntimeAmount, isRuntimeValue } from "@evmcrispr/sdk/onchain";
import type Governor from "..";
import { resolveVoteSupport } from "../argTypes";

/** "Vote for proposal 42", "Vote against proposal 42". */
function voteTitle(support: unknown, proposal: Given): Phrase {
  if (isRuntimeValue(support))
    return phrase("Vote on proposal $proposal", { proposal });
  return [
    phrase("Vote against proposal $proposal", { proposal }),
    phrase("Vote for proposal $proposal", { proposal }),
    phrase("Abstain on proposal $proposal", { proposal }),
  ][resolveVoteSupport(support)];
}

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "vote",
  description: "Cast a vote on an active Governor proposal.",
  args: [
    {
      name: "governor",
      runtime: true,
      type: "address",
      description: "Governor address",
    },
    {
      name: "proposalId",
      exactInteger: true,
      type: "number",
      runtime: true,
      description: "Proposal id",
    },
    {
      name: "support",
      runtime: true,
      type: "voteSupport",
      description:
        "for, against or abstain; runtime values use 0 (against), 1 (for), or 2 (abstain)",
    },
  ],
  opts: [
    {
      name: "reason",
      type: "string",
      runtime: true,
      description: "Reason for the vote, stored on-chain",
    },
  ],
  async run(
    module: Governor,
    { governor: governorArg, proposalId, support },
    { opts, report },
  ) {
    const reasonValue = unwrap(opts.reason);
    const governor = unwrap(governorArg);

    const supportValue = isRuntimeValue(support)
      ? boundedRuntimeAmount(module, support, 0n, 2n, "uint8")
      : Num.fromBigInt(BigInt(resolveVoteSupport(support)));

    const send = (action: Action) =>
      report
        .task(voteTitle(support, proposalId))
        .send("vote", action, { noun: "vote" });

    if (reasonValue !== undefined) {
      return send(
        encodeAction(governor, "castVoteWithReason(uint256,uint8,string)", [
          proposalId,
          supportValue,
          reasonValue,
        ]),
      );
    }

    return send(
      encodeAction(governor, "castVote(uint256,uint8)", [
        proposalId,
        supportValue,
      ]),
    );
  },
});
