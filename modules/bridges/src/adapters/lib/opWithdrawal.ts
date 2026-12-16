import type { Action, Module } from "@evmcrispr/sdk";
import { chainLabel, clientFor, ErrorException } from "@evmcrispr/sdk";
import type { Address, Hex, PublicClient, TransactionReceipt } from "viem";
import { encodeFunctionData, parseAbi } from "viem";
import { mainnet } from "viem/chains";
import {
  getWithdrawals,
  publicActionsL1,
  publicActionsL2,
} from "viem/op-stack";
import { OP_ROUTES } from "../../addresses";

/**
 * OP Stack L2 → L1 withdrawals: prove, then finalize. The rules differ from
 * chain to chain and change with upgrades (on Ethereum in December 2026: OP
 * Mainnet waits 7 days after a proof and 3.5 days after its game resolves;
 * Base waits 1 day after a proof, and its games resolve 1 to 5 days after
 * they are created). So nothing here assumes a duration: like Base's own
 * withdrawer, the portal is asked whether a proof can be finalized
 * (`checkWithdrawal`), and the dates come from the portal, its anchor
 * state registry and the game each proof points to.
 *
 * viem's op-stack actions find the game to prove against and build the
 * proof, super-root games included.
 */

const portalAbi = parseAbi([
  "struct WithdrawalTransaction { uint256 nonce; address sender; address target; uint256 value; uint256 gasLimit; bytes data; }",
  "struct OutputRootProof { bytes32 version; bytes32 stateRoot; bytes32 messagePasserStorageRoot; bytes32 latestBlockhash; }",
  "function proveWithdrawalTransaction(WithdrawalTransaction tx, uint256 disputeGameIndex, OutputRootProof outputRootProof, bytes[] withdrawalProof)",
  "function finalizeWithdrawalTransactionExternalProof(WithdrawalTransaction tx, address proofSubmitter)",
  "function checkWithdrawal(bytes32 withdrawalHash, address proofSubmitter) view",
  "function finalizedWithdrawals(bytes32 withdrawalHash) view returns (bool)",
  "function numProofSubmitters(bytes32 withdrawalHash) view returns (uint256)",
  "function proofSubmitters(bytes32 withdrawalHash, uint256 index) view returns (address)",
  "function provenWithdrawals(bytes32 withdrawalHash, address proofSubmitter) view returns (address disputeGameProxy, uint64 timestamp)",
  "function proofMaturityDelaySeconds() view returns (uint256)",
  "function anchorStateRegistry() view returns (address)",
  "function disputeGameFactory() view returns (address)",
]);

const registryAbi = parseAbi([
  "function isGameProper(address game) view returns (bool)",
  "function disputeGameFinalityDelaySeconds() view returns (uint256)",
]);

/** What every dispute game has, and what only some have: Base's
 *  `AggregateVerifier` knows when it resolves (`expectedResolution`), a
 *  fault dispute game resolves at the earliest once its clock runs out. */
const gameAbi = parseAbi([
  "function createdAt() view returns (uint64)",
  "function status() view returns (uint8)",
  "function resolvedAt() view returns (uint64)",
  "function expectedResolution() view returns (uint64)",
  "function maxClockDuration() view returns (uint64)",
]);

/** `GameStatus` of the OP Stack's dispute games. */
const CHALLENGER_WINS = 1;

/** One proof of a withdrawal, as the portal and its game hold it. Times
 *  are Unix seconds. */
export interface ProofFacts {
  submitter: Address;
  game: Address;
  provenAt: number;
  gameCreatedAt: number;
  gameStatus: number;
  /** 0 while the game is unresolved. */
  gameResolvedAt: number;
  /** When the game will resolve, for games that say so. */
  gameExpectedResolution?: number;
  /** For games that resolve once their clock runs out. */
  gameMaxClock?: number;
  /** Registered, not blacklisted, not retired. */
  proper: boolean;
  /** The portal's own `checkWithdrawal` passes for this proof now. */
  finalizable: boolean;
}

export interface WithdrawalFacts {
  finalized: boolean;
  proofs: ProofFacts[];
  proofMaturity: number;
  finalityDelay: number;
}

export type WithdrawalPhase =
  | { kind: "finalized" }
  /** Some proof passes the portal's check: finalize with it. */
  | { kind: "ready-to-finalize"; submitter: Address }
  /** Proven, but not finalizable yet. `finalizableAt` is when the
   *  earliest proof can be, at the earliest: undefined when its game does
   *  not say when it resolves. */
  | {
      kind: "waiting-to-finalize";
      provenAt: number;
      maturesAt: number;
      resolvesAt?: number;
      finalizableAt?: number;
    }
  /** No proof, or none that can ever be finalized (its game was
   *  invalidated or lost): it needs proving, again if `reproving`. */
  | { kind: "needs-proof"; reproving: boolean };

/** Whether a proof can still lead to finalization. */
const usable = (p: ProofFacts) => p.proper && p.gameStatus !== CHALLENGER_WINS;

/** When a proof's game claim becomes valid for the portal: resolved, and
 *  the registry's finality delay past. */
function claimValidAt(p: ProofFacts, finalityDelay: number) {
  if (p.gameResolvedAt > 0) return p.gameResolvedAt + finalityDelay;
  const resolves =
    p.gameExpectedResolution ??
    (p.gameMaxClock !== undefined
      ? p.gameCreatedAt + p.gameMaxClock
      : undefined);
  return resolves === undefined ? undefined : resolves + finalityDelay;
}

/**
 * Where a withdrawal stands, from the facts read on Ethereum. The portal
 * decides finalizability; the dates of a proof still waiting are the
 * later of its maturity (strictly more than `proofMaturity` after it was
 * proven) and its game's claim becoming valid.
 */
export function withdrawalPhase(facts: WithdrawalFacts): WithdrawalPhase {
  if (facts.finalized) return { kind: "finalized" };
  const ready = facts.proofs.find((p) => p.finalizable);
  if (ready) return { kind: "ready-to-finalize", submitter: ready.submitter };

  const waiting = facts.proofs.filter(usable).map((p) => {
    const maturesAt = p.provenAt + facts.proofMaturity + 1;
    const resolvesAt = claimValidAt(p, facts.finalityDelay);
    return {
      provenAt: p.provenAt,
      maturesAt,
      resolvesAt,
      finalizableAt:
        resolvesAt === undefined ? undefined : Math.max(maturesAt, resolvesAt),
    };
  });
  if (waiting.length === 0)
    return { kind: "needs-proof", reproving: facts.proofs.length > 0 };
  // The proof that can be finalized first; one with no known date last.
  waiting.sort(
    (a, b) =>
      (a.finalizableAt ?? Number.POSITIVE_INFINITY) -
      (b.finalizableAt ?? Number.POSITIVE_INFINITY),
  );
  return { kind: "waiting-to-finalize", ...waiting[0] };
}

function l1Client(module: Module): Promise<PublicClient> {
  return clientFor(module, mainnet.id);
}

/** "21 Dec 2026, 15:52 UTC". */
export function utcLabel(seconds: number): string {
  const d = new Date(seconds * 1000);
  const month = d.toLocaleString("en-US", { month: "short", timeZone: "UTC" });
  const time = d.toISOString().slice(11, 16);
  return `${d.getUTCDate()} ${month} ${d.getUTCFullYear()}, ${time} UTC`;
}

async function optional<T>(read: Promise<T>): Promise<T | undefined> {
  try {
    return await read;
  } catch {
    return undefined;
  }
}

/** Everything the portal, its registry and the proofs' games say about a
 *  withdrawal, read on Ethereum. */
async function readFacts(
  l1: PublicClient,
  portal: Address,
  withdrawalHash: Hex,
): Promise<WithdrawalFacts> {
  const at = { address: portal, abi: portalAbi } as const;
  const [finalized, count, proofMaturity, registry] = await Promise.all([
    l1.readContract({
      ...at,
      functionName: "finalizedWithdrawals",
      args: [withdrawalHash],
    }),
    l1.readContract({
      ...at,
      functionName: "numProofSubmitters",
      args: [withdrawalHash],
    }),
    l1.readContract({ ...at, functionName: "proofMaturityDelaySeconds" }),
    l1.readContract({ ...at, functionName: "anchorStateRegistry" }),
  ]);
  const finalityDelay = await l1.readContract({
    address: registry,
    abi: registryAbi,
    functionName: "disputeGameFinalityDelaySeconds",
  });
  const submitters = await Promise.all(
    Array.from({ length: Number(count) }, (_, i) =>
      l1.readContract({
        ...at,
        functionName: "proofSubmitters",
        args: [withdrawalHash, BigInt(i)],
      }),
    ),
  );
  const proofs = await Promise.all(
    submitters.map(async (submitter): Promise<ProofFacts> => {
      const [game, provenAt] = await l1.readContract({
        ...at,
        functionName: "provenWithdrawals",
        args: [withdrawalHash, submitter],
      });
      const of = { address: game, abi: gameAbi } as const;
      const [created, status, resolved, expected, clock, proper, check] =
        await Promise.all([
          l1.readContract({ ...of, functionName: "createdAt" }),
          l1.readContract({ ...of, functionName: "status" }),
          l1.readContract({ ...of, functionName: "resolvedAt" }),
          optional(
            l1.readContract({ ...of, functionName: "expectedResolution" }),
          ),
          optional(
            l1.readContract({ ...of, functionName: "maxClockDuration" }),
          ),
          l1.readContract({
            address: registry,
            abi: registryAbi,
            functionName: "isGameProper",
            args: [game],
          }),
          optional(
            l1
              .readContract({
                ...at,
                functionName: "checkWithdrawal",
                args: [withdrawalHash, submitter],
              })
              .then(() => true),
          ),
        ]);
      return {
        submitter,
        game,
        provenAt: Number(provenAt),
        gameCreatedAt: Number(created),
        gameStatus: Number(status),
        gameResolvedAt: Number(resolved),
        // `type(uint64).max` until a game has a proof of its own.
        gameExpectedResolution:
          expected !== undefined && expected < 2n ** 63n
            ? Number(expected)
            : undefined,
        gameMaxClock: clock === undefined ? undefined : Number(clock),
        proper,
        finalizable: check === true,
      };
    }),
  );
  return {
    finalized,
    proofs,
    proofMaturity: Number(proofMaturity),
    finalityDelay: Number(finalityDelay),
  };
}

/** A withdrawal of a transaction on an OP Stack L2, with what is needed to
 *  read and act on it. */
async function openWithdrawal(module: Module, l2ChainId: number, txHash: Hex) {
  const route = OP_ROUTES[l2ChainId];
  if (!route) {
    throw new ErrorException(
      `no OP Stack route registered for ${chainLabel(l2ChainId)}`,
    );
  }
  // Typed: an action the client does not have is then a type error.
  const l2 = (await clientFor(module, l2ChainId)).extend(publicActionsL2());
  const l1Plain = await l1Client(module);
  const l1 = l1Plain.extend(publicActionsL1()) as any;
  const receipt: TransactionReceipt = await l2.getTransactionReceipt({
    hash: txHash,
  });
  // A function of viem's op-stack, not an action of the client.
  const [withdrawal] = getWithdrawals(receipt);
  if (!withdrawal) {
    throw new ErrorException(
      `transaction ${txHash} starts no withdrawal from ${chainLabel(l2ChainId)}`,
    );
  }
  const facts = await readFacts(
    l1Plain,
    route.portal,
    withdrawal.withdrawalHash,
  );
  return { route, l1, l2, receipt, withdrawal, facts };
}

/**
 * Build the next step of an OP withdrawal: prove it when it has no proof
 * that can be finalized, finalize it once the portal says a proof can be.
 * Finalizing uses that proof whoever sent it, so any wallet can finalize.
 */
export async function buildOpWithdrawalClaim(
  module: Module,
  l2ChainId: number,
  txHash: Hex,
): Promise<Action[]> {
  const { route, l1, l2, receipt, withdrawal, facts } = await openWithdrawal(
    module,
    l2ChainId,
    txHash,
  );
  const phase = withdrawalPhase(facts);

  if (phase.kind === "finalized") {
    throw new ErrorException("this withdrawal has already been finalized");
  }
  if (phase.kind === "waiting-to-finalize") {
    const when =
      phase.finalizableAt !== undefined
        ? `it can be finalized from ${utcLabel(phase.finalizableAt)}`
        : `its proof matures on ${utcLabel(phase.maturesAt)}, and its dispute game does not say when it resolves`;
    throw new ErrorException(
      `this withdrawal was proven on ${utcLabel(phase.provenAt)}; ${when}. Claim again then, or poll @bridges:status until it reports claimable.`,
    );
  }
  if (phase.kind === "ready-to-finalize") {
    return [
      {
        to: route.portal,
        data: encodeFunctionData({
          abi: portalAbi,
          functionName: "finalizeWithdrawalTransactionExternalProof",
          args: [withdrawal, phase.submitter],
        }),
      },
    ];
  }

  const targetChain = await opTargetChain(l1, l2.chain, route);
  const status = await l1.getWithdrawalStatus({ receipt, targetChain });
  if (status === "waiting-to-prove") {
    const eta = await optional(
      l1.getTimeToProve({ receipt, targetChain }) as Promise<{
        timestamp?: number;
      }>,
    );
    throw new ErrorException(
      `this withdrawal can't be proven yet: no dispute game on Ethereum covers its block on ${chainLabel(l2ChainId)} yet${eta?.timestamp ? ` (expected around ${utcLabel(Math.ceil(eta.timestamp / 1000))})` : ""}. Claim again then, or poll @bridges:status until it reports claimable.`,
    );
  }
  const { game, withdrawal: w } = await l1.waitToProve({
    receipt,
    targetChain,
  });
  // The game the withdrawal is proven against: viem fills `l2OutputIndex`
  // with its index, and finds the L2 block a super-root game commits to.
  const args = await l2.buildProveWithdrawal({
    chain: undefined,
    game,
    withdrawal: w,
  });
  return [
    {
      to: route.portal,
      data: encodeFunctionData({
        abi: portalAbi,
        functionName: "proveWithdrawalTransaction",
        args: [
          args.withdrawal,
          args.l2OutputIndex,
          args.outputRootProof,
          args.withdrawalProof,
        ],
      }),
    },
  ];
}

export async function getOpWithdrawalStatus(
  module: Module,
  l2ChainId: number,
  txHash: Hex,
): Promise<"pending" | "claimable" | "done" | "unknown"> {
  if (!OP_ROUTES[l2ChainId]) return "unknown";
  try {
    const { route, l1, l2, receipt, facts } = await openWithdrawal(
      module,
      l2ChainId,
      txHash,
    );
    const phase = withdrawalPhase(facts);
    if (phase.kind === "finalized") return "done";
    if (phase.kind === "ready-to-finalize") return "claimable";
    if (phase.kind === "waiting-to-finalize") return "pending";
    // A proof that can no longer count was against a game that existed:
    // a newer one covers the withdrawal too.
    if (phase.reproving) return "claimable";
    const status = await l1.getWithdrawalStatus({
      receipt,
      targetChain: await opTargetChain(l1, l2.chain, route),
    });
    return status === "waiting-to-prove" ? "pending" : "claimable";
  } catch {
    return "unknown";
  }
}

/**
 * The L2 as viem's op-stack actions need it to find a withdrawal's proof on
 * L1. A chain with fault proofs (Base and OP Mainnet) proves against a
 * dispute game, so viem also needs the dispute game factory: it is read from
 * the portal, which names the one it accepts, rather than kept here or taken
 * from viem's chain list (viem's address for OP Mainnet's is a retired one).
 */
export async function opTargetChain(
  l1: Pick<PublicClient, "readContract">,
  l2Chain: object | undefined,
  route: { portal: Address; l1Bridge: Address },
) {
  const factory = await l1.readContract({
    address: route.portal,
    abi: portalAbi,
    functionName: "disputeGameFactory",
  });
  return {
    ...l2Chain,
    contracts: {
      portal: { [mainnet.id]: { address: route.portal } },
      l1StandardBridge: { [mainnet.id]: { address: route.l1Bridge } },
      disputeGameFactory: { [mainnet.id]: { address: factory } },
    },
  };
}
