import type { Address } from "viem";
import { parseAbiItem, zeroAddress } from "viem";
import type { Module } from "../Module";
import type { Action } from "../types";
import { coerceBoolean } from "../utils/args";
import { described } from "../utils/described";
import { encodeAction } from "../utils/encoders";
import { Num } from "../utils/Num";
import { words } from "../utils/words";
import { getSmartCompileContext } from "./smart";
import type { SmartAmount } from "./smart-amounts";
import { isRuntimeValue } from "./smart-types";

const allowanceAbi = parseAbiItem(
  "function allowance(address owner, address spender) view returns (uint256)",
);

/**
 * Actions needed so `spender` can pull `needed` of `token` from `owner`:
 * nothing when the current allowance suffices, an exact-amount approve when
 * it does not, plus a zero-reset first for USDT-style tokens that revert
 * on nonzero -> nonzero approvals.
 */
export async function buildApprovalActions(
  module: Module,
  token: Address,
  owner: Address,
  spender: Address,
  needed: SmartAmount,
): Promise<Action[]> {
  const ctx = getSmartCompileContext(module);
  if (ctx) {
    const amount = isRuntimeValue(needed)
      ? await ctx.interpreters.batchContext!.smartState!.snapshot(ctx, needed)
      : needed;
    return [
      encodeAction(token, "approve(address,uint256)", [
        spender,
        Num.fromBigInt(0n),
      ]),
      encodeAction(token, "approve(address,uint256)", [spender, amount]),
    ];
  }
  if (isRuntimeValue(needed))
    throw new Error("runtime approval requires a smart batch");
  const client = await module.getClient();
  const allowance = await client.readContract({
    address: token,
    abi: [allowanceAbi],
    functionName: "allowance",
    args: [owner, spender],
  });

  if (allowance >= needed) return [];

  const actions: Action[] = [];
  if (allowance > 0n) {
    actions.push(
      described(
        encodeAction(token, "approve(address,uint256)", [
          spender,
          Num.fromBigInt(0n),
        ]),
        "clear the old allowance",
        { noun: "reset" },
      ),
    );
  }
  actions.push(
    described(
      encodeAction(token, "approve(address,uint256)", [
        spender,
        Num.fromBigInt(needed),
      ]),
      words`approve ${words.amount(token, needed)}`,
      { noun: "approval", leaves: "The allowance stays" },
    ),
  );
  return actions;
}

interface ApprovalOpts {
  "no-approve"?: unknown;
}

/** Whether the command was told, with `--no-approve`, to leave out the
 *  approvals it would add by itself. */
export const skipsApproval = (opts: ApprovalOpts): boolean =>
  opts["no-approve"] !== undefined && coerceBoolean(opts["no-approve"]);

export interface Approval {
  token: Address;
  owner: Address;
  /** Left out when nothing has to be approved. */
  spender?: Address;
  amount: SmartAmount;
}

/** The approvals a command needs before its calls: none with `--no-approve`,
 *  none for the native token, none without a spender. */
export async function approvalsFor(
  module: Module,
  { token, owner, spender, amount }: Approval,
  opts: ApprovalOpts,
): Promise<Action[]> {
  if (!spender || token === zeroAddress || skipsApproval(opts)) return [];
  return buildApprovalActions(module, token, owner, spender, amount);
}
