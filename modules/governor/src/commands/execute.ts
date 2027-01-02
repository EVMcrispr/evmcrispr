import {
  defineCommand,
  encodeAction,
  phrase,
  withReceiptChecks,
} from "@evmcrispr/sdk";
import type Governor from "..";
import { proposalName } from "../follow";
import {
  collectBlockActions,
  governorExecutor,
  hashDescription,
} from "../utils";

export default defineCommand({
  smartSupport: {
    kind: "incompatible",
    reason:
      "This command opens a separate atomic execution context; nested atomic blocks are unsupported.",
  },
  name: "execute",
  description:
    "Execute a succeeded (and queued, if the Governor uses a timelock) proposal. Takes the same description and action block used in governor:propose.",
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
    const { inner, targets, values, calldatas, totalValue } =
      await collectBlockActions("execute", actions, interpreters, {
        module,
        sender: await governorExecutor(module, governor),
      });

    const action = encodeAction(
      governor,
      "execute(address[],uint256[],bytes[],bytes32)",
      [targets, values, calldatas, hashDescription(description)],
      // execute is payable: it must forward the ETH the proposal actions spend
      totalValue > 0n ? { value: totalValue } : undefined,
    );

    return report
      .task(
        phrase("Execute proposal: $proposal", {
          proposal: proposalName(description),
        }),
      )
      .send("execute", withReceiptChecks(action, inner), { noun: "execution" });
  },
});
