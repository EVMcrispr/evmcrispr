import {
  type BatchContext,
  type OpenCalls,
  ProjectionError,
  type TransactionAction,
} from "@evmcrispr/sdk";
import { projectionFailure } from "@evmcrispr/sdk/host";
import {
  type Address,
  createPublicClient,
  custom,
  type PublicClient,
  type Transport,
} from "viem";
import { blockOf, isUnanswered, reasonOf, unanswered } from "./projection";

interface Call {
  account: Address;
  action: TransactionAction;
}

/** Opens a transaction that `sender` sends to `to`, on a fork of the state the
 *  batch will be sent in. */
type OpenTransaction = (
  chainId: number,
  sender: Address,
  to?: Address,
) => Promise<OpenCalls>;

/** The calls made before what reads inside `batch`, those of the batches
 *  around it first. Undefined when one of them is made in a way that is not
 *  known: what reads there is given the state the chain has. */
function callsBefore(batch: BatchContext, chainId: number): Call[] | undefined {
  const before = batch.outer ? callsBefore(batch.outer, chainId) : [];
  if (!before) return undefined;
  const { route } = batch;
  if (route?.chainId !== chainId) return undefined;
  const { account } = route;
  return [...before, ...route.calls.map((action) => ({ account, action }))];
}

/**
 * What is read inside a batch that is being built: the state its earlier
 * calls leave, in the one transaction that they will all be made in.
 *
 * The transaction is opened on a fork by the first read after a call, and
 * each later call is made in it once. A line that is taken back takes its
 * calls with it. Nothing of it is a transaction of the run, and it is
 * discarded when the batch is complete.
 */
export class OpenBatch {
  readonly #open: OpenTransaction;
  readonly #current: () => BatchContext | undefined;
  readonly #watch: (transport: Transport) => Transport;
  #view?: { chainId: number; calls: OpenCalls };
  #made: Call[] = [];
  /** One request at a time: they share the transaction. */
  #turn: Promise<unknown> = Promise.resolve();

  constructor(input: {
    open: OpenTransaction;
    /** The batch that the line under way is of. */
    current: () => BatchContext | undefined;
    /** Tells the run of a failure, whatever its reader does about it. */
    watch: (transport: Transport) => Transport;
  }) {
    this.#open = input.open;
    this.#current = input.current;
    this.#watch = input.watch;
  }

  #calls(chainId: number): Call[] {
    const batch = this.#current();
    return (batch && callsBefore(batch, chainId)) || [];
  }

  /** What each client given reads through. */
  readonly #behind = new WeakMap<PublicClient, PublicClient>();

  /** The run's own client, when it is given back one that reads a batch. */
  behind(client: PublicClient): PublicClient {
    return this.#behind.get(client) ?? client;
  }

  /** `client` as it reads after the calls so far. */
  client(client: PublicClient): PublicClient {
    const chainId = client.chain?.id;
    if (chainId === undefined || !this.#calls(chainId).length) return client;
    const live = client.request as (args: {
      method: string;
      params?: unknown;
    }) => Promise<unknown>;
    const reader = createPublicClient({
      chain: client.chain,
      cacheTime: 0,
      transport: this.#watch(
        custom(
          {
            request: async (args) => {
              const calls = this.#calls(chainId);
              const at = calls.length ? blockOf(args) : undefined;
              if (
                at === undefined ||
                args.method === "eth_getLogs" ||
                args.method === "eth_getBlockByNumber" ||
                // By its number when the whole of a read is to be of a block.
                (at !== "current" &&
                  at < Number(await live({ method: "eth_blockNumber" })))
              )
                return live(args);
              return this.#inTurn(() => this.#read(chainId, calls, args));
            },
          },
          { retryCount: 0 },
        ),
      ),
    }) as PublicClient;
    this.#behind.set(reader, client);
    return reader;
  }

  #inTurn<T>(run: () => Promise<T>): Promise<T> {
    const mine = this.#turn.then(run, run);
    this.#turn = mine.catch(() => {});
    return mine;
  }

  async #read(
    chainId: number,
    calls: Call[],
    args: { method: string; params?: unknown },
  ): Promise<unknown> {
    if (isUnanswered(args.method)) throw unanswered(args.method, chainId);
    return (await this.#after(chainId, calls)).request(args);
  }

  /** The transaction once exactly `calls` were made in it. */
  async #after(chainId: number, calls: Call[]): Promise<OpenCalls> {
    if (this.#view?.calls.over || this.#view?.chainId !== chainId)
      await this.#end();
    if (!this.#view) {
      const [{ account, action }] = calls;
      this.#view = {
        chainId,
        calls: await this.#open(chainId, account, action.to),
      };
    }
    const { calls: view } = this.#view;
    let same = 0;
    while (
      same < this.#made.length &&
      this.#made[same].action === calls[same]?.action &&
      this.#made[same].account === calls[same]?.account
    )
      same++;
    if (same < this.#made.length) {
      await view.undo(this.#made.length - same);
      this.#made.length = same;
    }
    for (const call of calls.slice(same)) {
      try {
        await view.call(call.account, call.action);
      } catch (error) {
        if (projectionFailure(error)) throw error;
        throw new ProjectionError(
          `a call before it in the batch fails when it is made on a fork: ${reasonOf(error)}`,
          { reason: "failed-action", chainId },
          call.action,
        );
      }
      this.#made.push(call);
    }
    return view;
  }

  async #end(): Promise<void> {
    const view = this.#view;
    this.#view = undefined;
    this.#made = [];
    if (view && !view.calls.over) await view.calls.close();
  }

  /** The batch is complete, or given up. */
  async close(): Promise<void> {
    if (this.#view) await this.#inTurn(() => this.#end());
  }
}
