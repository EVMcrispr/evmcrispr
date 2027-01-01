import type { ActionOutcome } from "@evmcrispr/sdk";
import {
  asCalls,
  collectBlock,
  defineCommand,
  ErrorException,
  LONGEST_WAIT_SECONDS,
  phrase,
  withReceiptChecks,
} from "@evmcrispr/sdk";
import { withoutReservations } from "@evmcrispr/sdk/onchain";

import type AragonOSx from "..";
import { executedAtOnce, proposalTitle, stageOf } from "../follow";
import { resolveAdapter } from "../plugins/registry";
import { VOTE_OPTIONS } from "../plugins/types";
import { failureMap, requiredCalls, unsigned } from "../utils/encode";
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
      explicitZero: true,
      description: "Start date (unix seconds); defaults to now",
    },
    {
      name: "end",
      type: "number",
      explicitZero: true,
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
      exactInteger: true,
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

    if (adapter.immediate && opts["try-execution"] === false)
      throw new ErrorException(
        `the ${adapter.id} plugin executes proposals immediately and cannot honor --try-execution false`,
      );
    const start = unsigned(opts.start ?? 0n, "--start", 64);
    const end = unsigned(opts.end ?? 0n, "--end", 64);
    if (end !== 0n && end <= start)
      throw new ErrorException("--end must be later than --start");

    let vote: number | undefined;
    if (opts.vote?.value !== undefined) {
      vote = VOTE_OPTIONS[String(opts.vote?.value).toLowerCase()];
      if (vote === undefined) {
        throw new ErrorException(
          `invalid --vote value "${opts.vote?.value}"; expected yes, no or abstain`,
        );
      }
    }

    // A passed proposal executes from the DAO: `@sender` inside the block.
    const blockActions = await withoutReservations(module, () =>
      collectBlock(module, block, interpreters, {
        name: "propose",
        sender: dao.address,
      }),
    );

    const osxActions = asCalls(blockActions, "propose");
    const allowFailureMap = failureMap(
      opts["allow-failure-map"],
      osxActions.length,
    );
    if (allowFailureMap)
      report.warn(
        "Some calls may fail. Check the DAO execution receipt before relying on their results.",
      );

    const actions = adapter.buildCreateProposal(plugin.address, osxActions, {
      metadata: toMetadataBytes(opts.metadata?.value),
      allowFailureMap,
      start,
      end,
      vote,
      approve: opts.approve,
      tryExecution: opts["try-execution"],
    });
    if (adapter.immediate)
      return report
        .task(
          phrase("Execute the proposal immediately on $plugin", {
            plugin: pluginIdentifier,
          }),
        )
        .send(
          "execute",
          actions.map((action) =>
            withReceiptChecks(
              action,
              requiredCalls(blockActions, allowFailureMap),
            ),
          ),
          { noun: "execution" },
        );

    const title = proposalTitle(
      opts.metadata?.value,
      osxActions,
      pluginIdentifier,
    );
    const task = report
      .task(phrase("$title", { title }))
      .send("propose", actions, { noun: "proposal" });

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
