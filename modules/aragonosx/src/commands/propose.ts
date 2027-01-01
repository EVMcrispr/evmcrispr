import type { ActionOutcome } from "@evmcrispr/sdk";
import {
  asCalls,
  collectBlock,
  defineCommand,
  ErrorException,
  LONGEST_WAIT_SECONDS,
  phrase,
} from "@evmcrispr/sdk";

import type AragonOSx from "..";
import { executedAtOnce, proposalTitle, stageOf } from "../follow";
import { resolveAdapter } from "../plugins/registry";
import { VOTE_OPTIONS } from "../plugins/types";
import { toMetadataBytes } from "../utils/metadata";

export default defineCommand({
  smartSupport: {
    kind: "incompatible",
    reason:
      "This command opens a separate atomic execution context; nested atomic blocks are unsupported.",
  },
  name: "propose",
  description:
    "Wrap actions into a proposal on one of the DAO's governance plugins.",
  createsBatchContext: true,
  args: [
    {
      name: "plugin",
      type: "plugin",
      description: "Governance plugin creating the proposal",
    },
    { name: "block", type: "block", description: "Actions to propose" },
  ],
  opts: [
    {
      name: "metadata",
      type: "string",
      description: "Proposal metadata (conventionally an IPFS URI)",
    },
    {
      name: "start",
      type: "number",
      description: "Start date (unix seconds); defaults to now",
    },
    {
      name: "end",
      type: "number",
      description: "End date (unix seconds); defaults to the minimum duration",
    },
    {
      name: "vote",
      type: "string",
      description: "Vote on creation (token-voting): yes, no or abstain",
    },
    {
      name: "approve",
      type: "bool",
      description: "Approve on creation (multisig)",
    },
    {
      name: "try-execution",
      type: "bool",
      description: "Execute in the same call if the proposal already passes",
    },
    {
      name: "allow-failure-map",
      type: "number",
      description: "Bitmap of actions allowed to fail (default none)",
    },
  ],
  async run(
    module: AragonOSx,
    { plugin: pluginIdentifierArg, block },
    { opts, interpreters, report },
  ) {
    const pluginIdentifier = String(pluginIdentifierArg);

    const { dao, plugin } = module.resolvePlugin(pluginIdentifier, "propose");
    const adapter = resolveAdapter(plugin);

    // A passed proposal executes from the DAO: `@sender` inside the block.
    const blockActions = await collectBlock(module, block, interpreters, {
      name: "propose",
      sender: dao.address,
    });

    const osxActions = asCalls(blockActions, "propose");

    let vote: number | undefined;
    if (opts.vote?.value !== undefined) {
      vote = VOTE_OPTIONS[String(opts.vote?.value).toLowerCase()];
      if (vote === undefined) {
        throw new ErrorException(
          `invalid --vote value "${opts.vote?.value}"; expected yes, no or abstain`,
        );
      }
    }

    const actions = adapter.buildCreateProposal(plugin.address, osxActions, {
      metadata: toMetadataBytes(opts.metadata?.value),
      allowFailureMap: opts["allow-failure-map"]
        ? BigInt(String(opts["allow-failure-map"]))
        : 0n,
      start: opts.start ? BigInt(String(opts.start)) : 0n,
      end: opts.end ? BigInt(String(opts.end)) : 0n,
      vote,
      approve: opts.approve,
      tryExecution: opts["try-execution"],
    });
    const title = proposalTitle(
      opts.metadata?.value,
      osxActions,
      pluginIdentifier,
    );
    const task = report
      .task(phrase("$title", { title }))
      .send("propose", actions, { noun: "proposal" });
    if (adapter.immediate) return task;

    // What is proposed is not made yet, unless it passes in the same call,
    // which the receipt says.
    const later = "Proposed, not executed";
    if (opts["try-execution"]) task.carry(blockActions);
    else task.carry(blockActions, later);
    return task.wait(0, {
      carried: (receipt): ActionOutcome =>
        executedAtOnce(receipt, plugin.address)
          ? { kind: "confirmed", receipt }
          : { kind: "not-sent", reason: later },
      read: (receipt, client) =>
        stageOf(client, adapter, plugin.address, receipt),
      unread: "Proposed. The plugin does not say where it stands",
      atMost: LONGEST_WAIT_SECONDS,
    });
  },
});
