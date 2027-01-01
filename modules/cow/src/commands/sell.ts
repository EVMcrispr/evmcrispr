import { defineCommand, Num } from "@evmcrispr/sdk";
import { skipsApproval } from "@evmcrispr/sdk/onchain";
import type Cow from "..";
import { orderCommand } from "../order/command";
import { ORDER_ERRORS } from "../order/errors";

export default defineCommand({
  smartSupport: {
    kind: "incompatible",
    reason:
      "Signed off-chain intent orders cannot execute within the atomic transaction.",
  },
  name: "sell",
  description:
    "Place a CoW order that sells an exact amount of one token for at least --min of another (or --slippage under CoW's quote, default 0.5%). Solvers fill it later, not in this transaction, and the script goes on then, or at once with --async true. An account signs it; a Safe, DAO or other contract pre-signs it on-chain. Approves CoW's vault relayer automatically.",
  waits: "until the order is filled",
  errors: ORDER_ERRORS,
  outputs: [
    {
      name: "order",
      type: "task",
      description:
        "The order, or its uid where a text is asked for. With --async true, `wait for` gives [$spent $received], and in a simulation it can fill (--received for a sell, --spent for a buy), expire or cancel",
    },
    {
      name: "spent",
      type: "number",
      waited: true,
      description: "What the order sold, in base units",
    },
    {
      name: "received",
      type: "number",
      waited: true,
      description: "What it bought, in base units",
    },
  ],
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
    { name: "to", type: "keyword" },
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
      fractional: true,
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
    {
      name: "async",
      type: "bool",
      description:
        "Go on once the order is placed, and not when it is filled. An atomic block and an order that is valid for more than an hour need it",
    },
  ],
  async run(
    module: Cow,
    { amount, tokenIn: { value: tokenIn }, tokenOut: { value: tokenOut } },
    { opts, interpreters, report, output, waits },
  ) {
    return orderCommand(
      module,
      interpreters,
      report,
      {
        kind: "exactIn",
        amount: Num(amount).toBigInt(),
        tokenIn,
        tokenOut,
        limit: opts.min === undefined ? undefined : Num(opts.min).toBigInt(),
        slippage: opts.slippage === undefined ? undefined : Num(opts.slippage),
        recipient: opts.to?.value,
        deadline: opts.deadline,
        skipApproval: skipsApproval(opts),
        waits,
      },
      output,
    );
  },
});
