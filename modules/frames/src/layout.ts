import {
  type Action,
  asNum,
  type BatchedAction,
  ErrorException,
  Num,
  type TransactionAction,
} from "@evmcrispr/sdk";
import type { Address } from "viem";
import type { FrameSpec } from "./frame-action";
import { defaultCalls } from "./marks";

const DEFAULT_STATE_GAS = 200_000n;

/** Gas limits and fee caps must be whole numbers, zero or more. */
export function gasOption(
  value: unknown,
  option: string,
  quantity = "a gas limit",
): bigint {
  const n = asNum(value);
  if (!n?.isInteger() || n.lt(Num(0)))
    throw new ErrorException(
      `${option} must be a non-negative integer, not ${String(value)}: it is ${quantity}.`,
    );
  // Match the proof codec’s uint64 gas limits and uint256 fee caps before
  // interpreting any body statements.
  const bits = option === "--gas" || option === "--state-gas" ? 64n : 256n;
  const amount = n.toBigInt();
  if (amount >= 1n << bits)
    throw new ErrorException(`${option} must be below 2^${bits}`);
  return amount;
}

interface LayoutInput {
  actions: Action[];
  /** Offline interpreter output may omit source positions. */
  lines: WeakMap<Action, number> | undefined;
  sender: Address;
  chainId: number;
  stateGas?: bigint;
  /** Execution gas of every body frame written without its own. */
  gas: bigint;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function layoutFrames(input: LayoutInput): FrameSpec[] {
  const { sender, chainId } = input;
  const written: FrameSpec[] = [];
  const toFrame = (action: TransactionAction, pos: number): FrameSpec => {
    if (
      action.crossChain ||
      action.rpcUrl ||
      action.operation === 1 ||
      action.plannedCall ||
      action.receiptCheck ||
      action.nonce !== undefined ||
      action.maxFeePerGas !== undefined ||
      action.maxPriorityFeePerGas !== undefined
    )
      throw Error("Unsupported ERC-8286 call or relay");
    if (action.readOnly)
      throw new ErrorException(
        `Action ${pos} is read-only. Move the read outside frames:tx.`,
      );
    if (action.from && !same(action.from, sender))
      throw new ErrorException(
        `Action ${pos} is sent from ${action.from}, but the transaction's sender is ${sender}: a frame transaction has one sender, so drop the other sender or use \`switch --as ${sender}\`.`,
      );
    if (action.chainId !== undefined && action.chainId !== chainId)
      throw new ErrorException(
        `Action ${pos} is for chain ${action.chainId}, but the transaction is for chain ${chainId}: a frame transaction lives on one chain, so move that call out of the block.`,
      );
    if (!action.to)
      throw new ErrorException(
        `Action ${pos} has no recipient: deployments are not supported in a frame transaction, so deploy outside the block.`,
      );
    const line = input.lines?.get(action);
    if (input.lines && !line)
      throw Error("Missing script line for ERC-8286 call");
    return {
      mode: defaultCalls.has(action) ? "default" : "sender",
      target: same(action.to, sender) ? null : action.to,
      data: action.data ?? "0x",
      value: action.value ?? 0n,
      line,
      gas: action.gas ?? input.gas,
      stateGas: input.stateGas ?? DEFAULT_STATE_GAS,
    };
  };

  let pos = 0;
  for (const action of input.actions) {
    if ("type" in action && action.type === "batched") {
      const batch = action as BatchedAction;
      if (!same(batch.from, sender) || batch.chainId !== chainId)
        throw new ErrorException(
          `A batch (action ${pos + 1}) is for another sender or chain than the transaction: a frame transaction has one sender on one chain, so move it out of the block.`,
        );
      batch.actions.forEach((inner, i) => {
        pos++;
        const last = i === batch.actions.length - 1;
        const spec = toFrame(inner, pos);
        if (!last) spec.atomic = true;
        written.push(spec);
      });
      continue;
    }
    pos++;
    if ("type" in action && action.type !== undefined)
      throw new ErrorException(
        `Action ${pos} is a "${action.type}" action: a frame transaction only carries calls, so move it out of the block.`,
      );
    written.push(toFrame(action as TransactionAction, pos));
  }

  return written;
}
