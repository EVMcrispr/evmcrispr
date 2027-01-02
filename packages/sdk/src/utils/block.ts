import type { Address, Hex } from "viem";
import { ErrorException } from "../errors";
import type { Module } from "../Module";
import { CORE_ADDRESS } from "../onchain/addresses";
import { requireAssertionsCore } from "../onchain/assert";
import type {
  Action,
  BatchContext,
  BlockExpressionNode,
  NodesInterpreters,
  TransactionAction,
} from "../types";
import { isTransactionAction } from "../types";
import { nativeValue } from "./encoders";
import { withSender } from "./sender";
import { assertTransactionFields } from "./transaction-options";

/** Whether what is read in a batch is the state its earlier calls leave. */
const isFollowed = (batch: BatchContext): boolean =>
  !!batch.route && (!batch.outer || isFollowed(batch.outer));

/** What a module keeps what its commands did by, when no read can show it:
 *  a batch whose calls are made in a way that is not known, or the block that
 *  is made into something else. Undefined where a later read sees it. */
export const unseenBy = ({
  batchContext,
  carried,
}: Pick<NodesInterpreters, "batchContext" | "carried">): object | undefined =>
  carried || !batchContext || !isFollowed(batchContext)
    ? (batchContext ?? carried)
    : undefined;

export interface BlockOptions {
  /** The command the block belongs to, as its errors name it. */
  name: string;
  /** The account the block's calls are made from, `@sender` inside it: a
   *  Safe, a DAO, a timelock. Left out, it stays the one around it. */
  sender?: Address;
  /** Runs in the block's scope before its commands. */
  blockInitializer?: () => Promise<void>;
  /** Told the context the block runs in. */
  onContext?: (context: BatchContext) => void;
}

/**
 * The context for a block whose actions take the place of its command where
 * that stands (`connect`): in the batch around it, or sent one by one from the
 * current account. What is read in it shows its earlier actions.
 */
export async function passedOnContext(
  module: Module,
  interpreters: NodesInterpreters,
  name: string,
): Promise<BatchContext> {
  const around = interpreters.batchContext;
  if (around) return { ...around, name };
  const account = await module.getSender().catch(() => undefined);
  return {
    name,
    hasActions: false,
    route:
      account && !interpreters.carried
        ? { chainId: await module.getChainId(), account, calls: [] }
        : undefined,
  };
}

/**
 * Run the block of a command that sends its calls itself (a proposal, a
 * Safe's transaction, a batch), and return them: transactions only.
 *
 * The commands in it are told when a batch around it already holds actions,
 * since what they read cannot show those either.
 */
export async function collectBlock(
  module: Module,
  block: BlockExpressionNode,
  interpreters: NodesInterpreters,
  { name, sender, blockInitializer, onContext }: BlockOptions,
): Promise<TransactionAction[]> {
  const account = sender ?? (await module.getSender().catch(() => undefined));
  const batchContext: BatchContext = {
    name,
    hasActions: interpreters.batchContext?.hasActions ?? false,
    openingOver: interpreters.batchContext?.openingOver,
    outer: interpreters.batchContext,
    // What was carried before it is in no state, so neither is what follows.
    route:
      account && !interpreters.carried
        ? { chainId: await module.getChainId(), account, calls: [] }
        : undefined,
  };
  onContext?.(batchContext);
  const run = () =>
    interpreters.interpretNode(block, { blockInitializer, batchContext });
  const actions: Action[] =
    (await (sender ? withSender(module, sender, run) : run())) ?? [];
  if (!actions.every(isTransactionAction))
    throw new ErrorException(
      `can't use non-transaction actions inside a ${name} command`,
    );
  let from = sender;
  let chainId: number | undefined;
  for (const action of actions) {
    if (action.from !== undefined) {
      from ??= await module.getSender();
      if (action.from.toLowerCase() !== from.toLowerCase())
        throw new ErrorException(
          `action from ${action.from} does not match ${name} sender ${from}`,
        );
    }
    if (action.chainId !== undefined) {
      chainId ??= await module.getChainId();
      if (action.chainId !== chainId)
        throw new ErrorException(`${name} cannot span chains`);
    }
    assertCallOptions(action, name);
  }
  // The carrier encodes these calls as bytes. Check once while the
  // assertions are still identifiable, without executing them early.
  if (
    (interpreters.actionCallback || interpreters.simulation) &&
    actions.some(
      (action) =>
        action.readOnly &&
        action.to?.toLowerCase() === CORE_ADDRESS.toLowerCase(),
    )
  )
    await requireAssertionsCore(await module.getClient());
  return actions;
}

/** A nested call cannot set the envelope of the transaction that carries it. */
export function assertCallOptions(
  action: TransactionAction,
  name: string,
): void {
  assertTransactionFields(action);
  if (typeof action.plannedCall?.value === "bigint")
    nativeValue(action.plannedCall.value);
  for (const key of [
    "gas",
    "nonce",
    "maxFeePerGas",
    "maxPriorityFeePerGas",
    "rpcUrl",
  ] as const)
    if (action[key] !== undefined)
      throw new ErrorException(
        `per-call ${key} is not supported inside a ${name}`,
      );
}

export interface PlainCall {
  to: Address;
  value: bigint;
  data: Hex;
}

/** The actions as the (to, value, data) calls a DAO or a governor makes,
 *  refusing what such a call cannot be. */
export function asCalls(
  actions: readonly TransactionAction[],
  name: string,
): PlainCall[] {
  return actions.map(({ to, value, data, operation }) => {
    if (!to)
      throw new ErrorException(
        `can't deploy contracts inside a ${name} command`,
      );
    if (operation === 1)
      throw new ErrorException(
        `can't use delegatecall actions inside a ${name} command`,
      );
    return { to, value: value ?? 0n, data: data ?? "0x" };
  });
}
