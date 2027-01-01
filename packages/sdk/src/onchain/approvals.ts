import type { Address, PublicClient } from "viem";
import { erc20Abi, parseAbiItem, zeroAddress } from "viem";
import { ErrorException } from "../errors";
import type { Module } from "../Module";
import type { Action, TransactionAction } from "../types";
import { described } from "../utils/described";
import { encodeAction } from "../utils/encoders";
import { tokenLabel } from "../utils/format";
import { Num } from "../utils/Num";
import { phrase, tokenAmount } from "../utils/phrase";
import { getSmartCompileContext, smartAnd } from "./smart";
import { type SmartAmount, smartArithmetic, smartRead } from "./smart-amounts";
import { isRuntimeValue, type Live } from "./smart-types";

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

/** An allowance: what `spender` may take of `owner`'s `token`. */
export interface Allowance {
  /** Its chain: the one the script is on by default. What ends later can
   *  find it on another. */
  chainId?: number;
  token: Address;
  owner: Address;
  spender: Address;
}

/** What an open order may still spend, and the last moment it can. */
interface Reservation {
  /** Absent until the chain says it. */
  amount?: bigint;
  until?: bigint;
}
type Reservations = ReadonlyMap<string, ReadonlyMap<string, Reservation>>;

/** Kept with what else a simulation records off-chain: a fork inherits it and
 *  what it changes of it ends with it. */
const RESERVATIONS = "allowance reservations";

const reservationsOf = (module: Module): Reservations =>
  module.context.offchain.get<Reservations>(RESERVATIONS) ?? new Map();

const reservationKey = async (
  module: Module,
  { chainId, token, owner, spender }: Allowance,
) =>
  [chainId ?? (await module.getChainId()), token, owner, spender]
    .join(":")
    .toLowerCase();

async function changeReservations(
  module: Module,
  allowance: Allowance,
  change: (orders: Map<string, Reservation>) => void,
): Promise<void> {
  const key = await reservationKey(module, allowance);
  const all = reservationsOf(module);
  const orders = new Map(all.get(key));
  change(orders);
  module.context.offchain.set(RESERVATIONS, new Map(all).set(key, orders));
}

/**
 * Record what the order or schedule `id` may still spend of an allowance that
 * it leaves untouched when it is registered, until the timestamp `until` when
 * it has an end. The approvals added after it leave room for it. It changes
 * nothing that is read of the chain. Without an amount, it is known only once
 * its transaction is mined: until then nothing else can be approved with it.
 */
export const reserveAllowance = (
  module: Module,
  allowance: Allowance,
  id: string,
  amount?: bigint,
  until?: bigint,
): Promise<void> =>
  changeReservations(module, allowance, (orders) => {
    orders.set(id.toLowerCase(), { amount, until });
  });

/** `id` spends no more of it: it was filled or cancelled. */
export const releaseAllowance = (
  module: Module,
  allowance: Allowance,
  id: string,
): Promise<void> =>
  changeReservations(module, allowance, (orders) => {
    orders.delete(id.toLowerCase());
  });

/** What the open orders of this run may still spend of an allowance. */
export async function reservedAllowance(
  module: Module,
  allowance: Allowance,
): Promise<bigint> {
  const key = await reservationKey(module, allowance);
  let open = [...(reservationsOf(module).get(key)?.values() ?? [])];
  if (open.some(({ until }) => until !== undefined)) {
    const { timestamp } = await (await module.getClient()).getBlock();
    open = open.filter(
      ({ until }) => until === undefined || until >= timestamp,
    );
  }
  if (open.some(({ amount }) => amount === undefined))
    throw new ErrorException(
      `an order before it sells an amount of ${await tokenLabel(module, allowance.token)} that is known only once its transaction is mined: put that order last`,
    );
  return open.reduce((sum, { amount = 0n }) => sum + amount, 0n);
}

/** Runs what is only proposed: its orders exist once someone executes it, so
 *  they reserve nothing for what comes after it in the script. */
export async function withoutReservations<T>(
  module: Module,
  run: () => Promise<T>,
): Promise<T> {
  const before = reservationsOf(module);
  try {
    return await run();
  } finally {
    module.context.offchain.set(RESERVATIONS, before);
  }
}

/**
 * Actions needed so `spender` can pull `needed` of `token` from `owner`:
 * nothing when the current allowance suffices, an exact-amount approve when
 * it does not, plus a zero-reset first when there is an allowance to replace
 * and the token refuses to (see `approvalNeedsReset`). A smart batch learns
 * the allowance only when it runs: it has the same calls, and each is made
 * only if the allowance asks for it at that moment. What open orders may still spend
 * (`reserveAllowance`) is approved with it. In "exact" mode the allowance
 * itself is requested, so even a higher allowance must be replaced.
 */
export async function buildApprovalActions(
  module: Module,
  token: Address,
  owner: Address,
  spender: Address,
  amount: SmartAmount,
  mode: "at-least" | "exact" = "at-least",
): Promise<Action[]> {
  const reserved =
    mode === "exact"
      ? 0n
      : await reservedAllowance(module, { token, owner, spender });
  const needed = reserved
    ? await smartArithmetic(module, "+", amount, reserved)
    : amount;
  const client = await module.getClient();
  const ctx = getSmartCompileContext(module);
  if (ctx) {
    const total = isRuntimeValue(needed)
      ? await ctx.interpreters.batchContext!.smartState!.snapshot(ctx, needed)
      : needed;
    // Read at the turn of each call: what comes before it may change it.
    const allowance = smartRead(
      module,
      token,
      "allowance(address,address) view returns (uint256)",
      [owner, spender],
    );
    const is = (name: "lt" | "gt", value: SmartAmount) =>
      smartRead(
        module,
        ctx.operators,
        `${name}(uint256,uint256) returns (bool)`,
        [allowance, value],
        { type: "bool" },
      );
    const exact = mode === "exact";
    const approve = (value: SmartAmount, holds: Live): TransactionAction => ({
      ...encodeAction(token, "approve(address,uint256)", [spender, value]),
      ...(exact
        ? {}
        : { onlyIf: { holds, says: "if the allowance is too low" } }),
    });
    const lacks = is("lt", total);
    const amount = { amount: tokenAmount(token, total) };
    const approval = described(
      approve(total, lacks),
      exact
        ? phrase("approve $amount", amount)
        : phrase("approve $amount if the allowance is too low", amount),
      { noun: "approval" },
    );
    return (await approvalNeedsReset(client, token, spender))
      ? [
          described(
            approve(0n, smartAnd(ctx, is("gt", 0n), lacks)),
            exact
              ? "clear the old allowance"
              : "clear the old allowance if it is too low",
            { noun: "reset" },
          ),
          approval,
        ]
      : [approval];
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
