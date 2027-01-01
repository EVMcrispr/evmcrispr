import type { Address, PublicClient } from "viem";
import { erc20Abi, maxUint256, parseAbiItem, zeroAddress } from "viem";
import { ErrorException } from "../errors";
import type { Module } from "../Module";
import type { Action, TransactionAction } from "../types";
import { isNum } from "../utils/args";
import { described } from "../utils/described";
import { encodeAction } from "../utils/encoders";
import { tokenLabel } from "../utils/format";
import { Num } from "../utils/Num";
import { phrase, tokenAmount } from "../utils/phrase";
import { fieldItem } from "../utils/schema";
import { unwrap } from "../utils/value";
import { getSmartCompileContext, smartAnd } from "./smart";
import {
  assertSmartComparison,
  parseAmount,
  type SmartAmount,
  smartArithmetic,
  smartOperation,
  smartRead,
  snapshotSmartAmount,
} from "./smart-amounts";
import { isRuntimeValue, type Live } from "./smart-types";

const allowanceAbi = parseAbiItem(
  "function allowance(address owner, address spender) view returns (uint256)",
);

const increaseAbi = parseAbiItem(
  "function increaseAllowance(address spender, uint256 addedValue) returns (bool)",
);

/** From here on an allowance is unlimited: no spend brings one down to it. */
const UNLIMITED = 2n ** 255n;
/** What a token that keeps allowances in 96 bits (UNI, COMP) has for it. */
const UNLIMITED_96 = 2n ** 96n - 1n;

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
 * Whether `token` has `increaseAllowance`, which is not in ERC-20 but many
 * tokens have. It is asked as in `approvalNeedsReset`; one that answers with
 * nothing has a fallback function that accepts any call.
 */
async function canIncreaseAllowance(
  client: PublicClient,
  token: Address,
  spender: Address,
): Promise<boolean> {
  const increase = {
    address: token,
    abi: [increaseAbi],
    functionName: "increaseAllowance",
    args: [spender, 1n],
  } as const;
  try {
    const results = await client.multicall({
      contracts: [increase, increase],
      allowFailure: true,
      batchSize: 0,
    });
    return (
      results.length === 2 &&
      results.every(
        (reply) => reply.status === "success" && reply.result === true,
      )
    );
  } catch {
    return false;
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
 * What an allowance of `held` is once `amount` is added to it, up to `most`,
 * the largest its contract takes. What is allowed already may be for something
 * else, so what a command spends comes on top: after the spend it is as it was.
 * It is for any allowance a contract keeps as an amount that spending lowers:
 * an ERC-20's, or the rate a Superfluid operator may open streams with.
 */
export async function increasedAllowance(
  module: Module,
  held: SmartAmount,
  amount: SmartAmount,
  most: bigint,
): Promise<SmartAmount> {
  // No more of `held` than there is room for, or the sum overflows.
  const room = await smartArithmetic(module, "-", most, amount);
  return smartArithmetic(
    module,
    "+",
    smartOperation(module, "min", held, room),
    amount,
  );
}

/**
 * Actions needed so `spender` can pull `amount` of `token` from `owner`.
 *
 * - "increase" adds `amount` to the allowance, also when there is enough: see
 *   `increasedAllowance`. With `increaseAllowance` when the token has it, which
 *   is right whenever it is executed; else with an approve of the sum. An
 *   unlimited allowance is left as it is.
 * - "exact" makes the allowance `amount` and what open orders of this script may
 *   still spend (`reserveAllowance`), whatever it was.
 * - An amount makes the allowance that amount, which covers the spend.
 * - "unlimited" makes it unlimited, unless it is.
 *
 * An approve of zero comes first when there is an allowance to replace and the
 * token refuses to (see `approvalNeedsReset`). A smart batch learns the
 * allowance only when it runs, and decides then.
 */
export async function buildApprovalActions(
  module: Module,
  token: Address,
  owner: Address,
  spender: Address,
  amount: SmartAmount,
  mode: Exclude<AllowanceChoice, "keep"> = "increase",
): Promise<Action[]> {
  // Also for an increase: after an order of an unknown amount, the allowance
  // it leaves is not known either.
  const reserved = await reservedAllowance(module, { token, owner, spender });
  const client = await module.getClient();
  const ctx = getSmartCompileContext(module);
  if (!ctx && isRuntimeValue(amount))
    throw new Error("runtime approval requires a smart batch");
  const spent = await snapshotSmartAmount(module, amount);
  const written = typeof mode === "string" ? undefined : mode;
  if (written !== undefined && spent !== 0n)
    await assertSmartComparison(
      module,
      written,
      ">=",
      spent,
      "--allowance is less than what this line spends",
    );
  const approve = (value: SmartAmount) =>
    encodeAction(token, "approve(address,uint256)", [
      spender,
      isRuntimeValue(value) ? value : Num.fromBigInt(value),
    ]);
  const increase = () =>
    encodeAction(token, "increaseAllowance(address,uint256)", [
      spender,
      isRuntimeValue(spent) ? spent : Num.fromBigInt(spent),
    ]);
  const increases = async () =>
    (isRuntimeValue(spent) || spent < UNLIMITED) &&
    (await canIncreaseAllowance(client, token, spender));
  const needsReset = () => approvalNeedsReset(client, token, spender);
  const reset = (action: TransactionAction) =>
    described(action, "clear the old allowance", { noun: "reset" });
  const adds = (action: TransactionAction) =>
    described(
      action,
      phrase("increase the allowance by $amount", {
        amount: tokenAmount(token, spent),
      }),
      { noun: "approval", leaves: "The allowance stays" },
    );
  const sets = (value: SmartAmount) =>
    described(
      approve(value),
      phrase("approve $amount", { amount: tokenAmount(token, value) }),
      { noun: "approval", leaves: "The allowance stays" },
    );

  if (ctx) {
    // A read for each use: what comes before a call may change it.
    const held = () =>
      smartRead(
        module,
        token,
        "allowance(address,address) view returns (uint256)",
        [owner, spender],
      );
    const is = (name: "lt" | "gt" | "ne", value: bigint) =>
      smartRead(
        module,
        ctx.operators,
        `${name}(uint256,uint256) returns (bool)`,
        [held(), value],
        { type: "bool" },
      );
    if (mode === "exact" || written !== undefined) {
      const value =
        written ?? (await smartArithmetic(module, "+", spent, reserved));
      return (await needsReset())
        ? [reset(approve(0n)), sets(value)]
        : [sets(value)];
    }
    const limited = () =>
      smartAnd(ctx, is("lt", UNLIMITED), is("ne", UNLIMITED_96));
    // The same object: its call is known by it.
    const when = (action: TransactionAction, holds: Live) =>
      Object.assign(action, {
        onlyIf: { holds, says: "if the allowance is not unlimited" },
      });
    const clear = () =>
      reset(when(approve(0n), smartAnd(ctx, is("gt", 0n), limited())));
    if (mode === "unlimited") {
      const approval = when(sets(maxUint256), limited());
      return (await needsReset()) ? [clear(), approval] : [approval];
    }
    if (await increases()) return [adds(when(increase(), limited()))];
    const resets = await needsReset();
    // The reset clears it, so it is kept from before.
    const before = resets ? await snapshotSmartAmount(module, held()) : held();
    const sum = await increasedAllowance(module, before, spent, maxUint256);
    const approval = adds(when(approve(sum), limited()));
    return resets ? [clear(), approval] : [approval];
  }

  const held = await client.readContract({
    address: token,
    abi: [allowanceAbi],
    functionName: "allowance",
    args: [owner, spender],
  });
  const cleared = async () =>
    held > 0n && (await needsReset()) ? [reset(approve(0n))] : [];
  if (mode === "exact" || written !== undefined) {
    const sum = (spent as bigint) + reserved;
    const value =
      (written as bigint | undefined) ?? (sum > maxUint256 ? maxUint256 : sum);
    return held === value ? [] : [...(await cleared()), sets(value)];
  }
  if (held >= UNLIMITED || held === UNLIMITED_96) return [];
  if (mode === "unlimited") return [...(await cleared()), sets(maxUint256)];
  if (await increases()) return [adds(increase())];
  const sum = await increasedAllowance(module, held, spent, maxUint256);
  return [...(await cleared()), held === 0n ? sets(sum) : adds(approve(sum))];
}

const ALLOWANCE_WORDS = ["increase", "exact", "unlimited", "keep"] as const;
type AllowanceWord = (typeof ALLOWANCE_WORDS)[number];
/** What `--allowance` says: a word, or the amount it is to be. */
export type AllowanceChoice = AllowanceWord | SmartAmount;
/** The words of a command that gives an allowance and spends nothing of it. */
export const ALLOWANCE_LIMITS = ["unlimited", "keep"] as const;

/** The options of a command that say what it does with the allowance. */
interface AllowanceOpts {
  allowance?: unknown;
  /** What `--allowance keep` was, for the commands that had it. */
  "no-approve"?: unknown;
}

/** What `--allowance` says, declared `["command", "number"]`. The first of
 *  `words` is the default; `amount` reads one that is no amount of tokens. */
export function allowanceOption<W extends AllowanceWord = AllowanceWord>(
  opts: AllowanceOpts,
  module: Module,
  {
    words = ALLOWANCE_WORDS as readonly AllowanceWord[] as readonly W[],
    amount = parseAmount,
  }: {
    words?: readonly W[];
    amount?: (value: unknown, module: Module, name: string) => SmartAmount;
  } = {},
): W | SmartAmount {
  const given = opts.allowance;
  const word = (name: AllowanceWord) => words.find((other) => other === name);
  if (opts["no-approve"] === true) {
    if (given !== undefined)
      throw new ErrorException("cannot combine --allowance and --no-approve");
    return word("keep")!;
  }
  if (given === undefined) return words[0];
  if (!isNum(given) && !isRuntimeValue(given)) {
    const written = unwrap(given);
    const found = words.find((name) => name === written);
    if (found) return found;
    throw new ErrorException(
      `--allowance must be ${words.join(", ")} or an amount, got ${written}`,
    );
  }
  const value = amount(given, module, "--allowance");
  return (
    (!isRuntimeValue(value) && value >= UNLIMITED && word("unlimited")) || value
  );
}

/** The completions of `--allowance`. */
export const allowanceCompletions = (
  words: readonly AllowanceWord[] = ALLOWANCE_WORDS,
) => ({ allowance: () => words.map((word) => fieldItem(word)) });

export interface Approval {
  token: Address;
  owner: Address;
  /** Left out when nothing has to be approved. */
  spender?: Address;
  amount: SmartAmount;
}

/** The approvals a command needs before its calls, as `--allowance` says: none
 *  for the native token, none without a spender. */
export async function approvalsFor(
  module: Module,
  { token, owner, spender, amount }: Approval,
  opts: AllowanceOpts,
): Promise<Action[]> {
  const mode = allowanceOption(opts, module);
  if (!spender || token === zeroAddress || mode === "keep") return [];
  return buildApprovalActions(module, token, owner, spender, amount, mode);
}
