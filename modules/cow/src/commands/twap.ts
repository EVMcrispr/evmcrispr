import type { Action } from "@evmcrispr/sdk";
import {
  activeSimMode,
  bytes,
  compactAmount,
  defineCommand,
  ErrorException,
  fieldItem,
  Num,
  phrase,
  tokenLabel,
  tokenMeta,
} from "@evmcrispr/sdk";
import {
  allowanceCompletions,
  allowanceOption,
  getSmartCompileContext,
} from "@evmcrispr/sdk/onchain";
import { erc20Abi, formatUnits, isAddressEqual, toHex } from "viem";
import type Cow from "..";
import { COW_VAULT_RELAYER } from "../order/api";
import {
  DEFAULT_APP_DATA,
  integer,
  orderHash,
  validateSchedule,
} from "../twap/cow";
import { TWAP_ERRORS } from "../twap/errors";
import { liveTwap, minimumOf, minPrice } from "../twap/live";
import {
  protectedMinimum,
  protectionBps,
  twapPreflight,
} from "../twap/preflight";
import { rememberReference } from "../twap/reference";
import { resolveTwap } from "../twap/registry";
import {
  isSafeAccount,
  prepareOwnSafe,
  reserveTwap,
  reserveUnknown,
} from "../twap/safe";
import type { TwapReference, TwapSchedule } from "../twap/types";
import { type TwapNote, watchTwap } from "../twap/watch";
import { isNative, wrapAction, wrappedNative } from "../utils/wrap";

export default defineCommand({
  smartSupport: {
    kind: "static",
    reason:
      "Only `max` is decided when the block runs: the schedule, the price and the tokens are set before.",
  },
  name: "twap",
  description:
    "Sell tokens in equal timed parts through CoW, from a Safe, which owns the order and keeps what it sells until each part fills: run it inside safe:execute. Requires --parts, --every and exactly one of --min, --min-price or --price-protection. Live preflight is required unless --offline is explicit.",
  args: [
    {
      name: "amount",
      type: ["command", "number"],
      description:
        "Total sell amount in base units, or the keyword `max` for the Safe's whole balance (in a smart block, what it holds at that line); rounded down to a multiple of --parts, the remainder stays in the Safe",
    },
    {
      name: "tokenIn",
      type: "address",
      description:
        "Token to sell; the zero address sells the native token, which the Safe wraps in the same transaction",
    },
    { name: "to", type: "keyword" },
    { name: "tokenOut", type: "address", description: "ERC-20 token to buy" },
  ],
  opts: [
    {
      name: "parts",
      type: "number",
      description: "Required number of equal parts (at least 2)",
    },
    {
      name: "every",
      type: "number",
      description: "Required seconds between parts (1 to 31536000)",
    },
    {
      name: "min",
      type: "number",
      description:
        "Total minimum output if all parts fill; rounded up per part",
    },
    {
      name: "min-price",
      type: "number",
      fractional: true,
      description:
        "Minimum output in base units for each whole unit of the token sold; rounded up per part. The only limit for `max` in a smart block",
    },
    {
      name: "price-protection",
      type: "number",
      fractional: true,
      description:
        "Maximum decrease from a fresh per-part quote, in percent (0 to 99.99, exact basis points); freezes a fixed price limit",
    },
    {
      name: "offline",
      type: "bool",
      description:
        "Skip external quote, valuation and service checks; requires --min or --min-price and is mandatory inside sim:fork and for `max` in a smart block",
    },
    {
      name: "allow-small-parts",
      type: "bool",
      description:
        "Create the order even when a part is worth less than the network minimum order value; every other live check still runs",
    },
    {
      name: "start",
      type: "number",
      description:
        "Unix start timestamp; omitted or 0 starts when the registration transaction is mined",
    },
    {
      name: "window",
      type: "number",
      description:
        "Validity of each part in seconds; omitted or 0 uses the full interval",
    },
    {
      name: "to",
      type: "address",
      description: "Recipient of bought tokens (default: the Safe)",
    },
    {
      name: "salt",
      type: "bytes32",
      description: "Order salt (default: fresh random bytes32)",
    },
    {
      name: "allowance",
      type: ["command", "number"],
      runtime: true,
      description:
        "What to do with the token allowance: `increase` (default) adds what is spent to it, `exact` makes it just that, an amount makes it that amount, `unlimited` has no limit, `keep` leaves it as it is",
    },
  ],
  errors: TWAP_ERRORS,
  completions: { ...allowanceCompletions(), amount: () => [fieldItem("max")] },
  outputs: [
    {
      name: "order",
      type: "bytes32",
      description: "The hash of the order",
      live: { arg: "amount", is: "max" },
    },
  ],
  async run(
    module: Cow,
    { amount, tokenIn: { value: given }, tokenOut: { value: tokenOut } },
    { opts, fail, report, output },
  ) {
    const allowance = allowanceOption(opts, module);
    // Both tokens are parsed here, so this order is refused before any
    // provider, quote or balance work a loop would otherwise pay for.
    if (isAddressEqual(given, tokenOut))
      fail(
        "SameToken",
        `${await tokenLabel(module, given)} cannot be sold for itself`,
      );
    // The native token is sold as its wrapped token, deposited by the Safe
    // in the transaction that registers the order.
    const native = isNative(given);
    const tokenIn = native ? wrappedNative(await module.getChainId()) : given;
    if (native && isAddressEqual(tokenIn, tokenOut))
      throw new ErrorException(
        "selling the native token for its wrapped token is a wrap: use swaps:wrap",
      );
    for (const name of ["parts", "every"] as const) {
      if (opts[name] === undefined)
        throw new ErrorException(`--${name} is required for TWAP orders`);
    }
    const limits = (["min", "min-price", "price-protection"] as const).filter(
      (name) => opts[name] !== undefined,
    );
    if (limits.length !== 1)
      throw new ErrorException(
        "Exactly one of --min, --min-price or --price-protection is required",
      );
    const offline = opts.offline === true;
    if (offline && limits[0] === "price-protection")
      throw new ErrorException("--offline requires --min or --min-price");
    const live = amount === "max" && !!getSmartCompileContext(module);
    if (live && limits[0] !== "min-price")
      throw new ErrorException(
        `what \`max\` sells in a smart block is known only when it runs, so --${limits[0]} cannot protect it: use --min-price, what each whole unit sold buys at least`,
      );
    if (live && !offline)
      throw new ErrorException(
        "`max` in a smart block requires --offline true: no quote is for an amount that is not known yet",
      );
    if (activeSimMode(module) && !offline)
      throw new ErrorException(
        "TWAP creation inside sim:fork requires explicit --offline with --min or --min-price",
      );
    const allowSmallParts = opts["allow-small-parts"] === true;
    const protection =
      opts["price-protection"] === undefined
        ? undefined
        : protectionBps(opts["price-protection"]);
    const owner = await module.getSender();
    const client = await module.getClient();
    // ComposableCoW orders are answered by a Safe's fallback handler: the
    // Safe owns the order and keeps what it sells until each part fills.
    if (!(await isSafeAccount(client, owner)))
      throw new ErrorException(
        `cow:twap places an order a Safe owns, and ${owner} is not a Safe: run it inside safe:execute <safe> ( … ), with the tokens to sell in the Safe`,
      );
    const provider = await resolveTwap(module, undefined, true);
    // `max` sells whatever the Safe holds when the script builds. Inside
    // a Safe block that is the balance before the block executes, so two
    // `max` orders for one token would double count and revert on-chain.
    const requested = live
      ? 0n
      : amount !== "max"
        ? integer(amount, "<amount>")
        : native
          ? await client.getBalance({ address: owner })
          : await client.readContract({
              address: tokenIn,
              abi: erc20Abi,
              functionName: "balanceOf",
              args: [owner],
            });
    const parts = integer(opts.parts, "--parts");
    const min = opts.min === undefined ? undefined : integer(opts.min, "--min");
    if (parts < 2n) throw new ErrorException("--parts must be at least 2");
    if (!live && amount === "max" && requested === 0n)
      fail(
        "NoBalance",
        `${await tokenLabel(module, tokenIn)}: ${owner} holds no balance to sell`,
      );
    if (!live && (requested === 0n || min === 0n))
      throw new ErrorException("<amount> and --min must be greater than zero");
    if (!live && requested < parts)
      fail(
        "Unfunded",
        { parts },
        "<amount> must be at least --parts base units so every part sells something",
      );
    // Every TWAP part sells the same amount, so the total must split into
    // equal integer parts. Round down instead of rejecting: a balance almost
    // never divides evenly, and the remainder stays in the Safe.
    const dust = requested % parts;
    const total = requested - dust;
    const notes: TwapNote[] = [];
    if (dust > 0n)
      notes.push({
        text: `${dust} base unit${dust === 1n ? "" : "s"} of ${await tokenLabel(module, tokenIn)} ${dust === 1n ? "stays" : "stay"} in the Safe`,
      });
    const block = await client.getBlock();
    const price =
      opts["min-price"] === undefined
        ? undefined
        : minPrice(
            opts["min-price"],
            await client.readContract({
              address: tokenIn,
              abi: erc20Abi,
              functionName: "decimals",
            }),
          );
    const schedule: TwapSchedule = {
      sellToken: tokenIn,
      buyToken: tokenOut,
      receiver: opts.to?.value ?? owner,
      // A live one is given its amounts when the block runs.
      partSellAmount: live ? 1n : total / parts,
      minPartLimit:
        min !== undefined
          ? (min + parts - 1n) / parts
          : price && !live
            ? minimumOf(total / parts, price)
            : 1n,
      t0: integer(opts.start ?? "0", "--start"),
      n: parts,
      t: integer(opts.every, "--every"),
      span: integer(opts.window ?? "0", "--window"),
      appData: DEFAULT_APP_DATA,
    };
    validateSchedule(schedule, block.timestamp);
    await provider.requireDeployment(module);
    const salt =
      opts.salt?.value ?? toHex(crypto.getRandomValues(new Uint8Array(32)));
    const chainId = await module.getChainId();
    const preflight = offline
      ? undefined
      : await twapPreflight(chainId, schedule, owner, block.timestamp, fail, {
          allowSmallParts,
          signal: module.context.signal,
        });
    if (preflight && protection !== undefined)
      schedule.minPartLimit = protectedMinimum(preflight.netBuy, protection);
    const params = provider.buildParams(schedule, salt);
    const fixed: TwapReference = {
      version: 1,
      provider: "CoWSwap",
      chainId,
      owner,
      params,
      orderHash: orderHash(params),
    };
    const atRun =
      live && price
        ? await liveTwap(module, {
            owner,
            chainId,
            schedule,
            salt,
            price,
            native,
          })
        : undefined;
    const sold = atRun?.total ?? total;
    const setup = await prepareOwnSafe(module, owner, tokenIn, sold, allowance);
    validateSchedule(schedule, (await client.getBlock()).timestamp);
    if (preflight && preflight.expiration <= Date.now())
      throw new ErrorException("CoW TWAP quote expired while preparing; retry");
    if (preflight) {
      if (schedule.minPartLimit > preflight.netBuy)
        notes.push({
          text: "No segment fills at today's price; the limit asks for a better one",
          untilFilled: true,
        });
    } else
      notes.push({
        text: "Offline: the quote and the service were not checked",
        untilFilled: true,
      });
    const actions: Action[] = [
      ...setup,
      atRun?.create ?? provider.create(params),
    ];
    if (native) actions.unshift(wrapAction(chainId, sold));
    const known = async (ref: TwapReference) => {
      rememberReference(module, ref);
      await reserveTwap(module, ref);
    };
    output("order", atRun?.hash ?? bytes(fixed.orderHash));
    const settle =
      atRun &&
      (await reserveUnknown(
        module,
        { chainId, token: tokenIn, owner, spender: COW_VAULT_RELAYER },
        salt,
      ));
    if (!atRun) await known(fixed);
    // Follows the order until its schedule ends. `client` is the order's
    // chain, even if the script switches chains afterwards.
    const [sell, buy] = await Promise.all([
      tokenMeta(module, tokenIn),
      tokenMeta(module, tokenOut),
    ]);
    // "TWAP 4 USDC → WETH": what it sells in total, and for what.
    const title =
      sell && buy
        ? `TWAP ${atRun ? "all" : compactAmount(formatUnits(total, sell.decimals))} ${sell.symbol} → ${buy.symbol}`
        : atRun
          ? "CoW TWAP"
          : `CoW TWAP ${fixed.orderHash}`;
    // Shown only once the registration is confirmed, after its carrier.
    const entry = report.entry({
      title,
      detail: "Waiting for execution",
      follows: actions,
      showWhenConfirmed: true,
    });
    const tokens = sell && buy ? { sell, buy } : undefined;
    if (tokens && opts["min-price"] !== undefined)
      notes.push({
        text: `At least ${Num(opts["min-price"])
          .div(Num.fromBigInt(10n ** BigInt(tokens.buy.decimals)))
          .toString()} ${tokens.buy.symbol} for each ${tokens.sell.symbol}`,
      });
    // What a live one sells, and so its hash, is what its receipt says.
    const order =
      atRun &&
      (async (receipt: unknown) => {
        const ref = atRun.registered(receipt);
        if (ref) await known(ref);
        await settle?.();
        return ref;
      });
    entry.watch(async (watch) => {
      const { kind } = watch.outcome;
      // It made no order. One that is not sent yet still may.
      if (kind !== "confirmed" && kind !== "not-sent" && kind !== "unknown")
        await settle?.();
      return watchTwap(entry, client, order ?? fixed, watch, {
        tokens,
        notes,
        note: (text) => report.note(text),
      });
    });
    return report
      .task(phrase("Place $title", { title }))
      .send("place the order", actions, { noun: "order" });
  },
});
