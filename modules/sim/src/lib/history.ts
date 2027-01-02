import {
  chainLabel,
  ErrorException,
  RevertError,
  resolveChain,
  type TransactionAction,
} from "@evmcrispr/sdk";
import {
  type Address,
  formatEther,
  type Hex,
  keccak256,
  numberToHex,
  toHex,
} from "viem";
import { type ForkBlock, rpcFetch, type SyntheticReceipt } from "./backend";

/** The height and time of a block. */
export interface Header {
  number: bigint;
  timestamp: bigint;
}

/** A transaction that ran, as its backend tells it: the history adds where
 *  in the chain it is. */
export interface Executed {
  action: TransactionAction;
  from: Address;
  nonce: bigint;
  gasLimit: bigint;
  receipt: Omit<
    SyntheticReceipt,
    "blockNumber" | "blockHash" | "transactionIndex" | "from"
  >;
}

interface Block extends Header {
  hash: Hex;
  parentHash: Hex;
  transactions: Hex[];
  gasUsed: bigint;
}

interface Transaction {
  tx: Record<string, unknown>;
  receipt: Record<string, unknown> & { logs: Log[] };
}

interface Log {
  address: Hex;
  topics: Hex[];
  [field: string]: unknown;
}

const SECOND = 1000n;

/** Milliseconds between two blocks: what viem knows of the chain, or a
 *  second. */
export const intervalOf = (blockTime: number | undefined): bigint =>
  blockTime !== undefined && Number.isFinite(blockTime) && blockTime > 0
    ? BigInt(Math.max(1, Math.round(blockTime)))
    : SECOND;

/** A transaction that is in a block and failed. */
export class IncludedRevert extends RevertError {
  constructor(
    message: string,
    data: Hex | undefined,
    readonly receipt: SyntheticReceipt,
  ) {
    super(message, data, receipt.blockNumber);
  }
}

/** Refuses a transaction as a node does before it puts it in a block: one
 *  that is not its sender's next, or that sends more than the sender has. */
export function checkSender(
  chainId: number,
  from: Address,
  { nonce, value = 0n }: Pick<TransactionAction, "nonce" | "value">,
  has: { nonce?: bigint; balance?: bigint },
): void {
  if (
    nonce !== undefined &&
    has.nonce !== undefined &&
    BigInt(nonce) !== has.nonce
  )
    throw new ErrorException(
      `The next nonce of ${from} on ${chainLabel(chainId)} is ${has.nonce}, and the transaction has ${nonce}`,
    );
  if (has.balance !== undefined && has.balance < value) {
    const symbol = resolveChain(chainId)?.nativeCurrency.symbol ?? "ETH";
    // Whole, since the two can differ by a wei.
    const amount = (wei: bigint) => `${formatEther(wei)} ${symbol}`;
    throw new ErrorException(
      `${from} has ${amount(has.balance)} on ${chainLabel(chainId)}, and the transaction sends ${amount(value)}`,
    );
  }
}

/**
 * The chain a fork shows: the real one up to the pinned block, then the
 * blocks made here. Each ordinary transaction has a block of its own. What
 * was mined on the real chain after the pin is not part of it, whatever its
 * height or hash.
 *
 * `increasing` is for an engine that takes no two blocks of the same time:
 * its blocks are a second apart at least.
 */
export function forkHistory(
  base: ForkBlock,
  {
    url,
    chainId,
    blockTime,
    signal,
    increasing = false,
  }: {
    url: string;
    chainId: number;
    blockTime?: number;
    signal?: AbortSignal;
    increasing?: boolean;
  },
) {
  const asked = intervalOf(blockTime);
  const interval = increasing && asked < SECOND ? SECOND : asked;
  let blocks: Block[] = [];
  let transactions = new Map<Hex, Transaction>();
  /** The clock, in milliseconds: a block shows its whole seconds. */
  let clock = base.timestamp * SECOND;
  const upstream = (method: string, params: unknown[]) =>
    rpcFetch(url, method, params, signal);

  const head = (): Header => blocks.at(-1) ?? base;

  function seal(
    { number, timestamp }: Header,
    hashes: Hex[] = [],
    gasUsed = 0n,
  ): Block {
    const parentHash =
      blocks.at(-1)?.hash ??
      (base.header.hash as Hex | undefined) ??
      numberToHex(base.number, { size: 32 });
    const hash = keccak256(
      toHex(
        JSON.stringify([
          chainId,
          parentHash,
          String(number),
          String(timestamp),
          hashes,
        ]),
      ),
    );
    const block: Block = {
      number,
      timestamp,
      hash,
      parentHash,
      transactions: hashes,
      gasUsed,
    };
    blocks.push(block);
    return block;
  }

  /** The block the next transaction is in. Asking moves nothing. */
  const next = (): Header => ({
    number: head().number + 1n,
    timestamp: (clock + interval) / SECOND,
  });

  /** Puts transactions in the next block, in their order, and gives their
   *  receipts. */
  function include(executed: Executed[]): SyntheticReceipt[] {
    const at = next();
    clock += interval;
    const gas = executed.map(({ receipt }) => receipt.gasUsed ?? 0n);
    const block = seal(
      at,
      executed.map(({ receipt }) => receipt.transactionHash),
      gas.reduce((sum, used) => sum + used, 0n),
    );
    const where = {
      blockHash: block.hash,
      blockNumber: numberToHex(block.number),
    };
    let cumulative = 0n;
    let logIndex = 0;
    return executed.map(({ action, from, nonce, gasLimit, receipt }, i) => {
      cumulative += gas[i];
      const hash = receipt.transactionHash;
      const price = receipt.effectiveGasPrice ?? 0n;
      const fees =
        action.maxFeePerGas !== undefined ||
        action.maxPriorityFeePerGas !== undefined;
      const place = { ...where, transactionIndex: numberToHex(i) };
      const party = {
        from: from.toLowerCase(),
        to: action.to?.toLowerCase() ?? null,
        type: fees ? "0x2" : "0x0",
      };
      const first = logIndex;
      logIndex += receipt.logs.length;
      transactions.set(hash, {
        tx: {
          ...place,
          ...party,
          hash,
          nonce: numberToHex(nonce),
          gas: numberToHex(gasLimit),
          gasPrice: numberToHex(price),
          ...(fees && {
            maxFeePerGas: numberToHex(action.maxFeePerGas ?? price),
            maxPriorityFeePerGas: numberToHex(
              action.maxPriorityFeePerGas ?? 0n,
            ),
          }),
          value: numberToHex(action.value ?? 0n),
          input: action.data ?? "0x",
          chainId: numberToHex(chainId),
          v: "0x0",
          r: "0x0",
          s: "0x0",
        },
        receipt: {
          ...place,
          ...party,
          transactionHash: hash,
          status: receipt.status === "success" ? "0x1" : "0x0",
          contractAddress: receipt.contractAddress ?? null,
          gasUsed: numberToHex(gas[i]),
          cumulativeGasUsed: numberToHex(cumulative),
          effectiveGasPrice: numberToHex(price),
          logsBloom: numberToHex(0, { size: 256 }),
          logs: receipt.logs.map(({ address, topics, data }, n) => ({
            ...place,
            address,
            topics,
            data,
            transactionHash: hash,
            logIndex: numberToHex(first + n),
            removed: false,
          })),
        },
      });
      return {
        ...receipt,
        blockNumber: block.number,
        blockHash: block.hash,
        transactionIndex: i,
        from,
        logs: receipt.logs.map((log, n) => ({ ...log, logIndex: first + n })),
      };
    });
  }

  /** Blocks without transactions. Time is the wait's that came before. */
  function mine(count: bigint): void {
    for (let i = 0n; i < count; i++) {
      const last = head();
      if (increasing && clock / SECOND <= last.timestamp)
        clock = (last.timestamp + 1n) * SECOND;
      seal({ number: last.number + 1n, timestamp: clock / SECOND });
    }
  }

  const show = (block: Block, full: unknown) => {
    const {
      miner,
      mixHash,
      gasLimit,
      baseFeePerGas,
      excessBlobGas,
      slotNumber,
    } = base.header;
    return {
      number: numberToHex(block.number),
      timestamp: numberToHex(block.timestamp),
      hash: block.hash,
      parentHash: block.parentHash,
      miner,
      mixHash,
      gasLimit,
      baseFeePerGas,
      excessBlobGas,
      slotNumber,
      difficulty: "0x0",
      size: "0x0",
      uncles: [],
      gasUsed: numberToHex(block.gasUsed),
      transactions: full
        ? block.transactions.map((hash) => transactions.get(hash)!.tx)
        : block.transactions,
    };
  };

  /** What a block tag means here. `safe` and `finalized` are not past the
   *  pin: nothing made here is final. */
  const heightOf = (tag: unknown): bigint =>
    tag === undefined || tag === null || tag === "latest" || tag === "pending"
      ? head().number
      : tag === "earliest"
        ? 0n
        : tag === "safe" || tag === "finalized"
          ? base.number
          : BigInt(String(tag));
  const made = (number: bigint): Block | undefined =>
    blocks[Number(number - base.number) - 1];
  const madeAs = (hash: unknown): Block | undefined =>
    blocks.find((b) => b.hash === String(hash).toLowerCase());
  /** Something of the real chain, when it was there at the pin. */
  const before = (found: any, number: unknown = found?.blockNumber) =>
    found && number != null && BigInt(number as string) <= base.number
      ? found
      : null;

  async function blockAt(tag: unknown, full: unknown) {
    if (tag === "safe" || tag === "finalized") {
      const block = await upstream("eth_getBlockByNumber", [tag, full]);
      return before(block, block?.number);
    }
    const number = heightOf(tag);
    if (number > base.number) {
      const block = made(number);
      return block ? show(block, full) : null;
    }
    return number === base.number && !full
      ? structuredClone(base.header)
      : upstream("eth_getBlockByNumber", [numberToHex(number), !!full]);
  }

  async function blockOf(hash: unknown, full: unknown) {
    const block = madeAs(hash);
    if (block) return show(block, full);
    const found = await upstream("eth_getBlockByHash", [hash, !!full]);
    return before(found, found?.number);
  }

  interface Filter {
    address?: Hex | Hex[];
    topics?: (Hex | Hex[] | null)[];
    fromBlock?: unknown;
    toBlock?: unknown;
    blockHash?: Hex;
  }

  async function logs(filter: Filter): Promise<unknown[]> {
    const is = (asked: Hex | Hex[] | null | undefined, value?: Hex) =>
      asked == null ||
      [asked].flat().some((a) => a.toLowerCase() === value?.toLowerCase());
    const matching = (within: Block[]) =>
      within
        .flatMap((b) => b.transactions)
        .flatMap((hash) => transactions.get(hash)!.receipt.logs)
        .filter(
          (log) =>
            is(filter.address, log.address) &&
            (filter.topics ?? []).every(
              (topic, i) =>
                topic === null ||
                (i < log.topics.length && is(topic, log.topics[i])),
            ),
        );
    if (filter.blockHash) {
      const block = madeAs(filter.blockHash);
      if (block) return matching([block]);
      if (!(await blockOf(filter.blockHash, false)))
        throw new ErrorException("The fork has no such block");
      return upstream("eth_getLogs", [filter]);
    }
    const [from, to] = [heightOf(filter.fromBlock), heightOf(filter.toBlock)];
    const old =
      from <= base.number && from <= to
        ? await upstream("eth_getLogs", [
            {
              ...filter,
              fromBlock: numberToHex(from),
              toBlock: numberToHex(to < base.number ? to : base.number),
            },
          ])
        : [];
    return [
      ...old,
      ...matching(blocks.filter((b) => b.number >= from && b.number <= to)),
    ];
  }

  const receiptsOf = (block: Block) =>
    block.transactions.map((hash) => transactions.get(hash)!.receipt);
  const nth = (block: { transactions: unknown[] } | null, index: unknown) =>
    block?.transactions[Number(index)] ?? null;

  /** Answers what is asked of the chain's history, or gives undefined for
   *  another method. */
  function read(method: string, params: any[]): Promise<unknown> | undefined {
    const [first, second] = params;
    const mined = transactions.get(String(first).toLowerCase() as Hex);
    switch (method) {
      case "eth_blockNumber":
        return Promise.resolve(numberToHex(head().number));
      case "eth_getBlockByNumber":
        return blockAt(first, second);
      case "eth_getBlockByHash":
        return blockOf(first, second);
      case "eth_getTransactionByHash":
        return mined
          ? Promise.resolve(mined.tx)
          : upstream(method, params).then((tx) => before(tx));
      case "eth_getTransactionReceipt":
        return mined
          ? Promise.resolve(mined.receipt)
          : upstream(method, params).then((receipt) => before(receipt));
      case "eth_getTransactionByBlockNumberAndIndex":
        return blockAt(first, true).then((block) => nth(block, second));
      case "eth_getTransactionByBlockHashAndIndex":
        return blockOf(first, true).then((block) => nth(block, second));
      case "eth_getBlockReceipts": {
        const block =
          String(first).length === 66 ? madeAs(first) : made(heightOf(first));
        if (block) return Promise.resolve(receiptsOf(block));
        return upstream(method, params).then((receipts) =>
          receipts?.length && !before(receipts[0]) ? null : receipts,
        );
      }
      case "eth_getLogs":
        return logs(first ?? {});
      default:
        return undefined;
    }
  }

  return {
    get head(): Header {
      return head();
    },
    /** Whether the chain's blocks are closer than the engine can show. */
    slowed: interval !== asked,
    next,
    include,
    mine,
    /** Moves the clock, for the blocks after this one. */
    advance(seconds: bigint) {
      clock += seconds * SECOND;
    },
    /** The time it is, which the next mined block shows. */
    get now(): bigint {
      return clock / SECOND;
    },
    hashOf: (number: bigint): Hex | undefined => made(number)?.hash,
    read,
    /** Returns what brings the history back to where it is. */
    snapshot() {
      const saved = { blocks: [...blocks], transactions, clock };
      transactions = new Map(transactions);
      return () => {
        ({ blocks, transactions, clock } = saved);
      };
    },
  };
}
