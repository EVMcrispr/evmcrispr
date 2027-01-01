import type { Stage } from "@evmcrispr/sdk";
import {
  etaFrom,
  optionalRead,
  outsideText,
  type Phrase,
  phrase,
  sighting,
  wallTime,
} from "@evmcrispr/sdk";
import type { Address, Hex, PublicClient } from "viem";
import { erc20Abi, formatUnits } from "viem";
import { governorAbi, timelockAbi } from "./utils";

/** "Proposal: raise the grants budget", from a markdown description. */
export function proposalName(description: string): string {
  const [line = ""] = description
    .split("\n")
    .map((text) => outsideText(text.replace(/^[\s#]+/, ""), 80))
    .filter(Boolean);
  return line || "without a title";
}

const compact = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumSignificantDigits: 3,
});

interface Timepoints {
  /** Whether the dates are worked out from blocks. */
  about: boolean;
  /** The wall clock (Unix seconds) when the governor's clock is `at`;
   *  undefined when the governor counts in blocks of some other chain and
   *  does not say where it is. */
  wall(at: bigint): Promise<number | undefined>;
}

const SAMPLE_BLOCKS = 1_000n;
const ETHEREUM_BLOCK_SECONDS = 12;

/** A governor counts in seconds or in blocks, its own chain's or, on some
 *  L2s, Ethereum's (EIP-6372). */
async function timepoints(
  client: PublicClient,
  governor: Address,
): Promise<Timepoints> {
  const read = { address: governor, abi: governorAbi } as const;
  const mode = await optionalRead(
    client.readContract({ ...read, functionName: "CLOCK_MODE" }),
  );
  if (mode?.includes("timestamp"))
    return { about: false, wall: (at) => wallTime(client, Number(at)) };

  const block = await client.getBlock();
  const clock = await optionalRead(
    client.readContract({ ...read, functionName: "clock" }),
  );
  const now = clock === undefined ? block.number : BigInt(clock);
  const apart = now > block.number ? now - block.number : block.number - now;
  let seconds = ETHEREUM_BLOCK_SECONDS;
  if (apart < SAMPLE_BLOCKS && block.number > SAMPLE_BLOCKS) {
    const before = await optionalRead(
      client.getBlock({ blockNumber: block.number - SAMPLE_BLOCKS }),
    );
    if (before)
      seconds =
        Number(block.timestamp - before.timestamp) / Number(SAMPLE_BLOCKS);
  }
  return {
    about: true,
    wall: async (at) =>
      clock === undefined && at + SAMPLE_BLOCKS < now
        ? undefined
        : Math.round(Date.now() / 1000 + Number(at - now) * seconds),
  };
}

interface Tally {
  text: Phrase;
  quorum?: boolean;
  ahead: boolean;
}

/** "For 1.2M, against 310K, quorum reached", with what the governor says. */
async function tally(
  client: PublicClient,
  governor: Address,
  id: bigint,
  snapshot: bigint,
): Promise<Tally | undefined> {
  const read = { address: governor, abi: governorAbi } as const;
  const [votes, quorum, counting, token] = await Promise.all([
    optionalRead(
      client.readContract({
        ...read,
        functionName: "proposalVotes",
        args: [id],
      }),
    ),
    optionalRead(
      client.readContract({
        ...read,
        functionName: "quorum",
        args: [snapshot],
      }),
    ),
    optionalRead(
      client.readContract({ ...read, functionName: "COUNTING_MODE" }),
    ),
    optionalRead(client.readContract({ ...read, functionName: "token" })),
  ]);
  if (!votes) return undefined;
  const decimals =
    (token &&
      (await optionalRead(
        client.readContract({
          address: token,
          abi: erc20Abi,
          functionName: "decimals",
        }),
      ))) ??
    18;
  const [against, inFavour, abstain] = votes;
  const say = (amount: bigint) =>
    compact.format(Number(formatUnits(amount, decimals)));
  const counted = counting?.match(/quorum=([^&]*)/)?.[1];
  // "for,abstain" is the usual one; a governor that says nothing is not
  // given a verdict.
  const reached =
    quorum === undefined || !counted
      ? undefined
      : inFavour + (counted.includes("abstain") ? abstain : 0n) >= quorum;
  return {
    text: phrase("For $inFavour, against $against$abstained$quorum", {
      inFavour: say(inFavour),
      against: say(against),
      abstained: abstain
        ? phrase(", abstain $abstained", { abstained: say(abstain) })
        : "",
      quorum:
        reached === undefined
          ? ""
          : reached
            ? phrase(", quorum reached")
            : phrase(", quorum not reached yet"),
    }),
    quorum: reached,
    ahead: inFavour > against,
  };
}

/** Reads where a proposal stands. Its steps, after the one that created it:
 *  voting opens, voting ends and, with a timelock, queued and executable. */
export function proposalReader(
  client: PublicClient,
  governor: Address,
  id: () => Promise<bigint>,
  queues: boolean,
): () => Promise<Stage> {
  let proposal: bigint | undefined;
  return async () => {
    proposal ??= await id();
    const read = { address: governor, abi: governorAbi } as const;
    const args = [proposal] as const;
    const state = await client.readContract({
      ...read,
      functionName: "state",
      args,
    });
    const last = queues ? 4 : 2;
    switch (state) {
      case 0: {
        const [snapshot, time] = await Promise.all([
          client.readContract({
            ...read,
            functionName: "proposalSnapshot",
            args,
          }),
          timepoints(client, governor),
        ]);
        const until = await time.wall(snapshot);
        return {
          over: 0,
          detail: phrase("Proposed"),
          eta:
            until === undefined
              ? undefined
              : {
                  label: time.about
                    ? "Voting starts in about"
                    : "Voting starts in",
                  due: "Voting starting now",
                  dated: time.about ? "Voting opens around" : "Voting opens",
                  until,
                },
        };
      }
      case 1: {
        const [snapshot, deadline, time] = await Promise.all([
          client.readContract({
            ...read,
            functionName: "proposalSnapshot",
            args,
          }),
          client.readContract({
            ...read,
            functionName: "proposalDeadline",
            args,
          }),
          timepoints(client, governor),
        ]);
        const votes = await tally(client, governor, proposal, snapshot);
        const until = await time.wall(deadline);
        return {
          over: 1,
          detail: votes?.text ?? phrase("Voting is open"),
          eta:
            until === undefined
              ? undefined
              : {
                  label: time.about ? "Voting ends in about" : "Voting ends in",
                  due: "Voting ending now",
                  dated: time.about ? "Voting ends around" : "Voting ends",
                  until,
                },
        };
      }
      case 2:
        return {
          detail: phrase("Cancelled on-chain"),
          end: "stopped",
          skipped: true,
        };
      case 3: {
        const snapshot = await optionalRead(
          client.readContract({
            ...read,
            functionName: "proposalSnapshot",
            args,
          }),
        );
        const votes =
          snapshot === undefined
            ? undefined
            : await tally(client, governor, proposal, snapshot);
        const why =
          votes?.quorum === false
            ? phrase(": quorum not reached")
            : votes && !votes.ahead
              ? phrase(": not enough votes for it")
              : "";
        return {
          over: 2,
          detail: phrase("Defeated$why", { why }),
          end: "failed",
        };
      }
      case 4:
        return {
          over: 2,
          detail: phrase("Succeeded. Run `governor:$command` next", {
            command: queues ? "queue" : "execute",
          }),
          end: "done",
        };
      case 5: {
        const eta = await optionalRead(
          client.readContract({ ...read, functionName: "proposalEta", args }),
        );
        if (!eta) return { over: 3, detail: phrase("Queued"), end: "done" };
        const until = await wallTime(client, Number(eta));
        return until <= Date.now() / 1000
          ? {
              over: 4,
              detail: phrase("Ready. Run `governor:execute` next"),
              end: "done",
            }
          : {
              over: 3,
              detail: phrase("Queued"),
              eta: etaFrom("Executable", until),
            };
      }
      case 6:
        return { detail: phrase("Expired"), end: "stopped", skipped: true };
      default:
        return { over: last, detail: phrase("Executed"), end: "done" };
    }
  };
}

/** Reads where a timelock operation stands: its one step is the wait. */
export function operationReader(
  client: PublicClient,
  timelock: Address,
  id: Hex,
): () => Promise<Stage> {
  const operation = sighting();
  return async () => {
    const at = await client.readContract({
      address: timelock,
      abi: timelockAbi,
      functionName: "getTimestamp",
      args: [id],
    });
    if (at === 0n) {
      return operation.gone()
        ? {
            detail: phrase("Cancelled on-chain"),
            end: "stopped",
            skipped: true,
          }
        : { over: 0, detail: phrase("Scheduled") };
    }
    operation.seen();
    if (at === 1n) return { over: 1, detail: phrase("Executed"), end: "done" };
    const until = await wallTime(client, Number(at));
    return until <= Date.now() / 1000
      ? {
          over: 1,
          detail: phrase("Ready. Run `governor:timelock-execute` next"),
          end: "done",
        }
      : {
          over: 0,
          detail: phrase("Scheduled"),
          eta: etaFrom("Executable", until),
        };
  };
}
