import type { Address, Hex } from "viem";
import { ErrorException } from "../errors";
import type { Module } from "../Module";
import type {
  Action,
  BatchContext,
  BlockExpressionNode,
  NodesInterpreters,
  TransactionAction,
} from "../types";
import { isTransactionAction } from "../types";
import { withSender } from "./sender";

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
  const batchContext: BatchContext = {
    name,
    lines: interpreters.batchContext?.lines,
    hasActions: interpreters.batchContext?.hasActions ?? false,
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
  return actions;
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
