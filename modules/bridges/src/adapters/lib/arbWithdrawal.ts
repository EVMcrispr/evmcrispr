import type { Action, Module } from "@evmcrispr/sdk";
import {
  chainLabel,
  clientFor,
  compactAmount,
  ErrorException,
  isNear,
  matchingLogs,
  phrase,
  utcLabel,
} from "@evmcrispr/sdk";
import type { Address, Hex, Log, PublicClient } from "viem";
import {
  concatHex,
  decodeEventLog,
  encodeFunctionData,
  formatEther,
  getAddress,
  hexToBigInt,
  keccak256,
  pad,
  parseAbi,
  toEventSelector,
  toHex,
} from "viem";
import { arbitrum, mainnet } from "viem/chains";
import { ARB_NODE_INTERFACE, ARB_OUTBOX } from "../../addresses";
import { received } from "../../utils/phrases";
import { NotClaimableYet } from "../../utils/wait";
import type { ClaimPlan, SentTransfer, TransferStage } from "../types";

/**
 * Arbitrum L2 → L1 withdrawals, read the way Arbitrum's own bridge reads
 * them (`@arbitrum/sdk`'s `ChildToParentMessageReaderNitro`): a message
 * can be executed on the L1 Outbox once the rollup has confirmed an
 * assertion whose L2 block holds it, that is whose `sendCount` is past the
 * message's position. The proof is then built against that block's send
 * root, and the date of a message still waiting is the confirmation of the
 * first assertion that covers it, or of the next one to be made.
 */

export const ARB_SYS: Address = "0x0000000000000000000000000000000000000064";

const l2ToL1TxAbi = parseAbi([
  "event L2ToL1Tx(address caller, address indexed destination, uint256 indexed hash, uint256 indexed position, uint256 arbBlockNum, uint256 ethBlockNum, uint256 timestamp, uint256 callvalue, bytes data)",
]);

export const L2_TO_L1_TX_TOPIC = toEventSelector(l2ToL1TxAbi[0]);

const nodeInterfaceAbi = parseAbi([
  "function constructOutboxProof(uint64 size, uint64 leaf) view returns (bytes32 send, bytes32 root, bytes32[] proof)",
]);

const outboxAbi = parseAbi([
  "function executeTransaction(bytes32[] proof, uint256 index, address l2Sender, address to, uint256 l2Block, uint256 l1Block, uint256 l2Timestamp, uint256 value, bytes data)",
  "function isSpent(uint256 index) view returns (bool)",
  "function roots(bytes32 sendRoot) view returns (bytes32 l2BlockHash)",
  "function rollup() view returns (address)",
]);

/** The BoLD rollup (Arbitrum One since February 2025). */
const rollupAbi = parseAbi([
  "struct GlobalState { bytes32[2] bytes32Vals; uint64[2] u64Vals; }",
  "struct AssertionState { GlobalState globalState; uint8 machineStatus; bytes32 endHistoryRoot; }",
  "struct ConfigData { bytes32 wasmModuleRoot; uint256 requiredStake; address challengeManager; uint64 confirmPeriodBlocks; uint64 nextInboxPosition; }",
  "struct BeforeStateData { bytes32 prevPrevAssertionHash; bytes32 sequencerBatchAcc; ConfigData configData; }",
  "struct AssertionInputs { BeforeStateData beforeStateData; AssertionState beforeState; AssertionState afterState; }",
  "struct AssertionNode { uint64 firstChildBlock; uint64 secondChildBlock; uint64 createdAtBlock; bool isFirstChild; uint8 status; bytes32 configHash; }",
  "event AssertionCreated(bytes32 indexed assertionHash, bytes32 indexed parentAssertionHash, AssertionInputs assertion, bytes32 afterInboxBatchAcc, uint256 inboxMaxCount, bytes32 wasmModuleRoot, uint256 requiredStake, address challengeManager, uint64 confirmPeriodBlocks)",
  "function latestConfirmed() view returns (bytes32)",
  "function getAssertion(bytes32 assertionHash) view returns (AssertionNode)",
  "function confirmPeriodBlocks() view returns (uint64)",
]);

/** Ethereum's slot time, to turn blocks still to come into a date. */
const L1_BLOCK_SECONDS = 12;
/** The Ethereum blocks `@arbitrum/sdk` adds before an assertion is
 *  confirmed (`ASSERTION_CONFIRMED_PADDING`) and before the next one is
 *  made (`ASSERTION_CREATED_PADDING`). */
const CONFIRMED_PADDING = 20n;
const CREATED_PADDING = 75n;
/** Blocks per `eth_getLogs` call while looking for assertions. */
const LOG_CHUNK = 5_000n;

export interface ArbWithdrawal {
  caller: Address;
  destination: Address;
  /** The leaf of the send tree it is. */
  hash: bigint;
  position: bigint;
  arbBlockNum: bigint;
  ethBlockNum: bigint;
  timestamp: bigint;
  callvalue: bigint;
  data: Hex;
}

/** The withdrawal a transaction on Arbitrum started: ArbSys's `L2ToL1Tx`. */
export function findL2ToL1Tx(logs: Log[]): ArbWithdrawal | undefined {
  const log = logs.find(
    (l) =>
      l.topics?.[0]?.toLowerCase() === L2_TO_L1_TX_TOPIC.toLowerCase() &&
      getAddress(l.address) === ARB_SYS,
  );
  if (!log) return undefined;
  const { args } = decodeEventLog({
    abi: l2ToL1TxAbi,
    data: log.data,
    topics: log.topics as [Hex, ...Hex[]],
  });
  return {
    caller: args.caller,
    destination: args.destination,
    hash: args.hash,
    position: args.position,
    arbBlockNum: args.arbBlockNum,
    ethBlockNum: args.ethBlockNum,
    timestamp: args.timestamp,
    callvalue: args.callvalue,
    data: args.data,
  };
}

const executeOnOutbox = (
  withdrawal: ArbWithdrawal,
  proof: readonly Hex[],
): Action => ({
  to: ARB_OUTBOX,
  data: encodeFunctionData({
    abi: outboxAbi,
    functionName: "executeTransaction",
    args: [
      [...proof],
      withdrawal.position,
      withdrawal.caller,
      withdrawal.destination,
      withdrawal.arbBlockNum,
      withdrawal.ethBlockNum,
      withdrawal.timestamp,
      withdrawal.callvalue,
      withdrawal.data,
    ],
  }),
});

/** Where the outbox keeps `roots`: the send roots the rollup confirmed. */
const OUTBOX_ROOTS_SLOT = 3n;

/**
 * Claims a withdrawal made on a fork, whose send root no assertion holds:
 * the outbox of the fork is told that the root of a tree with it, and
 * nothing else, was confirmed. The rest is the real outbox's.
 */
export function claimUnconfirmed(logs: Log[]): Action[] {
  const withdrawal = findL2ToL1Tx(logs)!;
  const { position } = withdrawal;
  // The outbox takes a proof only as long as the position needs.
  const proof = Array.from({ length: position.toString(2).length }, () =>
    toHex(0, { size: 32 }),
  );
  const root = proof.reduce(
    (node, sibling, i) =>
      keccak256(
        concatHex(
          (position >> BigInt(i)) & 1n ? [sibling, node] : [node, sibling],
        ),
      ),
    keccak256(pad(toHex(withdrawal.hash), { size: 32 })),
  );
  const slot = keccak256(
    concatHex([root, toHex(OUTBOX_ROOTS_SLOT, { size: 32 })]),
  );
  return [
    {
      type: "rpc",
      method: "sim_setStorageAt",
      params: [ARB_OUTBOX, slot, toHex(1, { size: 32 })],
    },
    executeOnOutbox(withdrawal, proof),
  ];
}

/** What an Arbitrum block says about the messages sent up to it. */
interface SendState {
  sendCount: bigint;
  sendRoot: Hex;
}

/** An assertion the rollup made: when, and up to which L2 block. */
interface Assertion {
  createdAtBlock: bigint;
  l2BlockHash: Hex;
}

/** A block of Arbitrum's, with the fields only Arbitrum's RPC gives. */
async function sendState(l2: PublicClient, blockHash: Hex): Promise<SendState> {
  const block = (await l2.request({
    method: "eth_getBlockByHash",
    params: [blockHash, false],
  } as any)) as { sendCount?: Hex; sendRoot?: Hex } | null;
  if (!block?.sendCount || !block.sendRoot) {
    throw new ErrorException(
      `the ${chainLabel(arbitrum.id)} RPC returned no send count for block ${blockHash}`,
    );
  }
  return { sendCount: hexToBigInt(block.sendCount), sendRoot: block.sendRoot };
}

function toAssertion(log: {
  blockNumber: bigint | null;
  args: {
    assertion?: {
      afterState: { globalState: { bytes32Vals: readonly Hex[] } };
    };
  };
}): Assertion {
  return {
    createdAtBlock: log.blockNumber ?? 0n,
    l2BlockHash: log.args.assertion!.afterState.globalState.bytes32Vals[0],
  };
}

/** The assertions the rollup made from `fromBlock` on, oldest first. */
async function assertionsSince(
  l1: PublicClient,
  rollup: Address,
  fromBlock: bigint,
  toBlock: bigint,
): Promise<Assertion[]> {
  const found: Assertion[] = [];
  for (let start = fromBlock; start <= toBlock; start += LOG_CHUNK) {
    const end =
      start + LOG_CHUNK - 1n < toBlock ? start + LOG_CHUNK - 1n : toBlock;
    const logs = await l1.getLogs({
      address: rollup,
      event: rollupAbi.find(
        (x) => x.type === "event" && x.name === "AssertionCreated",
      ) as Extract<(typeof rollupAbi)[number], { name: "AssertionCreated" }>,
      fromBlock: start,
      toBlock: end,
    });
    found.push(...matchingLogs(logs, { address: rollup }).map(toAssertion));
  }
  return found;
}

export type ArbWithdrawalPhase =
  | { kind: "executed" }
  | { kind: "confirmed"; sendCount: bigint; sendRoot: Hex }
  /** `executableAt` is a Unix time, estimated from Ethereum blocks;
   *  `covered` tells whether an assertion already holds the message. */
  | { kind: "unconfirmed"; executableAt?: number; covered: boolean };

/**
 * When a message not confirmed yet can be executed: the confirmation of
 * the first assertion that covers it, or, when none does yet, a full
 * confirmation period after the next one is made.
 */
export function arbExecutableBlock(args: {
  currentBlock: bigint;
  confirmPeriodBlocks: bigint;
  coveringAssertionCreatedAt?: bigint;
}): bigint {
  const { currentBlock, confirmPeriodBlocks, coveringAssertionCreatedAt } =
    args;
  return coveringAssertionCreatedAt !== undefined
    ? coveringAssertionCreatedAt + confirmPeriodBlocks + CONFIRMED_PADDING
    : currentBlock + confirmPeriodBlocks + CREATED_PADDING + CONFIRMED_PADDING;
}

async function readPhase(
  l1: PublicClient,
  l2: PublicClient,
  withdrawal: ArbWithdrawal,
): Promise<ArbWithdrawalPhase> {
  const spent = await l1.readContract({
    address: ARB_OUTBOX,
    abi: outboxAbi,
    functionName: "isSpent",
    args: [withdrawal.position],
  });
  if (spent) return { kind: "executed" };

  const rollup = await l1.readContract({
    address: ARB_OUTBOX,
    abi: outboxAbi,
    functionName: "rollup",
  });
  const latest = await l1.readContract({
    address: rollup,
    abi: rollupAbi,
    functionName: "latestConfirmed",
  });
  const node = await l1.readContract({
    address: rollup,
    abi: rollupAbi,
    functionName: "getAssertion",
    args: [latest],
  });
  const [confirmed] = matchingLogs(
    await l1.getLogs({
      address: rollup,
      event: rollupAbi.find(
        (x) => x.type === "event" && x.name === "AssertionCreated",
      ) as Extract<(typeof rollupAbi)[number], { name: "AssertionCreated" }>,
      args: { assertionHash: latest },
      fromBlock: node.createdAtBlock,
      toBlock: node.createdAtBlock,
    }),
    { address: rollup },
  );
  if (!confirmed) {
    throw new ErrorException(
      `could not find the confirmed ${chainLabel(arbitrum.id)} assertion ${latest} on ${chainLabel(mainnet.id)}`,
    );
  }
  const state = await sendState(l2, toAssertion(confirmed).l2BlockHash);
  if (state.sendCount > withdrawal.position) {
    return { kind: "confirmed", ...state };
  }

  // Not confirmed yet: when it will be, from the assertions made since.
  try {
    const [current, confirmPeriodBlocks] = await Promise.all([
      l1.getBlock(),
      l1.readContract({
        address: rollup,
        abi: rollupAbi,
        functionName: "confirmPeriodBlocks",
      }),
    ]);
    const made = await assertionsSince(
      l1,
      rollup,
      node.createdAtBlock + 1n,
      current.number,
    );
    // The first assertion that covers the message (binary search, as the
    // SDK does: send counts only grow).
    let covering: Assertion | undefined;
    let lo = 0;
    let hi = made.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const { sendCount } = await sendState(l2, made[mid].l2BlockHash);
      if (sendCount > withdrawal.position) {
        covering = made[mid];
        hi = mid - 1;
      } else lo = mid + 1;
    }
    const block = arbExecutableBlock({
      currentBlock: current.number,
      confirmPeriodBlocks: BigInt(confirmPeriodBlocks),
      coveringAssertionCreatedAt: covering?.createdAtBlock,
    });
    return {
      kind: "unconfirmed",
      covered: covering !== undefined,
      executableAt:
        Number(current.timestamp) +
        Number(block - current.number) * L1_BLOCK_SECONDS,
    };
  } catch {
    return { kind: "unconfirmed", covered: false };
  }
}

async function open(module: Module, srcChainId: number, logs: Log[]) {
  if (srcChainId !== arbitrum.id) {
    throw new ErrorException(
      `Arbitrum withdrawals can only be claimed from ${chainLabel(arbitrum.id)}`,
    );
  }
  const withdrawal = findL2ToL1Tx(logs);
  if (!withdrawal) {
    throw new ErrorException(
      "this transaction starts no Arbitrum withdrawal (no L2ToL1Tx event from ArbSys)",
    );
  }
  const l1 = await clientFor(module, mainnet.id);
  const l2 = await clientFor(module, arbitrum.id);
  return { withdrawal, l1, l2, phase: await readPhase(l1, l2, withdrawal) };
}

/** "2.5 ETH" when the withdrawal carries native value. */
const nativeValue = (value: bigint): string | undefined =>
  value > 0n ? `${compactAmount(formatEther(value))} ETH` : undefined;

/** The wait of a withdrawal no confirmed assertion holds yet. */
function confirmationWait(until: number): TransferStage {
  return {
    over: 0,
    detail: phrase("Sent. Waiting for its confirmation on $mainnet", {
      mainnet: chainLabel(mainnet.id),
    }),
    eta: { label: "Claimable in", due: "Claimable any moment", until },
  };
}

export async function arbWithdrawalStage(
  module: Module,
  logs: Log[],
  sent: SentTransfer,
): Promise<TransferStage> {
  const { phase, withdrawal } = await open(module, arbitrum.id, logs);
  const on = chainLabel(mainnet.id);
  if (phase.kind === "executed")
    return {
      over: 2,
      end: "done",
      detail: received({
        ...sent,
        amount: sent.amount ?? nativeValue(withdrawal.callvalue),
      }),
    };
  if (phase.kind === "confirmed")
    return {
      over: 1,
      end: "done",
      detail: phrase("Ready to claim. Run `bridges:claim` on $chain", {
        chain: on,
      }),
    };
  const at = phase.executableAt;
  if (at !== undefined && isNear(at)) return confirmationWait(at);
  return {
    over: 0,
    end: "done",
    detail: phrase("Sent. `bridges:claim` can receive it on $chain $when", {
      chain: on,
      when:
        at === undefined
          ? "once the rollup confirms it"
          : `from around ${utcLabel(at)}`,
    }),
  };
}

export async function buildArbWithdrawalClaim(
  module: Module,
  srcChainId: number,
  logs: Log[],
): Promise<ClaimPlan> {
  const { withdrawal, l1, l2, phase } = await open(module, srcChainId, logs);
  if (phase.kind === "executed") {
    throw new ErrorException("this withdrawal has already been executed");
  }
  if (phase.kind === "unconfirmed") {
    const when =
      phase.executableAt !== undefined
        ? `; it should be executable around ${utcLabel(phase.executableAt)}`
        : "";
    throw new NotClaimableYet(
      `this withdrawal isn't confirmed on ${chainLabel(mainnet.id)} yet${when}. Claim again then, or poll @bridges:status until it reports claimable.`,
      phase.executableAt === undefined
        ? undefined
        : confirmationWait(phase.executableAt),
      nativeValue(withdrawal.callvalue),
    );
  }

  const [, root, proof] = await l2.readContract({
    address: ARB_NODE_INTERFACE,
    abi: nodeInterfaceAbi,
    functionName: "constructOutboxProof",
    args: [phase.sendCount, withdrawal.position],
  });
  // The Outbox knows the roots of confirmed assertions only.
  const known = await l1.readContract({
    address: ARB_OUTBOX,
    abi: outboxAbi,
    functionName: "roots",
    args: [root],
  });
  if (root !== phase.sendRoot || /^0x0*$/.test(known)) {
    throw new ErrorException(
      `the proof built for this withdrawal is against a send root the ${chainLabel(mainnet.id)} Outbox does not know (${root})`,
    );
  }

  return {
    step: { does: "receive it", noun: "claim" },
    before: 2,
    amount: nativeValue(withdrawal.callvalue),
    actions: [executeOnOutbox(withdrawal, proof)],
  };
}

export async function getArbWithdrawalStatus(
  module: Module,
  logs: Log[],
): Promise<"pending" | "claimable" | "done" | "unknown"> {
  if (!findL2ToL1Tx(logs)) return "unknown";
  try {
    const { phase } = await open(module, arbitrum.id, logs);
    if (phase.kind === "executed") return "done";
    return phase.kind === "confirmed" ? "claimable" : "pending";
  } catch {
    return "unknown";
  }
}
