import {
  ErrorException,
  encodeBatchExecute as encodeCalls,
  type TransactionAction,
} from "@evmcrispr/sdk";
import type { Address } from "viem";

export { DELEGATOR_BYTECODE } from "./delegator-bytecode";

/**
 * MetaMask EIP7702StatelessDeleGator v1.3.0 — the contract MetaMask installs
 * on EOAs for EIP-5792 `wallet_sendCalls` batching. Deployed at the same
 * address across MetaMask-supported chains.
 */
export const DELEGATOR_ADDRESS: Address =
  "0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B";

/** EIP-7702 delegation designator (`0xef0100 ++ delegate`) for an address. */
export function delegationDesignator(delegate: Address): `0x${string}` {
  return `0xef0100${delegate.slice(2)}` as `0x${string}`;
}

/**
 * Encode an ERC-7821 `execute(bytes32,bytes)` call executing the given
 * transactions as a batch (ERC-7579 `ExecutionLib.encodeBatch` layout).
 */
export function encodeBatchExecute(
  actions: TransactionAction[],
): `0x${string}` {
  if (actions.some((action) => !action.to)) {
    throw new ErrorException(
      "can't include contract deployments in a batched simulation",
    );
  }
  return encodeCalls(
    actions.map((action) => ({
      to: action.to as Address,
      value: action.value,
      data: action.data,
    })),
  );
}
