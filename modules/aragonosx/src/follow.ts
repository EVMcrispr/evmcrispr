import type { Stage } from "@evmcrispr/sdk";
import {
  matchingLogs,
  outsideText,
  phrase,
  receiptLogs,
  tokenVoteStage,
  wallTime,
} from "@evmcrispr/sdk";
import type { Address, PublicClient } from "viem";
import { isHash, parseAbi, toEventSelector } from "viem";
import type { GovernanceAdapter, ProposalReader } from "./plugins/types";

const PROPOSAL_CREATED = toEventSelector(
  "ProposalCreated(uint256,address,uint64,uint64,bytes,(address,uint256,bytes)[],uint256)",
);

/** The one proposal a transaction created on `plugin`; undefined when it
 *  created none or several, which cannot be told apart. */
export function createdProposal(
  receipt: unknown,
  plugin: Address,
): bigint | undefined {
  const created = matchingLogs(receiptLogs(receipt), {
    address: plugin,
    topics: [PROPOSAL_CREATED],
  });
  const id = created.length === 1 ? created[0].topics[1] : undefined;
  return id && isHash(id) ? BigInt(id) : undefined;
}

const PROPOSAL_EXECUTED = toEventSelector("ProposalExecuted(uint256)");

/** A batch can execute an older proposal on the very same plugin. */
export function executedAtOnce(receipt: unknown, plugin: Address): boolean {
  const id = createdProposal(receipt, plugin);
  if (id === undefined) return false;
  return matchingLogs(receiptLogs(receipt), {
    address: plugin,
    topics: [PROPOSAL_EXECUTED],
  }).some((log) => {
    const executed = log.topics[1] ?? log.data;
    return (
      executed !== undefined && isHash(executed) && BigInt(executed) === id
    );
  });
}

/** "Proposal: raise the grants budget" when the metadata is words, and what
 *  it holds when it is an address of them (an IPFS URI). */
export function proposalTitle(
  metadata: unknown,
  actions: unknown[],
  plugin: string,
): string {
  const text = typeof metadata === "string" ? outsideText(metadata, 80) : "";
  if (text && !/^(0x|\w+:\/\/)/i.test(text)) return `Proposal: ${text}`;
  const count =
    actions.length === 1 ? "an action" : `${actions.length} actions`;
  return `Propose ${count} on ${outsideText(plugin, 64)}`;
}

/** Follows a proposal its adapter can read; one it cannot ends at once. */
export function stageOf(
  client: PublicClient,
  adapter: GovernanceAdapter,
  plugin: Address,
  receipt: unknown,
): () => Promise<Stage> {
  const id = createdProposal(receipt, plugin);
  return async () => {
    if (id === undefined) return { detail: phrase("Proposed"), end: "done" };
    if (!adapter.readProposal)
      return { detail: phrase("Proposed as $id", { id }), end: "done" };
    return adapter.readProposal(client, plugin, id);
  };
}

const tokenVotingAbi = parseAbi([
  // The outputs after these differ between builds, and are not read.
  "function getProposal(uint256 proposalId) view returns (bool open, bool executed, (uint8 votingMode, uint32 supportThreshold, uint64 startDate, uint64 endDate, uint256 snapshotBlock, uint256 minVotingPower) parameters, (uint256 abstain, uint256 yes, uint256 no) tally)",
  "function canExecute(uint256 proposalId) view returns (bool)",
]);

const multisigAbi = parseAbi([
  "function getProposal(uint256 proposalId) view returns (bool executed, uint16 approvals, (uint16 minApprovals, uint64 snapshotBlock, uint64 startDate, uint64 endDate) parameters)",
]);

const NEXT = phrase("Run `aragonosx:execute-proposal` next");
/** Percentages of the plugins are out of this. */
const RATIO = 1_000_000n;

export const readTokenVote: ProposalReader = async (client, plugin, id) => {
  const read = { address: plugin, abi: tokenVotingAbi, args: [id] } as const;
  const [[open, executed, terms, tally], canExecute] = await Promise.all([
    client.readContract({ ...read, functionName: "getProposal" }),
    client.readContract({ ...read, functionName: "canExecute" }),
  ]);
  if (executed)
    return { detail: phrase("Executed"), amount: [100, 100], end: "done" };
  const starts = await wallTime(client, Number(terms.startDate));
  if (Date.now() / 1000 < starts)
    return {
      detail: phrase("Proposed"),
      amount: [0, 100],
      eta: {
        label: "Vote starts in",
        due: "Vote starting now",
        dated: "The vote starts",
        until: starts,
      },
    };
  const turnout = tally.yes + tally.no + tally.abstain;
  return tokenVoteStage(client, {
    open,
    passed: canExecute,
    yes: tally.yes,
    no: tally.no,
    threshold: BigInt(terms.supportThreshold),
    one: RATIO,
    turnout,
    minTurnout: terms.minVotingPower,
    quorum: turnout >= terms.minVotingPower,
    ends: terms.endDate,
    next: NEXT,
  });
};

export const readMultisig: ProposalReader = async (client, plugin, id) => {
  const [executed, approvals, terms] = await client.readContract({
    address: plugin,
    abi: multisigAbi,
    functionName: "getProposal",
    args: [id],
  });
  if (executed) return { detail: phrase("Executed"), end: "done" };
  const text = phrase("$approvals of $needed $noun", {
    approvals,
    needed: terms.minApprovals,
    noun: terms.minApprovals === 1 ? "approval" : "approvals",
  });
  const amount: [number, number] = [approvals, terms.minApprovals];
  const now = Date.now() / 1000;
  const [starts, ends] = await Promise.all([
    wallTime(client, Number(terms.startDate)),
    wallTime(client, Number(terms.endDate)),
  ]);
  if (now > ends)
    return {
      detail: phrase("Expired with $count", { count: text }),
      amount,
      end: "failed",
    };
  if (now < starts)
    return {
      detail: phrase("Proposed"),
      amount,
      eta: {
        label: "Opens in",
        due: "Opening now",
        dated: "It can be approved from",
        until: starts,
      },
    };
  if (approvals >= terms.minApprovals)
    return {
      detail: phrase("$count. $next", { count: text, next: NEXT }),
      amount,
      end: "done",
    };
  // Others approve when they do: the date it expires on is no step to wait
  // for, so it is not a countdown.
  return { detail: text, amount };
};
