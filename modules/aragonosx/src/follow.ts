import type { Stage } from "@evmcrispr/sdk";
import { outsideText, wallTime, words } from "@evmcrispr/sdk";
import type { Address, Hex, PublicClient } from "viem";
import { isAddressEqual, parseAbi, toEventSelector } from "viem";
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
  const logs =
    (receipt as { logs?: { address: Address; topics: Hex[] }[] } | undefined)
      ?.logs ?? [];
  const created = logs.filter(
    (log) =>
      log.topics[0] === PROPOSAL_CREATED && isAddressEqual(log.address, plugin),
  );
  return created.length === 1 ? BigInt(created[0].topics[1]) : undefined;
}

const PROPOSAL_EXECUTED = toEventSelector("ProposalExecuted(uint256)");

/** Whether a proposal passed and executed in the transaction itself. */
export const executedAtOnce = (receipt: unknown, plugin: Address): boolean =>
  (
    (receipt as { logs?: { address: Address; topics: Hex[] }[] } | undefined)
      ?.logs ?? []
  ).some(
    (log) =>
      log.topics[0] === PROPOSAL_EXECUTED &&
      isAddressEqual(log.address, plugin),
  );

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
    if (id === undefined) return { detail: words`Proposed`, end: "done" };
    if (!adapter.readProposal)
      return { detail: words`Proposed as ${id}`, end: "done" };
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

const FULL: [number, number] = [100, 100];
const NEXT = words`Run \`aragonosx:execute-proposal\` next`;
/** Percentages of the plugins are out of this. */
const RATIO = 1_000_000;

const share = (part: bigint, whole: bigint) =>
  whole === 0n ? 0 : Number((part * 10_000n) / whole) / 10_000;
const percent = (ratio: number) => `${Math.round(ratio * 1000) / 10}%`;

export const readTokenVote: ProposalReader = async (client, plugin, id) => {
  const read = { address: plugin, abi: tokenVotingAbi, args: [id] } as const;
  const [[open, executed, terms, tally], canExecute] = await Promise.all([
    client.readContract({ ...read, functionName: "getProposal" }),
    client.readContract({ ...read, functionName: "canExecute" }),
  ]);
  const support = share(tally.yes, tally.yes + tally.no);
  const needed = terms.supportThreshold / RATIO;
  const turnout = tally.yes + tally.no + tally.abstain;
  const quorum = turnout >= terms.minVotingPower;
  // What it lacks most, support or turnout, fills the bar.
  const amount: [number, number] = [
    Math.round(
      100 *
        Math.min(
          needed ? support / needed : 1,
          terms.minVotingPower ? share(turnout, terms.minVotingPower) : 1,
          1,
        ),
    ),
    100,
  ];
  if (executed) return { detail: words`Executed`, amount: FULL, end: "done" };
  if (canExecute)
    return {
      detail: words`Passed with ${percent(support)} support. ${NEXT}`,
      amount: FULL,
      end: "done",
    };
  const [starts, ends] = await Promise.all([
    wallTime(client, Number(terms.startDate)),
    wallTime(client, Number(terms.endDate)),
  ]);
  const now = Date.now() / 1000;
  if (now < starts)
    return {
      detail: words`Proposed`,
      amount: [0, 100],
      eta: {
        label: "Vote starts in",
        due: "Vote starting now",
        dated: "The vote starts",
        until: starts,
      },
    };
  // The chain says it: its last block can be from before the end.
  if (now >= ends && !open)
    return {
      detail: quorum
        ? words`Rejected with ${percent(support)} support`
        : words`Rejected: quorum not reached`,
      amount,
      end: "failed",
    };
  return {
    detail: words`${
      support > needed
        ? words`${percent(support)} support`
        : words`${percent(support)} of the ${percent(needed)} support needed`
    }${quorum ? "" : words`, quorum not reached yet`}`,
    amount,
    eta: {
      label: "Vote ends in",
      due: "Vote ending now",
      dated: "The vote ends",
      until: ends,
    },
  };
};

export const readMultisig: ProposalReader = async (client, plugin, id) => {
  const [executed, approvals, terms] = await client.readContract({
    address: plugin,
    abi: multisigAbi,
    functionName: "getProposal",
    args: [id],
  });
  if (executed) return { detail: words`Executed`, end: "done" };
  const text = words`${approvals} of ${terms.minApprovals} ${terms.minApprovals === 1 ? "approval" : "approvals"}`;
  const amount: [number, number] = [approvals, terms.minApprovals];
  const now = Date.now() / 1000;
  const [starts, ends] = await Promise.all([
    wallTime(client, Number(terms.startDate)),
    wallTime(client, Number(terms.endDate)),
  ]);
  if (now > ends)
    return { detail: words`Expired with ${text}`, amount, end: "failed" };
  if (now < starts)
    return {
      detail: words`Proposed`,
      amount,
      eta: {
        label: "Opens in",
        due: "Opening now",
        dated: "It can be approved from",
        until: starts,
      },
    };
  if (approvals >= terms.minApprovals)
    return { detail: words`${text}. ${NEXT}`, amount, end: "done" };
  // Others approve when they do: the date it expires on is no step to wait
  // for, so it is not a countdown.
  return { detail: text, amount };
};
