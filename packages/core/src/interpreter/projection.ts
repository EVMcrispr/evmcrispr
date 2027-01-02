import {
  type Action,
  isRpcAction,
  isTerminalAction,
  isTransactionAction,
  isWalletAction,
  type OpenCalls,
  type PreparedAction,
  type PreparedActions,
  ProjectionError,
} from "@evmcrispr/sdk";
import { projectionFailure } from "@evmcrispr/sdk/host";
import type { Address, Transport } from "viem";

type Args = { method: string; params?: unknown };
type Request = (args: Args) => Promise<unknown>;

/** A private simulation that the prepared actions are run in. */
export interface ProjectionFork {
  execute(step: PreparedAction): Promise<unknown>;
  read(chainId: number, args: Args): Promise<unknown>;
  openCalls(chainId: number, sender: Address, to?: Address): Promise<OpenCalls>;
  close(): Promise<unknown>;
}

/** Where the methods answered from a state take their block. */
const BLOCK_PARAM: Record<string, number> = {
  eth_call: 1,
  eth_estimateGas: 1,
  eth_getBalance: 1,
  eth_getBlockByNumber: 0,
  eth_getCode: 1,
  eth_getLogs: 0,
  eth_getStorageAt: 2,
  eth_getTransactionCount: 1,
};

/** They read the state too, and no fork made here answers them: it would ask
 *  the chain, which has none of what was prepared. */
const UNANSWERED: Record<string, number> = {
  debug_traceCall: 1,
  eth_createAccessList: 1,
  eth_getProof: 2,
  eth_simulateV1: 1,
};

/** The methods that read a state no fork made here can be asked of. */
export const isUnanswered = (method: string) => method in UNANSWERED;

/** The block a request reads the state of: the current one, one by its
 *  number, or none of those. */
export function blockOf({
  method,
  params: given,
}: Args): "current" | number | undefined {
  const params = Array.isArray(given) ? given : [];
  const place = BLOCK_PARAM[method] ?? UNANSWERED[method];
  if (place === undefined) return undefined;
  const block =
    method === "eth_getLogs"
      ? params[0]?.blockHash
        ? "earliest"
        : params[0]?.toBlock
      : params[place];
  if (isCurrent(block)) return "current";
  return typeof block === "string" && /^0x[0-9a-f]+$/i.test(block)
    ? Number(block)
    : undefined;
}

const isCurrent = (block: unknown) =>
  block === undefined ||
  block === null ||
  block === "latest" ||
  block === "pending";

/** What a later read can see of it: a check changes nothing, and a change of
 *  chain is the script's own. */
const leavesSomething = (action: Action): boolean =>
  isTerminalAction(action)
    ? action.command === "wait"
    : !(isTransactionAction(action) && action.readOnly);

/**
 * The state that the actions of a run leave, when nothing sends them: a read
 * made after one is answered by a fork where those before it have run.
 *
 * The fork starts with the first such read. It runs each action once, in
 * order, and never a command again. A script that asks nothing of what it
 * changed starts none.
 */
export class Projection implements PreparedActions {
  readonly steps: PreparedAction[] = [];
  readonly #changed = new Set<number>();
  readonly #open: () => Promise<ProjectionFork>;
  readonly #base: (chainId: number) => Promise<number>;
  #fork?: Promise<ProjectionFork>;
  #ran = 0;
  #failure?: ProjectionError;
  /** One request at a time: they share the fork and its progress. */
  #turn: Promise<unknown> = Promise.resolve();

  constructor(input: {
    open: () => Promise<ProjectionFork>;
    /** The block that the script reads a chain at. */
    base: (chainId: number) => Promise<number>;
  }) {
    this.#open = input.open;
    this.#base = input.base;
  }

  /** A complete action, as its command gives it. */
  add(action: Action, chainId: number, account?: Address): void {
    if (isWalletAction(action)) return;
    if (isTerminalAction(action) && action.command !== "wait") return;
    const on = "chainId" in action && action.chainId ? action.chainId : chainId;
    this.steps.push({ action, chainId: on, account });
    if (leavesSomething(action) || isRpcAction(action)) this.#changed.add(on);
  }

  covers(chainId: number): boolean {
    return this.#changed.has(chainId);
  }

  base(chainId: number): Promise<number> {
    return this.#base(chainId);
  }

  async close(): Promise<void> {
    const fork = await this.#fork?.catch(() => undefined);
    await fork?.close();
  }

  transport(chainId: number, inner: Transport): Transport {
    return ((options) => {
      const built = inner(options);
      const live = built.request as Request;
      return {
        ...built,
        request: async (args: Args) =>
          this.covers(chainId) && (await this.#isOfFork(chainId, args))
            ? this.#inTurn(() => this.#read(chainId, args))
            : live(args),
      };
    }) as Transport;
  }

  /** Blocks after the one the fork starts from are its own. */
  async #isOfFork(chainId: number, args: Args): Promise<boolean> {
    if (args.method === "eth_blockNumber") return true;
    const at = blockOf(args);
    if (at === "current") return true;
    return at !== undefined && at > (await this.#base(chainId));
  }

  /** A transaction after the prepared actions, to look inside. */
  openCalls(
    chainId: number,
    sender: Address,
    to?: Address,
  ): Promise<OpenCalls> {
    return this.#inTurn(async () =>
      (await this.#upToDate(chainId)).openCalls(chainId, sender, to),
    );
  }

  #inTurn<T>(run: () => Promise<T>): Promise<T> {
    const mine = this.#turn.then(run, run);
    this.#turn = mine.catch(() => {});
    return mine;
  }

  async #read(chainId: number, args: Args): Promise<unknown> {
    if (args.method in UNANSWERED) throw unanswered(args.method, chainId);
    return (await this.#upToDate(chainId)).read(chainId, args);
  }

  /** The fork once every action so far has run in it. */
  async #upToDate(chainId: number): Promise<ProjectionFork> {
    if (this.#failure) throw this.#failure;
    const fork = await this.#started(chainId);
    while (this.#ran < this.steps.length) {
      const step = this.steps[this.#ran];
      try {
        await fork.execute(step);
      } catch (error) {
        throw this.#failed(error, step);
      }
      this.#ran++;
    }
    return fork;
  }

  async #started(chainId: number): Promise<ProjectionFork> {
    this.#fork ??= this.#open();
    try {
      return await this.#fork;
    } catch (error) {
      this.#failure = new ProjectionError(
        `no fork to run the prepared transactions on: ${reasonOf(error)}`,
        { reason: "missing-backend", backend: "revm", chainId },
      );
      throw this.#failure;
    }
  }

  #failed(error: unknown, { action, chainId }: PreparedAction) {
    this.#failure = preparedFailure(error, action, chainId);
    return this.#failure;
  }
}

/** No fork made here can be asked that of a state. */
export const unanswered = (method: string, chainId: number) =>
  new ProjectionError(
    `the fork of the prepared transactions cannot answer ${method}`,
    {
      reason: "missing-capability",
      operation: method,
      backend: "revm",
      chainId,
    },
  );

export const reasonOf = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(/\.$/, "");

const preparedFailure = (error: unknown, action: Action, chainId: number) => {
  const known = projectionFailure(error);
  if (known) {
    const { message, ...details } = known.diagnostic;
    return new ProjectionError(message, { chainId, ...details }, action);
  }
  return new ProjectionError(
    `a transaction this depends on fails when it is run on a fork: ${reasonOf(error)}`,
    { reason: "failed-action", backend: "revm", chainId },
    action,
  );
};
