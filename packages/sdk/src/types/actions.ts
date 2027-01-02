import { type Address, type Hex, numberToHex } from "viem";
import type {
  Live,
  PlannedCall,
  SmartBatchAction,
  SmartBatchPlan,
} from "../onchain/smart-types";

export type { SmartBatchAction } from "../onchain/smart-types";

interface ReceiptCheck {
  address: Address;
  successTopic: `0x${string}`;
  failureTopic: `0x${string}`;
  /** Failure event shown in the diagnostic (defaults to ExecutionFailure). */
  failureEvent?: string;
  /** Match the first indexed argument, or first data word for unindexed events. */
  eventIdentifier?: `0x${string}`;
  /** Additional outcomes required in this very receipt. */
  also?: ReceiptCheck[];
}

/**
 * An on-chain transaction action (e.g. contract call, token transfer, deployment).
 */
export interface TransactionAction {
  /** Review-only compiler plan; never part of signed transaction fields. */
  executionPlan?: SmartBatchPlan;
  /** Review-only: the signature it was written with. No part of what is sent. */
  written?: string;
  /** An assertion with a reason: what to say when it does not hold, its
   *  condition and why. The call carries the reason alone. */
  failure?: string;
  /** Compiler-only call descriptor. Executors must reject unlowered calls. */
  plannedCall?: PlannedCall;
  /** Compiler-only: a smart batch makes this call only when `holds` is true
   *  at its turn. `says` is that in words: "if the allowance is too low". */
  onlyIf?: { holds: Live; says: string };
  /** Plain CREATE address bound in the script. Check the mined address
   *  before later commands use it. Never a field of the signed request. */
  expectedContractAddress?: Address;
  /** It stands, in a simulation, for work that costs nothing live (a
   *  signature written as a call): no part of an estimated cost. */
  noGas?: true;
  /** Receipt event outcome required by the command that built this action. */
  receiptCheck?: ReceiptCheck;
  /**
   * The recipient address. Omit (`undefined`) for contract deployments via CREATE.
   */
  to?: Address;
  /**
   * The encoded action. It can be conceived of as contract function calls.
   */
  data?: `0x${string}`;
  /**
   * The ether which needs to be sent along with the action (in wei).
   */
  value?: bigint;
  /**
   * The sender address. It can only be used in contexts where you can choose who is sending the transaction.
   */
  from?: Address;
  /**
   * The chain ID for the transaction.
   */
  chainId?: number;
  /**
   * Submit the signed transaction through this JSON-RPC endpoint instead of
   * the chain's configured transport (e.g. a rollup's cross-chain ingress).
   * Honoured when the executor holds a local signing key; with an injected
   * wallet the transaction goes out through the wallet's own RPC.
   */
  rpcUrl?: string;
  /**
   * The transaction composes with another chain (it calls a cross-chain
   * proxy, or wraps a call that does). On a chain whose gateway is not the
   * chain's own RPC (`ChainGatewayDef`: a settlement layer viem knows), only
   * a transaction marked so is shown to the gateway for a price: an
   * ordinary one is nobody else's business before it is broadcast.
   */
  crossChain?: boolean;
  /**
   * The gas limit for the transaction (maximum gas units to consume).
   */
  gas?: bigint;
  /**
   * The gas limit to send with when nothing else sizes the transaction:
   * it sets no `gas` and its gateway quotes none. A command whose
   * transaction the sending chain cannot estimate (a cross-chain call)
   * leaves `gas` to the gateway's quote and gives its own estimate here.
   */
  fallbackGas?: bigint;
  /**
   * The maximum total fee per gas (base fee + priority fee) for EIP-1559 transactions (in wei).
   */
  maxFeePerGas?: bigint;
  /**
   * The maximum priority fee per gas (tip to the validator) for EIP-1559 transactions (in wei).
   */
  maxPriorityFeePerGas?: bigint;
  /**
   * The transaction nonce (overrides automatic nonce management).
   */
  nonce?: number;
  /**
   * How the action must be executed: 0 = CALL (default), 1 = DELEGATECALL.
   * Only meaningful inside execution contexts that support delegatecall
   * (e.g. a Safe transaction); a plain EOA transaction cannot carry it.
   */
  operation?: 0 | 1;
  /**
   * When executed standalone, run as a read-only `eth_call` instead of a write
   * transaction. The call must not revert for the action to succeed (used by
   * on-chain assertions, whose contracts revert on failure). Inside a batch the
   * flag is ignored and the call runs atomically, so a failing assertion reverts
   * the whole batch.
   */
  readOnly?: boolean;
}

/**
 * An atomic batch of transaction actions. All actions must share the same chain and sender.
 * Executed via sendCalls (EOA) or Multisend (Safe).
 */
export interface BatchedAction {
  type: "batched";
  /**
   * The chain ID shared by all actions in the batch.
   */
  chainId: number;
  /**
   * The sender address shared by all actions in the batch.
   */
  from: Address;
  /**
   * The transaction actions to execute atomically.
   */
  actions: TransactionAction[];
}

/**
 * A request to the wallet provider (e.g. switch chain, sign message).
 */
export interface WalletAction {
  executionPlan?: SmartBatchPlan;
  type: "wallet";
  method: string;
  params: any[];
}

/**
 * A request to the RPC node (e.g. evm_mine, evm_increaseTime).
 */
export interface RpcAction {
  type: "rpc";
  method: string;
  params: any[];
}

/**
 * What only a fork can do, for a module that stands in for what happens
 * outside the chain. It is done when its turn comes: a credit adds to what
 * the account holds by then. A real run refuses it.
 */
export type ForkAction = { type: "fork" } & (
  | { does: "addNative"; account: Address; amount: bigint }
  | { does: "addToken"; token: Address; account: Address; amount: bigint }
  | { does: "writeStorage"; address: Address; slot: Hex; value: Hex }
);

/** Credits `account` with native currency on the fork. */
export const addNative = (account: Address, amount: bigint): ForkAction => ({
  type: "fork",
  does: "addNative",
  account,
  amount,
});

/** Credits `account` with `amount` of an ERC-20 on the fork. */
export const addToken = (
  token: Address,
  account: Address,
  amount: bigint,
): ForkAction => ({ type: "fork", does: "addToken", token, account, amount });

/** Writes one storage slot of a contract on the fork. */
export const writeStorage = (
  address: Address,
  slot: Hex,
  value: Hex | bigint,
): ForkAction => ({
  type: "fork",
  does: "writeStorage",
  address,
  slot,
  value: typeof value === "bigint" ? numberToHex(value, { size: 32 }) : value,
});

/**
 * A client-side terminal action (e.g. real-time wait, display message).
 */
export interface TerminalAction {
  type: "terminal";
  command: string;
  args: Record<string, unknown>;
}

export type Action =
  | TransactionAction
  | SmartBatchAction
  | BatchedAction
  | WalletAction
  | RpcAction
  | ForkAction
  | TerminalAction;

export function isTransactionAction(
  action: Action,
): action is TransactionAction {
  return !("type" in action);
}

export function isBatchedAction(action: Action): action is BatchedAction {
  return "type" in action && action.type === "batched";
}

export function isSmartBatchAction(action: Action): action is SmartBatchAction {
  return "type" in action && action.type === "smartBatch";
}

export function isWalletAction(action: Action): action is WalletAction {
  return "type" in action && action.type === "wallet";
}

export function isRpcAction(action: Action): action is RpcAction {
  return "type" in action && action.type === "rpc";
}

export function isForkAction(action: Action): action is ForkAction {
  return "type" in action && action.type === "fork";
}

export function isTerminalAction(action: Action): action is TerminalAction {
  return "type" in action && action.type === "terminal";
}
