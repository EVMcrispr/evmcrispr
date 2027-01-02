import type { ActionOutcome } from "@evmcrispr/sdk";
import {
  collectBlock,
  defineCommand,
  ErrorException,
  isTagged,
  outsideText,
  phrase,
} from "@evmcrispr/sdk";
import type AragonOS from "..";
import { batchForwarderActions } from "../utils/forwarders";
import { startedVote, voteReader } from "../utils/votes";

export default defineCommand({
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
    module: AragonOS,
    { forwarders = [], block },
    { opts, interpreters, report },
  ) {
    if (!forwarders.length)
      throw new ErrorException("forward requires at least one forwarder");
    const forwarderAppAddresses = forwarders.map((app) => {
      if (!isTagged(app) || app.kind !== "Address")
        throw new ErrorException("Expected a forwarder address");
      return app.value;
    });
    // The last forwarder in the chain is what the targets see as
    // msg.sender: `@sender` inside the block.
    const blockActions = await collectBlock(module, block, interpreters, {
      name: "forward",
      sender: forwarderAppAddresses[forwarderAppAddresses.length - 1],
    });

    const actions = await batchForwarderActions(
      module,
      blockActions,
      forwarderAppAddresses.toReversed(),
      opts.context?.value,
      opts["check-forwarder"],
    );

    const count =
      blockActions.length === 1
        ? "an action"
        : `${blockActions.length} actions`;
    return report
      .task(
        opts.context?.value
          ? phrase("Forward: $context", {
              context: outsideText(String(opts.context?.value), 80),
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
