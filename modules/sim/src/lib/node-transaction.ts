import {
  chargedFees,
  ErrorException,
  RevertError,
  type TransactionAction,
  unpaidFeeError,
} from "@evmcrispr/sdk";
import {
  type Address,
  BaseError,
  type Hex,
  isHex,
  numberToHex,
  type TransactionReceipt,
} from "viem";
import { TX_GAS_LIMIT_CAP } from "./backend";
import type { ForkManager } from "./forks";
import { checkSender } from "./history";

/** What a transaction that a node put in a block came to. */
export interface Mined {
  receipt: TransactionReceipt;
  /** What a failed one reverted with, when the node said it. */
  revertData?: Hex;
}

/** The bytes a contract reverted with, at any depth of a node's error. */
export function revertDataOf(error: unknown): Hex | undefined {
  let data: Hex | undefined;
  const look = (e: unknown) => {
    const found = (e as { data?: unknown } | undefined)?.data;
    if (!data && isHex(found)) data = found;
    return false;
  };
  if (error instanceof BaseError) error.walk(look);
  else look(error);
  return data;
}

/** Whether a node says that running the transaction failed, and not that it
 *  could not answer. */
const reverts = (error: unknown): boolean =>
  error instanceof Error && /revert/i.test(error.message);

/**
 * Sends a transaction to a node that mines it, impersonated, by the rules
 * the in-process engines have: it is its sender's next, the sender has the
 * value it sends and, when it gives fees, pays for the gas it used. One that
 * fails is in its block all the same, and is returned with its receipt.
 */
export async function sendToNode(
  manager: ForkManager,
  action: TransactionAction,
  from: Address,
  explain: (error: unknown) => Error | undefined,
): Promise<Mined> {
  const { publicClient, walletClient, chainId } = manager.active;
  const { mode } = manager;
  const local = mode === "anvil" || mode === "hardhat";
  const rpc = (method: string, ...params: unknown[]): Promise<any> =>
    walletClient!.request({ method: method as any, params: params as any });
  const [nonce, balance, head] = await Promise.all([
    publicClient.getTransactionCount({ address: from, blockTag: "latest" }),
    publicClient.getBalance({ address: from }),
    publicClient.getBlockNumber({ cacheTime: 0 }),
  ]);
  checkSender(chainId, from, action, { nonce: BigInt(nonce), balance });
  const fees = local ? chargedFees(action, manager.baseFee) : undefined;

  const call = {
    from,
    to: action.to,
    data: action.data,
    value: numberToHex(action.value ?? 0n),
  };
  let gas = action.gas;
  let revertData: Hex | undefined;
  if (gas === undefined) {
    try {
      // The node estimates against the last block's time and the
      // transaction is in a later one: what depends on time (interest) can
      // then use more, and die on an opaque inner out-of-gas.
      const estimated = await publicClient.estimateGas({
        account: from,
        to: action.to,
        data: action.data,
        value: action.value,
      });
      gas = (estimated * 125n) / 100n;
    } catch (error) {
      const known = explain(error);
      if (known) throw known;
      // It fails, and is mined failing: without a limit the node would ask
      // itself for one, and refuse it. Any other error is the node's to say
      // when it is sent.
      if (local && reverts(error)) {
        revertData = revertDataOf(error);
        const { gasLimit } = await publicClient.getBlock({
          blockTag: "pending",
        });
        gas = gasLimit < TX_GAS_LIMIT_CAP ? gasLimit : TX_GAS_LIMIT_CAP;
      }
    }
  }

  const prices = local
    ? fees
      ? {
          // The price it pays: a node holds the sender to the highest it
          // gives, which costs it nothing here.
          maxFeePerGas: numberToHex(fees.gasPrice),
          maxPriorityFeePerGas: numberToHex(fees.maxPriorityFeePerGas),
        }
      : { gasPrice: "0x0" }
    : {
        ...(action.maxFeePerGas !== undefined && {
          maxFeePerGas: numberToHex(action.maxFeePerGas),
        }),
        ...(action.maxPriorityFeePerGas !== undefined && {
          maxPriorityFeePerGas: numberToHex(action.maxPriorityFeePerGas),
        }),
      };
  // A node asks for the whole limit at that price before it runs the
  // transaction. The sender is asked for what it used, after.
  const limit = gas ?? 0n;
  const ahead = fees ? limit * fees.gasPrice : 0n;
  const lent = balance < ahead + (action.value ?? 0n) ? ahead : 0n;
  const snapshot = lent ? await rpc("evm_snapshot") : undefined;
  const undo = async () => {
    if (snapshot !== undefined && (await rpc("evm_revert", snapshot)) !== true)
      throw new ErrorException("Could not restore the fork");
  };

  const dated = await manager.dateNextBlock(true);
  if (local) {
    await rpc(
      `${mode}_setNextBlockBaseFeePerGas`,
      numberToHex(fees ? manager.baseFee : 0n),
    );
    if (lent)
      await rpc(`${mode}_setBalance`, from, numberToHex(balance + lent));
    await rpc(`${mode}_impersonateAccount`, from);
  }
  let hash: Hex;
  try {
    hash = await rpc("eth_sendTransaction", {
      ...call,
      ...prices,
      nonce: numberToHex(nonce),
      ...(gas !== undefined && { gas: numberToHex(gas) }),
    });
  } catch (error) {
    // Hardhat throws for a transaction it mined and that failed.
    const mined = await minedAfter(manager, head, from, nonce);
    if (!mined) {
      await undo();
      throw error;
    }
    hash = mined;
    revertData ??= revertDataOf(error);
  } finally {
    if (local) await rpc(`${mode}_stopImpersonatingAccount`, from);
  }
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (lent && fees) {
    const fee = receipt.gasUsed * fees.gasPrice;
    const left =
      (await publicClient.getBalance({ address: from })) + fee - lent;
    if (left < fee) {
      await undo();
      throw unpaidFeeError(chainId, from, fee, left < 0n ? 0n : left);
    }
    await rpc(`${mode}_setBalance`, from, numberToHex(left - fee));
  }
  dated();

  if (receipt.status === "reverted" && !revertData)
    revertData = await publicClient
      .call({
        account: from,
        to: action.to,
        data: action.data,
        value: action.value,
        gas: action.gas,
        blockNumber: receipt.blockNumber,
      })
      .then(() => undefined, revertDataOf);
  return { receipt, revertData };
}

/** The sender's transaction in a block made after `head`, if there is one. */
async function minedAfter(
  manager: ForkManager,
  head: bigint,
  from: Address,
  nonce: number,
): Promise<Hex | undefined> {
  const block = await manager.active.publicClient.getBlock({
    includeTransactions: true,
  });
  if (block.number <= head) return undefined;
  return block.transactions.find(
    (tx) => tx.from.toLowerCase() === from.toLowerCase() && tx.nonce === nonce,
  )?.hash;
}

/** What a failed transaction of a node is said to be. */
export const nodeRevert = (
  { receipt, revertData }: Mined,
  message: string,
): RevertError =>
  Object.assign(new RevertError(message, revertData, receipt.blockNumber), {
    receipt,
  });
