import { defineCommand, encodeAction, phrase } from "@evmcrispr/sdk";
import type Governor from "..";
import { proposalName, proposalReader } from "../follow";
import {
  collectBlockActions,
  governorExecutor,
  hashDescription,
  resolveProposalId,
} from "../utils";

export default defineCommand({
  smartSupport: {
    kind: "incompatible",
    reason:
      "This command opens a separate atomic execution context; nested atomic blocks are unsupported.",
  },
  name: "queue",
  description:
    "Queue a succeeded Governor proposal into its timelock. Takes the same description and action block used in governor:propose.",
  createsBatchContext: true,
  args: [
    { name: "governor", type: "address", description: "Governor address" },
    {
      name: "description",
      type: "string",
      description: "Proposal description used when proposing",
    },
    {
      name: "actions",
      type: "block",
      description: "Block of commands making up the proposal",
    },
  ],
  async run(
    module: Governor,
    {
      governor: { value: governor },
      description: { value: description },
      actions,
    },
    { interpreters, report },
  ) {
    const { inner, targets, values, calldatas } = await collectBlockActions(
      "queue",
      actions,
      interpreters,
      {
        module,
        sender: await governorExecutor(module, governor),
      },
    );

    return report
      .task(
        phrase("Proposal: $proposal", { proposal: proposalName(description) }),
      )
      .send(
        "queue",
        encodeAction(governor, "queue(address[],uint256[],bytes[],bytes32)", [
          targets,
          values,
          calldatas,
          hashDescription(description),
        ]),
        { noun: "queueing" },
      )
      .wait(1, {
        read: (_receipt, client) => {
          const read = proposalReader(
            client,
            governor,
            () =>
              resolveProposalId(
                client,
                governor,
                targets,
                values.map((v) => v.toBigInt()),
                calldatas,
                hashDescription(description),
              ),
            true,
          );
          // This box starts where the proposal is queued.
          return async () => {
            const stage = await read();
            return stage.over === undefined
              ? stage
              : { ...stage, over: stage.over - 3 };
          };
        },
        unread: "Queued. The governor does not say until when",
      })
      .carry(inner, "Queued, not executed");
  },
});
