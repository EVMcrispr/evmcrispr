import type { Action } from "@evmcrispr/sdk";
import {
  BindingsSpace,
  coerceBoolean,
  compactAmount,
  defineCommand,
  ErrorException,
  fieldItem,
  tokenLabel,
  tokenMeta,
  words,
} from "@evmcrispr/sdk";

import { erc20Abi, formatUnits, isAddressEqual, toHex } from "viem";
import type Cow from "..";
import {
  DEFAULT_APP_DATA,
  integer,
  orderHash,
  validateSchedule,
} from "../twap/cow";
import { TWAP_ERRORS } from "../twap/errors";
import {
  protectedMinimum,
  protectionBps,
  twapPreflight,
} from "../twap/preflight";
import { rememberReference } from "../twap/reference";
import { resolveTwap } from "../twap/registry";
import { isSafeAccount, prepareOwnSafe } from "../twap/safe";
import type { TwapReference, TwapSchedule } from "../twap/types";
import { type TwapNote, watchTwap } from "../twap/watch";
import { activeSimMode } from "../utils/sim";
import { isNative, wrapAction, wrappedNative } from "../utils/wrap";

export default defineCommand<Cow, typeof TWAP_ERRORS>({
  smartSupport: {
    kind: "static",
    reason:
      "Order scheduling, hashing and signed/offline order artifacts require concrete amounts and bounds.",
  },
  name: "twap",
  description:
    "Sell tokens in equal timed parts through CoW, from a Safe, which owns the order and keeps what it sells until each part fills: run it inside safe:execute. Requires --parts, --every and exactly one of --min or --price-protection. Live preflight is required unless --offline is explicit.",
  args: [
    {
      name: "variable",
      type: "variable",
      description: "Variable to bind the order hash to",
    },
    {
      name: "amount",
      type: ["command", "number"],
      description:
        "Total sell amount in base units, or the keyword `max` for the Safe's whole balance; rounded down to a multiple of --parts, the remainder stays in the Safe",
    },
    {
      name: "tokenIn",
      type: "address",
      description:
        "Token to sell; the zero address sells the native token, which the Safe wraps in the same transaction",
    },
    { name: "to", type: "command", description: "Keyword `to`" },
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
        "Total minimum output if all parts fill; rounded up per part (exclusive with --price-protection)",
    },
    {
      name: "price-protection",
      type: "number",
      description:
        "Maximum decrease from a fresh per-part quote, in percent (0 to 99.99, exact basis points); freezes a fixed price limit",
    },
    {
      name: "offline",
      type: "bool",
      description:
        "Skip external quote, valuation and service checks; requires --min and is mandatory inside sim:fork",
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
  ],
  errors: TWAP_ERRORS,
  completions: {
    amount: () => [fieldItem("max")],
    to: () => [fieldItem("to")],
  },
  async run(
    module,
    { variable, amount, tokenIn: given, to, tokenOut },
    { opts, fail, report },
  ) {
    if (to !== "to")
      throw new ErrorException(`expected keyword "to", got "${to}"`);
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
    for (const name of ["parts", "every"]) {
      if (opts[name] === undefined)
        throw new ErrorException(`--${name} is required for TWAP orders`);
    }
    if ((opts.min === undefined) === (opts["price-protection"] === undefined))
      throw new ErrorException(
        "Exactly one of --min or --price-protection is required",
      );
    const offline = opts.offline !== undefined && coerceBoolean(opts.offline);
    if (offline && opts.min === undefined)
      throw new ErrorException("--offline requires --min");
    if (activeSimMode(module) && !offline)
      throw new ErrorException(
        "TWAP creation inside sim:fork requires explicit --offline with --min",
      );
    const allowSmallParts =
      opts["allow-small-parts"] !== undefined &&
      coerceBoolean(opts["allow-small-parts"]);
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
    const requested =
      amount !== "max"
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
    if (amount === "max" && requested === 0n)
      fail(
        "NoBalance",
        `${await tokenLabel(module, tokenIn)}: ${owner} holds no balance to sell`,
      );
    if (requested === 0n || min === 0n)
      throw new ErrorException("<amount> and --min must be greater than zero");
    if (requested < parts)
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
    const schedule: TwapSchedule = {
      sellToken: tokenIn,
      buyToken: tokenOut,
      receiver: opts.to ?? owner,
      partSellAmount: total / parts,
      minPartLimit: min === undefined ? 1n : (min + parts - 1n) / parts,
      t0: integer(opts.start ?? "0", "--start"),
      n: parts,
      t: integer(opts.every, "--every"),
      span: integer(opts.window ?? "0", "--window"),
      appData: DEFAULT_APP_DATA,
    };
    validateSchedule(schedule, block.timestamp);
    await provider.requireDeployment(module);
    const salt = opts.salt ?? toHex(crypto.getRandomValues(new Uint8Array(32)));
    const chainId = await module.getChainId();
    const preflight = offline
      ? undefined
      : await twapPreflight(chainId, schedule, owner, block.timestamp, fail, {
          allowSmallParts,
        });
    if (preflight && protection !== undefined)
      schedule.minPartLimit = protectedMinimum(preflight.netBuy, protection);
    const params = provider.buildParams(schedule, salt);
    const hash = orderHash(params);
    const ref: TwapReference = {
      version: 1,
      provider: "CoWSwap",
      chainId,
      owner,
      params,
      orderHash: hash,
    };
    const setup = await prepareOwnSafe(module, owner, tokenIn, total);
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
    rememberReference(module, ref);
    module.bindingsManager.setBinding(
      variable,
      hash,
      BindingsSpace.USER,
      true,
      undefined,
      true,
    );
    const actions: Action[] = [...setup.calls, provider.create(params)];
    if (native) actions.unshift(wrapAction(chainId, total));
    setup.commit();
    if (setup.replaced) report.warn(setup.replaced);
    // Follows the order until its schedule ends. `client` is the order's
    // chain, even if the script switches chains afterwards.
    const [sell, buy] = await Promise.all([
      tokenMeta(module, tokenIn),
      tokenMeta(module, tokenOut),
    ]);
    // "TWAP 4 USDC → WETH": what it sells in total, and for what.
    const title =
      sell && buy
        ? `TWAP ${compactAmount(formatUnits(total, sell.decimals))} ${sell.symbol} → ${buy.symbol}`
        : `CoW TWAP ${hash}`;
    // Shown only once the registration is confirmed, after its carrier.
    const entry = report.entry({
      title,
      detail: "Waiting for execution",
      follows: actions,
      showWhenConfirmed: true,
    });
    const tokens = sell && buy ? { sell, buy } : undefined;
    entry.watch((watch) =>
      watchTwap(entry, client, ref, watch, {
        tokens,
        notes,
        note: (text) => report.note(text),
      }),
    );
    return report
      .task(words`Place ${title}`)
      .send("place the order", actions, { noun: "order" });
  },
});
