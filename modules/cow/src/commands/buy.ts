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
  name: "buy",
  description:
    "Place a CoW order that buys an exact amount of a token for at most --max of another (or --slippage over CoW's quote, default 0.5%). Solvers fill it later, not in this transaction. An account signs it; a Safe, DAO or other contract pre-signs it on-chain. Approves CoW's vault relayer automatically.",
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
    { name: "from", type: "command", description: "Keyword `from`" },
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
  completions: {
    from: () => [fieldItem("from")],
  },
  async run(
    module,
    { amount, tokenOut, from, tokenIn },
    { opts, interpreters, report },
  ) {
    if (from !== "from") {
      throw new ErrorException(`expected keyword "from", got "${from}"`);
    }
    return orderCommand(module, interpreters, report, {
      kind: "exactOut",
      amount: Num(amount).toBigInt(),
      tokenIn,
      tokenOut,
      limit: opts.max === undefined ? undefined : Num(opts.max).toBigInt(),
      slippage:
        opts.slippage === undefined ? undefined : Num(opts.slippage).toNumber(),
      recipient: opts.to,
      deadline: opts.deadline,
      skipApproval:
        opts["no-approve"] !== undefined && coerceBoolean(opts["no-approve"]),
    });
  },
});
