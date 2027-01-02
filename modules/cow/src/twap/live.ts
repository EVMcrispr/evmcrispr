import type { TransactionAction } from "@evmcrispr/sdk";
import { checkLogOrigin, ErrorException, Num } from "@evmcrispr/sdk";
import {
  assertSmartComparison,
  getSmartCompileContext,
  type Live,
  reservedAllowance,
  type SmartAmount,
  smartAbiParameters,
  smartArithmetic,
  smartDataAction,
  smartFunctionData,
  smartRead,
  snapshotSmartAmount,
} from "@evmcrispr/sdk/onchain";
import type { Address, Hex, Log } from "viem";
import { isAddressEqual, parseEventLogs } from "viem";
import type Cow from "..";
import { COW_VAULT_RELAYER } from "../order/api";
import {
  COMPOSABLE_COW,
  cowAbi,
  decodeSchedule,
  orderHash,
  paramsAbi,
  scheduleAbi,
  TIMESTAMP_FACTORY,
  TWAP_HANDLER,
} from "./cow";
import type { TwapReference, TwapSchedule } from "./types";

/** What the sold token's price may not go below: base units bought for each
 *  whole unit sold, as a fraction. */
export interface MinPrice {
  num: bigint;
  den: bigint;
}

export function minPrice(value: unknown, decimals: number): MinPrice {
  const { num, den } = Num(value);
  if (num <= 0n)
    throw new ErrorException("--min-price must be greater than zero");
  return { num, den: den * 10n ** BigInt(decimals) };
}

/** What a part buys at least at that price, rounded up. */
export const minimumOf = (part: bigint, { num, den }: MinPrice): bigint =>
  (part * num + den - 1n) / den;

/** A TWAP of what its Safe holds when the smart block reaches it. */
export interface LiveTwap {
  total: SmartAmount;
  hash: Live;
  create: TransactionAction;
  /** The order as a receipt says it was registered. */
  registered(receipt: unknown): TwapReference | undefined;
}

export async function liveTwap(
  module: Cow,
  {
    owner,
    chainId,
    schedule,
    salt,
    price,
    native,
  }: {
    owner: Address;
    chainId: number;
    /** Its amounts for a part are not known yet. */
    schedule: TwapSchedule;
    salt: Hex;
    price: MinPrice;
    native: boolean;
  },
): Promise<LiveTwap> {
  const ctx = getSmartCompileContext(module)!;
  const { sellToken: token, n: parts } = schedule;

  let available: SmartAmount = native
    ? smartRead(
        module,
        ctx.operators,
        "balance(address) view returns (uint256)",
        [owner],
      )
    : smartRead(module, token, "balanceOf(address) view returns (uint256)", [
        owner,
      ]);
  // The earlier orders of the script leave what they sell in the Safe. What
  // one of the native token sells was wrapped before.
  const reserved = await reservedAllowance(module, {
    token,
    owner,
    spender: COW_VAULT_RELAYER,
  });
  const taken = native ? 0n : reserved;
  available = await snapshotSmartAmount(module, available);
  await assertSmartComparison(
    module,
    available,
    ">=",
    taken + parts,
    `the Safe has not one base unit of the token to sell for each of the ${parts} parts`,
  );
  const part = await snapshotSmartAmount(
    module,
    await smartArithmetic(
      module,
      "/",
      taken ? await smartArithmetic(module, "-", available, taken) : available,
      parts,
    ),
  );
  const total = await smartArithmetic(module, "*", part, parts);
  // The rounding codes of the operators: 0 cuts, 1 is down and 2 is up.
  const UP = 2n;
  const minimum = smartRead(
    module,
    ctx.operators,
    "mulDiv(uint256,uint256,uint256,uint8) pure returns (uint256)",
    [part, price.num, price.den, UP],
  );
  const params = {
    handler: TWAP_HANDLER,
    salt,
    staticInput: smartAbiParameters(module, scheduleAbi, [
      { ...schedule, partSellAmount: part, minPartLimit: minimum },
    ]),
  };

  const same = (found: TwapSchedule) =>
    isAddressEqual(found.sellToken, token) &&
    isAddressEqual(found.buyToken, schedule.buyToken) &&
    isAddressEqual(found.receiver, schedule.receiver) &&
    found.minPartLimit === minimumOf(found.partSellAmount, price) &&
    (["t0", "n", "t", "span"] as const).every(
      (key) => found[key] === schedule[key],
    ) &&
    found.appData.toLowerCase() === schedule.appData.toLowerCase();
  return {
    total,
    hash: smartRead(
      module,
      ctx.operators,
      "hash(bytes) pure returns (bytes32)",
      [smartAbiParameters(module, paramsAbi, [params])],
      { type: "bytes32" },
    ),
    create: smartDataAction(
      COMPOSABLE_COW,
      schedule.t0 === 0n
        ? smartFunctionData(module, {
            abi: cowAbi,
            functionName: "createWithContext",
            args: [params, TIMESTAMP_FACTORY, "0x", true],
          })
        : smartFunctionData(module, {
            abi: cowAbi,
            functionName: "create",
            args: [params, true],
          }),
    ),
    registered(receipt) {
      // The last one: an order before it in the block may look the same.
      let last: TwapReference | undefined;
      const logs = (receipt as { logs?: Log[] } | undefined)?.logs ?? [];
      for (const log of parseEventLogs({
        abi: cowAbi,
        eventName: "ConditionalOrderCreated",
        logs: logs.filter(({ address }) =>
          isAddressEqual(address, COMPOSABLE_COW),
        ),
      })) {
        checkLogOrigin(receipt, log);
        const { owner: account, params: made } = log.args;
        if (
          isAddressEqual(account, owner) &&
          isAddressEqual(made.handler, TWAP_HANDLER) &&
          made.salt.toLowerCase() === salt.toLowerCase() &&
          same(decodeSchedule(made))
        )
          last = {
            version: 1,
            provider: "CoWSwap",
            chainId,
            owner,
            params: made,
            orderHash: orderHash(made),
          };
      }
      return last;
    },
  };
}
