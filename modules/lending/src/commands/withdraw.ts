import {
  defineCommand,
  fieldItem,
  phrase,
  tokenAmount,
  unwrap,
} from "@evmcrispr/sdk";
import { parseAmountOrMax } from "@evmcrispr/sdk/onchain";
import type Lending from "..";
import { resolveAdapter } from "../adapters/registry";
import { rejectNative } from "../utils/amounts";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "withdraw",
  description:
    "Withdraw a supplied token from a lending market. Pass `max` as the amount to withdraw the full balance, accrued interest included.",
  args: [
    {
      name: "amount",
      runtime: true,
      snapshot: true,
      type: ["command", "number"],
      description:
        "Amount to withdraw in base units (wei), or the keyword `max` for the full balance",
    },
    {
      name: "token",
      type: "address",
      description: "Supplied token to withdraw (use @token(SYM))",
    },
  ],
  opts: [
    {
      name: "using",
      type: "lending-adapter",
      description:
        "Lending protocol: AaveV3, Spark or CompoundV3 (default: the best available on the chain)",
    },
    {
      name: "to",
      type: "address",
      runtime: true,
      description:
        "Recipient of the withdrawn tokens (defaults to the connected account)",
    },
  ],
  completions: {
    amount: () => [fieldItem("max")],
  },
  async run(
    module: Lending,
    { amount, token: { value: token } },
    { opts, report, interpreters },
  ) {
    rejectNative(token);
    const parsed = parseAmountOrMax(amount, module);
    const chainId = await module.getChainId();
    const from = await module.getSender();
    const adapter = await resolveAdapter(module, opts.using?.toString());
    const plan = await adapter.buildWithdraw(module, {
      chainId,
      token,
      amount: parsed,
      from,
      onBehalfOf: from,
      to: unwrap(opts.to) ?? from,
      batched: !!interpreters.batchContext,
    });
    return report
      .task(
        phrase("Withdraw $amount from $protocol", {
          amount: tokenAmount(token, parsed),
          protocol: adapter.name,
        }),
      )
      .send("withdraw", plan.actions, { noun: "withdrawal" });
  },
});
