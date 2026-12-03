import type { Action } from "@evmcrispr/sdk";
import { isTransactionAction } from "@evmcrispr/sdk";
import type { Address, Hex } from "viem";
import {
  decodeFunctionData,
  getAddress,
  hexToBigInt,
  isAddressEqual,
  parseAbi,
  size,
  sliceHex,
  toFunctionSelector,
} from "viem";
import { COMPOSABLE_COW, cowAbi } from "../src/twap/cow";
import type { ConditionalOrderParams } from "../src/twap/types";

/**
 * Well-known contracts on the pinned Gnosis fork (see scripts/anvil-config.ts)
 * used as fixtures for CoW order and TWAP tests.
 */

/** GNO token. */
export const GNO = "0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb";

/** WXDAI: the wrapped native token on Gnosis. */
export const WXDAI = "0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d";

export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

/** Arbitrary addresses (no token contracts) used as recipients or to force
 *  liquidity-path failures. */
export const SOME_ADDRESS = "0x4F2083f5fBede34C2714aFfb3105539775f7FE64";
export const OTHER_ADDRESS = "0x64c007ba4ab6184753dc1e8e7263e8d06831c5f6";

const execAbi = parseAbi([
  "function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) payable returns (bool)",
]);
const multiSendAbi = parseAbi(["function multiSend(bytes transactions)"]);

/** The calls of one Safe transaction: itself, or the calls a MultiSend
 *  delegatecall packs (operation, to, value, length, data each). */
export function safeCalls(
  to: Address,
  data: Hex,
  operation: number,
): { to: Address; value: bigint; data: Hex }[] {
  if (operation === 0) return [{ to, value: 0n, data }];
  const packed = decodeFunctionData({ abi: multiSendAbi, data }).args[0];
  const calls: { to: Address; value: bigint; data: Hex }[] = [];
  for (let at = 0; at < size(packed); ) {
    const length = Number(hexToBigInt(sliceHex(packed, at + 53, at + 85)));
    calls.push({
      to: getAddress(sliceHex(packed, at + 1, at + 21)),
      value: hexToBigInt(sliceHex(packed, at + 21, at + 53)),
      data: length ? sliceHex(packed, at + 85, at + 85 + length) : "0x",
    });
    at += 85 + length;
  }
  return calls;
}

/** Every unmined TWAP's Safe and params, read from the Safe transactions
 *  cow:twap's actions were wrapped in: an order hash cannot be resolved
 *  before mining. */
export function plannedTwaps(
  actions: Action[],
): { owner: Address; params: ConditionalOrderParams }[] {
  const flat = actions.flatMap((action) =>
    !isTransactionAction(action) && action.type === "batched"
      ? action.actions
      : [action],
  );
  const found: { owner: Address; params: ConditionalOrderParams }[] = [];
  for (const action of flat.filter(isTransactionAction)) {
    const { to, data } = action;
    if (!to || !data?.startsWith(toFunctionSelector(execAbi[0]))) continue;
    const { args } = decodeFunctionData({ abi: execAbi, data });
    for (const call of safeCalls(args[0], args[2], args[3])) {
      if (!isAddressEqual(call.to, COMPOSABLE_COW)) continue;
      const created = decodeFunctionData({ abi: cowAbi, data: call.data });
      found.push({
        owner: getAddress(to),
        params: created.args[0] as ConditionalOrderParams,
      });
    }
  }
  return found;
}

/** The first unmined TWAP among the actions (see `plannedTwaps`). */
export function plannedTwap(actions: Action[]): {
  owner: Address;
  params: ConditionalOrderParams;
} {
  const [first] = plannedTwaps(actions);
  if (!first) throw new Error("No TWAP registration among the actions");
  return first;
}
