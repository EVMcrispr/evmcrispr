import type {
  Action,
  ActionOutcome,
  BlockExpressionNode,
  TransactionAction,
} from "@evmcrispr/sdk";
import {
  commaListItems,
  defineCommand,
  ErrorException,
  outsideText,
  withSender,
  words,
} from "@evmcrispr/sdk";

import { isAddress } from "viem";
import type AragonOS from "..";
import {
  assertAllTransactionActions,
  batchForwarderActions,
} from "../utils/forwarders";
import { startedVote, voteReader } from "../utils/votes";

export default defineCommand<AragonOS>({
  smartSupport: {
    kind: "incompatible",
    reason:
      "This command opens a separate atomic execution context; nested atomic blocks are unsupported.",
  },
  name: "forward",
  description:
    "Route actions through a chain of forwarder apps with optional context.",
  createsBatchContext: true,
  args: [
    {
      name: "forwarders",
      type: "app",
      rest: true,
      description: "Forwarding path through apps",
    },
    { name: "block", type: "block", description: "Commands to forward" },
  ],
  opts: [
    {
      name: "context",
      type: "string",
      description: "Context string attached to the forwarding",
    },
    {
      name: "check-forwarder",
      type: "bool",
      description: "Verify forwarder can forward before submitting",
    },
  ],
  async run(
    module,
    { forwarders = [], block },
    { opts, interpreters, report },
  ) {
    const { interpretNode } = interpreters;

    const forwarderAppAddresses = forwarders as any[];

    const invalidForwarderApps: any[] = [];

    forwarderAppAddresses.forEach((a) =>
      !isAddress(a) ? invalidForwarderApps.push(a) : undefined,
    );

    if (invalidForwarderApps.length) {
      throw new ErrorException(
        `${commaListItems(
          invalidForwarderApps,
        )} are not valid forwarder address`,
      );
    }

    // The last forwarder in the chain is what the targets see as
    // msg.sender: `@sender` inside the block.
    const blockActions = (await withSender(
      module,
      forwarderAppAddresses[forwarderAppAddresses.length - 1],
      () =>
        interpretNode(block as BlockExpressionNode, {
          // Inherit hasActions from any enclosing batch context: reads inside
          // this block can't see the outer batch's actions either.
          batchContext: {
            name: "forward",
            hasActions: interpreters.batchContext?.hasActions ?? false,
          },
        }),
    )) as Action[];

    assertAllTransactionActions(blockActions, "forward");

    const actions = await batchForwarderActions(
      module,
      blockActions as TransactionAction[],
      forwarderAppAddresses.reverse(),
      opts.context,
      opts["check-forwarder"],
    );

    const count =
      blockActions.length === 1
        ? "an action"
        : `${blockActions.length} actions`;
    return report
      .task(
        opts.context
          ? words`Forward: ${outsideText(String(opts.context), 80)}`
          : words`Forward ${count} through ${forwarderAppAddresses[0]}`,
      )
      .send("forward", actions, { noun: "forwarding" })
      .wait(0, {
        // A forwarder may run the actions or put them to a vote: its
        // receipt says which, for whatever follows them.
        carried: (receipt): ActionOutcome =>
          startedVote(receipt, forwarderAppAddresses)
            ? { kind: "not-sent", reason: "Put to a vote" }
            : { kind: "confirmed", receipt },
        read: (receipt, client) =>
          voteReader(client, startedVote(receipt, forwarderAppAddresses)),
        unread: "Put to a vote. The app does not say where it stands",
      })
      .carry(blockActions);
  },
});
