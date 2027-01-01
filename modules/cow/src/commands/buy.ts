import { defineCommand, Num } from "@evmcrispr/sdk";
import { skipsApproval } from "@evmcrispr/sdk/onchain";
import type Cow from "..";
import { orderCommand } from "../order/command";

export default defineCommand({
  smartSupport: {
    kind: "incompatible",
    reason:
      "Signed off-chain intent orders cannot execute within the atomic transaction.",
  },
  name: "buy",
  description:
    "Place a CoW order that buys an exact amount of a token for at most --max of another (or --slippage over CoW's quote, default 0.5%). Solvers fill it later, not in this transaction. An account signs it; a Safe, DAO or other contract pre-signs it on-chain. Approves CoW's vault relayer automatically.",
  outputs: [
    {
      name: "order",
      type: "task",
      description:
        "The order, or its uid where a text is asked for. `wait for` gives [$spent $received]; in a simulation it can fill (--received for a sell, --spent for a buy), expire or cancel",
    },
  ],
  args: [
    {
      name: "amount",
      type: "number",
      description: "Exact amount of tokenOut to buy, in base units (wei)",
    },
    {
      name: "tokenOut",
      type: "address",
      description: "Token to buy (the zero address buys the native token)",
    },
    { name: "from", type: "keyword" },
    {
      name: "tokenIn",
      type: "address",
      description: "ERC-20 token to spend (wrap the native token first)",
    },
  ],
  opts: [
    {
      name: "max",
      type: "number",
      description: "Maximum input in base units (overrides --slippage)",
    },
    {
      name: "slippage",
      type: "number",
      fractional: true,
      description: "Maximum excess over CoW's quote, in percent (default 0.5)",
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
  async run(
    module: Cow,
    { amount, tokenOut: { value: tokenOut }, tokenIn: { value: tokenIn } },
    { opts, interpreters, report, output },
  ) {
    return orderCommand(
      module,
      interpreters,
      report,
      {
        kind: "exactOut",
        amount: Num(amount).toBigInt(),
        tokenIn,
        tokenOut,
        limit: opts.max === undefined ? undefined : Num(opts.max).toBigInt(),
        slippage: opts.slippage === undefined ? undefined : Num(opts.slippage),
        recipient: opts.to?.value,
        deadline: opts.deadline,
        skipApproval: skipsApproval(opts),
      },
      output,
    );
  },
});
