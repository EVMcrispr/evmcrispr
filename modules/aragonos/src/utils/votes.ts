import type { Stage } from "@evmcrispr/sdk";
import {
  matchingLogs,
  phrase,
  receiptLogs,
  tokenVoteStage,
} from "@evmcrispr/sdk";
import type { Address, PublicClient } from "viem";
import { parseAbi, toEventSelector } from "viem";

/** Aragon's Voting app. */
const START_VOTE = toEventSelector("StartVote(uint256,address,string)");
/** Disputable Voting, whose votes are read another way. */
const START_DISPUTABLE_VOTE = toEventSelector(
  "StartVote(uint256,address,bytes,bytes)",
);

const votingAbi = parseAbi([
  "function getVote(uint256 voteId) view returns (bool open, bool executed, uint64 startDate, uint64 snapshotBlock, uint64 supportRequired, uint64 minAcceptQuorum, uint256 yea, uint256 nay, uint256 votingPower)",
  "function voteTime() view returns (uint64)",
  "function canExecute(uint256 voteId) view returns (bool)",
]);

export interface StartedVote {
  app: Address;
  /** Undefined when the transaction started several votes. */
  id?: bigint;
  /** Whether `voteReader` can follow it. */
  readable: boolean;
}

/** The vote a forwarding started on one of its forwarders, if any. */
export function startedVote(
  receipt: unknown,
  forwarders: Address[],
): StartedVote | undefined {
  const started = matchingLogs(receiptLogs(receipt), {
    address: forwarders,
    topics: [[START_VOTE, START_DISPUTABLE_VOTE]],
  });
  if (started.length === 0) return undefined;
  const [{ address, topics }] = started;
  return {
    app: address,
    id: started.length === 1 ? BigInt(topics[1]) : undefined,
    readable: started.length === 1 && topics[0] === START_VOTE,
  };
}

/** The app's percentages are out of this. */
const ONE = 10n ** 18n;

/** Reads where a vote stands. Without one, the actions were made at once. */
export function voteReader(
  client: PublicClient,
  vote: StartedVote | undefined,
): () => Promise<Stage> {
  return async () => {
    if (!vote) return { detail: phrase("Confirmed"), end: "done" };
    const { app, id } = vote;
    if (id === undefined || !vote.readable)
      return {
        detail:
          id === undefined
            ? phrase("Put to a vote")
            : phrase("Vote $id started", { id }),
        end: "done",
      };
    const read = { address: app, abi: votingAbi } as const;
    const [
      [open, executed, start, , required, minQuorum, yea, nay, power],
      voteTime,
      canExecute,
    ] = await Promise.all([
      client.readContract({ ...read, functionName: "getVote", args: [id] }),
      client.readContract({ ...read, functionName: "voteTime" }),
      client.readContract({ ...read, functionName: "canExecute", args: [id] }),
    ]);
    const name = `Vote ${id}`;
    if (executed)
      return {
        detail: phrase("$name passed and executed", { name }),
        amount: [100, 100],
        end: "done",
      };
    const turnout = power ? (yea * ONE) / power : 0n;
    return tokenVoteStage(client, {
      name,
      open,
      passed: canExecute,
      yes: yea,
      no: nay,
      threshold: required,
      one: ONE,
      turnout,
      minTurnout: minQuorum,
      quorum: turnout > minQuorum,
      ends: start + voteTime,
      next: phrase("It can be executed"),
    });
  };
}
