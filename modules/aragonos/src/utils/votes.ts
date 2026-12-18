import type { Stage } from "@evmcrispr/sdk";
import { wallTime, words } from "@evmcrispr/sdk";
import type { Address, Hex, PublicClient } from "viem";
import { isAddressEqual, parseAbi, toEventSelector } from "viem";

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
  const logs =
    (receipt as { logs?: { address: Address; topics: Hex[] }[] } | undefined)
      ?.logs ?? [];
  const started = logs.filter(
    ({ address, topics }) =>
      (topics[0] === START_VOTE || topics[0] === START_DISPUTABLE_VOTE) &&
      forwarders.some((forwarder) => isAddressEqual(forwarder, address)),
  );
  if (started.length === 0) return undefined;
  const [{ address, topics }] = started;
  return {
    app: address,
    id: started.length === 1 ? BigInt(topics[1]) : undefined,
    readable: started.length === 1 && topics[0] === START_VOTE,
  };
}

const FULL: [number, number] = [100, 100];

/** The app's percentages are out of this. */
const ONE = 10n ** 18n;

/** Parts of `whole`, in tenths of a percent. */
const tenths = (part: bigint, whole: bigint) =>
  whole === 0n ? 0 : Number((part * 1000n) / whole);
const percent = (tenth: number) => `${tenth / 10}%`;

/** Reads where a vote stands. Without one, the actions were made at once. */
export function voteReader(
  client: PublicClient,
  vote: StartedVote | undefined,
): () => Promise<Stage> {
  return async () => {
    if (!vote) return { detail: words`Confirmed`, end: "done" };
    const { app, id } = vote;
    if (id === undefined || !vote.readable)
      return {
        detail:
          id === undefined ? words`Put to a vote` : words`Vote ${id} started`,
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
    const support = tenths(yea, yea + nay);
    const needed = tenths(required, ONE);
    const inFavour = power ? (yea * ONE) / power : 0n;
    const quorum = inFavour > minQuorum;
    // What it lacks most, support or quorum, fills the bar.
    const amount: [number, number] = [
      Math.round(
        100 *
          Math.min(
            needed ? support / needed : 1,
            minQuorum ? Number((inFavour * 1000n) / minQuorum) / 1000 : 1,
            1,
          ),
      ),
      100,
    ];
    const name = `Vote ${id}`;
    if (executed)
      return {
        detail: words`${name} passed and executed`,
        amount: FULL,
        end: "done",
      };
    if (canExecute)
      return {
        detail: words`${name} passed with ${percent(support)} support. It can be executed`,
        amount: FULL,
        end: "done",
      };
    const ends = await wallTime(client, Number(start + voteTime));
    // The chain says it: its last block can be from before the end.
    if (Date.now() / 1000 >= ends && !open)
      return {
        detail: quorum
          ? words`${name} was rejected with ${percent(support)} support`
          : words`${name} was rejected: quorum not reached`,
        amount,
        end: "failed",
      };
    return {
      detail: words`${name}: ${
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
}
