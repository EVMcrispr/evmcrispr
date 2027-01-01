import type { Address, PublicClient } from "viem";
import { erc20Abi, parseAbiItem, zeroAddress } from "viem";
import type { Module } from "../Module";
import type { Action } from "../types";
import { described } from "../utils/described";
import { encodeAction } from "../utils/encoders";
import { Num } from "../utils/Num";
import { phrase, tokenAmount } from "../utils/phrase";
import { getSmartCompileContext } from "./smart";
import type { SmartAmount } from "./smart-amounts";
import { isRuntimeValue } from "./smart-types";

const allowanceAbi = parseAbiItem(
  "function allowance(address owner, address spender) view returns (uint256)",
);

/**
 * Whether `token` refuses to change one nonzero allowance to another, as
 * USDT does, so that replacing an allowance takes an approve of zero first.
 * The token is asked: Multicall3 approves `spender` twice in one simulated
 * call. A token that cannot be asked is reset, which every token accepts.
 */
export async function approvalNeedsReset(
  client: PublicClient,
  token: Address,
  spender: Address,
): Promise<boolean> {
  const approve = (amount: bigint) =>
    ({
      address: token,
      abi: erc20Abi,
      functionName: "approve",
      args: [spender, amount],
    }) as const;
  try {
    const results = await client.multicall({
      contracts: [approve(1n), approve(2n)],
      allowFailure: true,
      // Both approves in one call: the second must see the first.
      batchSize: 0,
    });
    return (
      results.length !== 2 ||
      ![results[0], results[1]].every(
        (reply) => reply?.status === "success" && reply.result === true,
      )
    );
  } catch {
    return true;
  }
}

/**
 * Actions needed so `spender` can pull `needed` of `token` from `owner`:
 * nothing when the current allowance suffices, an exact-amount approve when
 * it does not, plus a zero-reset first when there is an allowance to replace
 * and the token refuses to (see `approvalNeedsReset`). A smart batch learns
 * the allowance only when it runs, so it always approves, and resets first
 * whenever the token is one that needs it. In "exact" mode the allowance
 * itself is requested, so even a higher allowance must be replaced.
 */
export async function buildApprovalActions(
  module: Module,
  token: Address,
  owner: Address,
  spender: Address,
  needed: SmartAmount,
  mode: "at-least" | "exact" = "at-least",
): Promise<Action[]> {
  const client = await module.getClient();
  const ctx = getSmartCompileContext(module);
  if (ctx) {
    const amount = isRuntimeValue(needed)
      ? await ctx.interpreters.batchContext!.smartState!.snapshot(ctx, needed)
      : needed;
    const approve = (value: SmartAmount) =>
      encodeAction(token, "approve(address,uint256)", [spender, value]);
    return (await approvalNeedsReset(client, token, spender))
      ? [approve(0n), approve(amount)]
      : [approve(amount)];
  }
  if (isRuntimeValue(needed))
    throw new Error("runtime approval requires a smart batch");
  const allowance = await client.readContract({
    address: token,
    abi: [allowanceAbi],
    functionName: "allowance",
    args: [owner, spender],
  });

  if (mode === "at-least" && allowance >= needed) return [];

  const actions: Action[] = [];
  if (allowance > 0n && (await approvalNeedsReset(client, token, spender))) {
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
      phrase("approve $amount", { amount: tokenAmount(token, needed) }),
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
  opts["no-approve"] === true;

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
