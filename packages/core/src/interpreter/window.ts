import { ErrorException } from "@evmcrispr/sdk";
import type { Transport } from "viem";

import type { ReadBlock } from "./origins";

/**
 * One block for all the known reads made for a transaction (rules W1 to W6).
 *
 * The first read of a chain opens a window at its latest block, and every
 * other read asks for that same block, by its hash, until the window closes:
 * when an action is sent on the chain, or when the script waits. So two
 * values that go into one transaction never come from two different states.
 *
 * It works on the transport, below everything that reads: a call in the
 * script, a helper and a command agree without knowing of each other.
 */

type Request = (args: { method: string; params?: unknown }) => Promise<any>;

interface Block extends ReadBlock {
  raw: Record<string, unknown>;
}

/** Where the methods that read a state take their block. */
const BLOCK_PARAM: Record<string, number> = {
  eth_call: 1,
  eth_getBalance: 1,
  eth_getCode: 1,
  eth_getProof: 2,
  eth_getStorageAt: 2,
  eth_getTransactionCount: 1,
};

const RETRY_MS = 300;
/** A node may be one block behind the one that named the block. */
const RETRIES = 4;

const messageOf = (error: unknown): string => {
  const { message = "", details = "" } = (error ?? {}) as {
    message?: string;
    details?: string;
  };
  return `${message} ${details}`;
};

/** The node does not have the block, or not any more. */
const isUnknownBlock = (error: unknown): boolean =>
  !/revert/i.test(messageOf(error)) &&
  /unknown block|header not found|block (?:hash )?not found|could not find block|block .* not found/i.test(
    messageOf(error),
  );

/** The node knows the block, but it no longer belongs to the chain. */
const isNonCanonical = (error: unknown): boolean => {
  const message = messageOf(error);
  return (
    !/revert/i.test(message) &&
    /not (?:currently |in the |on the )?canonical|non[- ]?canonical/i.test(
      message,
    )
  );
};

/** The node takes no `{ blockHash, requireCanonical }` (EIP-1898). */
const isUnsupported = (error: unknown): boolean =>
  (error as { code?: number })?.code === -32602 ||
  /invalid (?:argument|param)|unmarshal|deserialize|did not match any variant/i.test(
    messageOf(error),
  );

const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A transport that tells `seen` of every failure, whatever the code that
 *  reads through it does about it. */
export function failuresTo(
  seen: (error: unknown) => void,
  inner: Transport,
): Transport {
  return ((options) => {
    const built = inner(options);
    const request = built.request as Request;
    return {
      ...built,
      request: async (args: { method: string; params?: unknown }) => {
        try {
          return await request(args);
        } catch (error) {
          seen(error);
          throw error;
        }
      },
    };
  }) as Transport;
}

export class ReadWindow {
  readonly #open = new Map<number, Promise<Block>>();
  /** The block of the last transaction sent on each chain. */
  readonly #sentIn = new Map<number, bigint>();
  /** Chains whose node names a block by its number only. */
  readonly #byNumber = new Set<number>();
  readonly #retryMs: number;
  readonly #onRead?: (block: ReadBlock) => void;

  constructor(
    options: {
      retryMs?: number;
      onRead?: (block: ReadBlock) => void;
    } = {},
  ) {
    this.#retryMs = options.retryMs ?? RETRY_MS;
    this.#onRead = options.onRead;
  }

  /** A separate script starts without any of its predecessor's reads or sends. */
  reset(): void {
    this.#open.clear();
    this.#sentIn.clear();
  }

  /** The block of the script's last transaction on a chain. */
  sentIn(chainId: number): bigint | undefined {
    return this.#sentIn.get(chainId);
  }

  /** The next read of the chain opens a new window, at a block that is not
   *  older than `sentIn`. */
  close(chainId: number, sentIn?: bigint): void {
    this.#open.delete(chainId);
    if (sentIn !== undefined && sentIn > (this.#sentIn.get(chainId) ?? 0n))
      this.#sentIn.set(chainId, sentIn);
  }

  /** Close the windows of every chain, but of `except`. */
  closeAll(except?: number): void {
    for (const chainId of [...this.#open.keys()])
      if (chainId !== except) this.close(chainId);
  }

  transport(chainId: number, inner: Transport): Transport {
    return ((options) => {
      const built = inner(options);
      const request = built.request as Request;
      return {
        ...built,
        request: (args: { method: string; params?: unknown }) =>
          this.#request(chainId, request, args),
      };
    }) as Transport;
  }

  async #request(
    chainId: number,
    request: Request,
    args: { method: string; params?: unknown },
  ): Promise<unknown> {
    const params = Array.isArray(args.params) ? args.params : [];
    if (args.method === "eth_getBlockByNumber") {
      if (params[0] !== "latest") return request(args);
      const block = await this.#block(chainId, request);
      if (!params[1]) return block.raw;
      const at = `0x${block.number.toString(16)}`;
      const full = await this.#known(block, () =>
        request({ ...args, params: [at, true] }),
      );
      if (full?.hash !== block.hash) throw this.#gone(block);
      return full;
    }
    const at = BLOCK_PARAM[args.method];
    if (at === undefined || (params[at] ?? "latest") !== "latest")
      return request(args);

    const block = await this.#block(chainId, request);
    const asking = (named: unknown) => {
      const next = [...params];
      next[at] = named;
      return this.#known(block, () => request({ ...args, params: next }));
    };
    const byNumber = async () => {
      const result = await asking(`0x${block.number.toString(16)}`);
      // The number may name another block by now.
      const { hash } = await this.#read(chainId, request, block.number);
      if (hash !== block.hash) throw this.#gone(block);
      return result;
    };
    if (this.#byNumber.has(chainId)) return byNumber();
    try {
      return await asking({ blockHash: block.hash, requireCanonical: true });
    } catch (error) {
      if (isNonCanonical(error)) throw this.#gone(block);
      if (!isUnsupported(error)) throw error;
      const result = await byNumber();
      this.#byNumber.add(chainId);
      return result;
    }
  }

  async #block(chainId: number, request: Request): Promise<Block> {
    const block = await this.#opened(chainId, request);
    this.#onRead?.(block);
    return block;
  }

  #opened(chainId: number, request: Request): Promise<Block> {
    const known = this.#open.get(chainId);
    if (known) return known;
    const opening = this.#latest(chainId, request);
    this.#open.set(chainId, opening);
    // One that could not be opened is tried again by the next read.
    opening.catch(() => {
      if (this.#open.get(chainId) === opening) this.#open.delete(chainId);
    });
    return opening;
  }

  async #latest(chainId: number, request: Request): Promise<Block> {
    const atLeast = this.#sentIn.get(chainId) ?? 0n;
    for (let tries = 0; ; tries++) {
      const block = await this.#read(chainId, request);
      if (block.number >= atLeast) return block;
      if (tries === RETRIES)
        throw new ErrorException(
          `the node of chain ${chainId} is at block ${block.number}, before the script's last transaction (block ${atLeast})`,
        );
      await later(this.#retryMs * 2 ** tries);
    }
  }

  async #read(
    chainId: number,
    request: Request,
    number?: bigint,
  ): Promise<Block> {
    const raw = await request({
      method: "eth_getBlockByNumber",
      params: [
        number === undefined ? "latest" : `0x${number.toString(16)}`,
        false,
      ],
    });
    if (!raw?.hash) throw new ErrorException("the node gave no block to read");
    return {
      chainId,
      number: BigInt(raw.number),
      hash: raw.hash,
      timestamp: BigInt(raw.timestamp ?? 0),
      raw,
    };
  }

  /** A read of a block the node may not have yet. */
  async #known<T>(block: Block, read: () => Promise<T>): Promise<T> {
    for (let tries = 0; ; tries++) {
      try {
        return await read();
      } catch (error) {
        if (!isUnknownBlock(error)) throw error;
        if (tries === RETRIES) throw this.#gone(block);
        await later(this.#retryMs * 2 ** tries);
      }
    }
  }

  #gone(block: Block): ErrorException {
    return new ErrorException(
      `the node does not answer for block ${block.number} any more, which the other values were read from: run the script again`,
    );
  }
}
