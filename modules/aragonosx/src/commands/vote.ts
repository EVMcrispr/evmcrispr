import { defineCommand, ErrorException, phrase } from "@evmcrispr/sdk";
import type AragonOSx from "..";
import { resolveAdapter } from "../plugins/registry";
import { VOTE_OPTIONS } from "../plugins/types";
import { proposalNumber } from "../utils/encode";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "vote",
  description: "Vote on a token-voting proposal.",
  args: [
    {
      name: "plugin",
      type: "plugin",
      description: "Voting plugin holding the proposal",
    },
    {
      name: "proposalId",
      exactInteger: true,
      type: "number",
      runtime: true,
      description: "Proposal id",
    },
    {
      name: "option",
      type: "string",
      description: "yes, no or abstain",
    },
  ],
  opts: [
    {
      name: "try-early-execution",
      runtime: true,
      type: "bool",
      description: "Execute in the same call if the proposal already passes",
    },
  ],
  async run(
    module: AragonOSx,
    { plugin: pluginIdentifierArg, proposalId, option: { value: option } },
    { opts, report },
  ) {
    const pluginIdentifier = String(pluginIdentifierArg);

    const { plugin } = module.resolvePlugin(pluginIdentifier, "vote");
    const adapter = resolveAdapter(plugin);

    if (!adapter.buildVote) {
      throw new ErrorException(
        `the ${adapter.id} plugin doesn't support voting`,
      );
    }

    const voteOption = VOTE_OPTIONS[String(option).toLowerCase()];
    if (voteOption === undefined || voteOption === 0) {
      throw new ErrorException(
        `invalid vote option "${option}"; expected yes, no or abstain`,
      );
    }

    return report
      .task(
        phrase("Vote $option on proposal $proposal", {
          option: String(option).toLowerCase(),
          proposal: proposalId,
        }),
      )
      .send(
        "vote",
        adapter.buildVote(
          plugin.address,
          proposalNumber(proposalId),
          voteOption,
          opts["try-early-execution"] ?? false,
        ),
        { noun: "vote" },
      );
  },
});
