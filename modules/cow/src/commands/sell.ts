import {
  coerceBoolean,
  defineCommand,
  ErrorException,
  fieldItem,
  Num,
} from "@evmcrispr/sdk";
import type Cow from "..";
import { orderCommand } from "../order/command";

export default defineCommand<Cow>({
  smartSupport: {
    kind: "incompatible",
    reason:
      "Signed off-chain intent orders cannot execute within the atomic transaction.",
  },
  name: "sell",
  description:
    "Place a CoW order that sells an exact amount of one token for at least --min of another (or --slippage under CoW's quote, default 0.5%). Solvers fill it later, not in this transaction. An account signs it; a Safe, DAO or other contract pre-signs it on-chain. Approves CoW's vault relayer automatically.",
  args: [
    {
      name: "amount",
      type: "number",
      description: "Amount of tokenIn to sell, in base units (wei)",
    },
    {
      name: "tokenIn",
      type: "address",
      description:
        "Token to sell; the zero address sells the native token through CoW's EthFlow contract",
    },
    { name: "to", type: "command", description: "Keyword `to`" },
    {
      name: "tokenOut",
      type: "address",
      description: "Token to buy (the zero address buys the native token)",
    },
  ],
  opts: [
    {
      name: "min",
      type: "number",
      description: "Minimum output in base units (overrides --slippage)",
    },
    {
      name: "slippage",
      type: "number",
      description:
        "Maximum shortfall from CoW's quote, in percent (default 0.5)",
    },
    {
      name: "to",
      type: "address",
      description: "Recipient of the output (defaults to the sender)",
    },
    {
      name: "deadline",
      type: "number",
      description:
        "Unix timestamp the order is valid until (default: 20 minutes after the latest block; 7 days for an order a contract pre-signs)",
    },
    {
      name: "no-approve",
      type: "bool",
      description: "Skip the automatic allowance check and approve action",
    },
  ],
  completions: {
    to: () => [fieldItem("to")],
  },
  async run(
    module,
    { amount, tokenIn, tokenOut, to },
    { opts, interpreters, report },
  ) {
    if (to !== "to") {
      throw new ErrorException(`expected keyword "to", got "${to}"`);
    }
    return orderCommand(module, interpreters, report, {
      kind: "exactIn",
      amount: Num(amount).toBigInt(),
      tokenIn,
      tokenOut,
      limit: opts.min === undefined ? undefined : Num(opts.min).toBigInt(),
      slippage:
        opts.slippage === undefined ? undefined : Num(opts.slippage).toNumber(),
      recipient: opts.to,
      deadline: opts.deadline,
      skipApproval:
        opts["no-approve"] !== undefined && coerceBoolean(opts["no-approve"]),
    });
  },
});
