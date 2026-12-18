import {
  BindingsSpace,
  defineCommand,
  encodeAction,
  LONGEST_WAIT_SECONDS,
  Num,
  words,
} from "@evmcrispr/sdk";
import type { PublicClient } from "viem";
import type Governor from "..";
import { proposalName, proposalReader } from "../follow";
import {
  collectBlockActions,
  governorExecutor,
  hashDescription,
  resolveProposalId,
} from "../utils";

export default defineCommand<Governor>({
  smartSupport: {
    kind: "incompatible",
    reason:
      "This command opens a separate atomic execution context; nested atomic blocks are unsupported.",
  },
  name: "propose",
  description:
    "Create a Governor proposal from a block of commands: each action in the block becomes one of the proposal calls. Optionally binds the proposal id to a variable.",
  createsBatchContext: true,
  args: [
    {
      name: "variable",
      type: "variable",
      optional: true,
      description: "Variable to bind the proposal id to",
    },
    { name: "governor", type: "address", description: "Governor address" },
    {
      name: "description",
      type: "string",
      description: "Proposal description (markdown)",
    },
    {
      name: "actions",
      type: "block",
      description: "Block of commands making up the proposal",
    },
  ],
  async run(
    module,
    { variable, governor, description, actions },
    { interpreters, report },
  ) {
    const executor = await governorExecutor(module, governor);
    const { inner, targets, values, calldatas } = await collectBlockActions(
      "propose",
      actions,
      interpreters,
      { module, sender: executor },
    );
    const resolveId = (client: PublicClient) =>
      resolveProposalId(
        client,
        governor,
        targets,
        values.map((v) => v.toBigInt()),
        calldatas,
        hashDescription(description),
      );

    let known: bigint | undefined;
    if (variable) {
      const proposalId = await resolveId(await module.getClient());
      known = proposalId;
      module.bindingsManager.setBinding(
        variable,
        Num.fromBigInt(proposalId),
        BindingsSpace.USER,
        true,
        undefined,
        true,
      );
    }

    // Only a governor with a timelock queues what passed.
    const queues = executor !== governor;
    return report
      .task(words`Proposal: ${proposalName(description)}`)
      .send(
        "propose",
        encodeAction(governor, "propose(address[],uint256[],bytes[],string)", [
          targets,
          values,
          calldatas,
          description,
        ]),
        { noun: "proposal" },
      )
      .wait(queues ? 4 : 2, {
        read: (_receipt, client) =>
          proposalReader(
            client,
            governor,
            async () => known ?? resolveId(client),
            queues,
          ),
        unread: "Proposed. The governor does not say where it stands",
        // A governor whose clock cannot be read has no dates to count to.
        atMost: LONGEST_WAIT_SECONDS,
      })
      .carry(inner, "Proposed, not executed");
  },
});
