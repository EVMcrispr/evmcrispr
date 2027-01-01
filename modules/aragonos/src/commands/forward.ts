import type { ActionOutcome } from "@evmcrispr/sdk";
import {
  collectBlock,
  commaListItems,
  defineCommand,
  ErrorException,
  outsideText,
  phrase,
} from "@evmcrispr/sdk";

import { isAddress } from "viem";
import type AragonOS from "..";
import { batchForwarderActions } from "../utils/forwarders";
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
    const blockActions = await collectBlock(module, block, interpreters, {
      name: "forward",
      sender: forwarderAppAddresses[forwarderAppAddresses.length - 1],
    });

    const actions = await batchForwarderActions(
      module,
      blockActions,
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
          ? phrase("Forward: $context", {
              context: outsideText(String(opts.context), 80),
            })
          : phrase("Forward $count through $forwarder", {
              count,
              forwarder: forwarderAppAddresses[0],
            }),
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
