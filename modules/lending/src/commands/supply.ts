import { defineCommand, phrase, tokenAmount, unwrap } from "@evmcrispr/sdk";
import { allowanceCompletions, parseAmount } from "@evmcrispr/sdk/onchain";
import type Lending from "..";
import { resolveAdapter } from "../adapters/registry";
import { explicitAmount, rejectNative } from "../utils/amounts";
import { withApproval } from "../utils/plan";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "supply",
  primaryCall: -1,
  description:
    "Supply a token to a lending market, approving the pool automatically when needed. Supplied tokens earn interest and can back borrows as collateral.",
  args: [
    {
      name: "amount",
      runtime: true,
      snapshot: true,
      type: "number",
      description: "Amount to supply, in base units (wei)",
    },
    {
      name: "token",
      type: "address",
      description:
        "Token to supply (use @token(SYM); lending markets take the wrapped token, not the native one)",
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
      name: "on-behalf-of",
      type: "address",
      runtime: true,
      snapshot: true,
      description:
        "Account credited with the supplied position (defaults to the connected account)",
    },
    {
      name: "allowance",
      type: ["command", "number"],
      runtime: true,
      description:
        "What to do with the token allowance: `increase` (default) adds what is spent to it, `exact` makes it just that, an amount makes it that amount, `unlimited` has no limit, `keep` leaves it as it is",
    },
  ],
  completions: allowanceCompletions(),
  async run(
    module: Lending,
    { amount, token: { value: token } },
    { opts, report },
  ) {
    rejectNative(token);
    const amountIn = explicitAmount(module, parseAmount(amount, module));
    const chainId = await module.getChainId();
    const from = await module.getSender();
    const onBehalfOf = unwrap(opts["on-behalf-of"]) ?? from;
    const adapter = await resolveAdapter(module, opts.using?.toString());
    const plan = await adapter.buildSupply(module, {
      chainId,
      token,
      amount: amountIn,
      from,
      onBehalfOf,
      to: from,
    });
    return report
      .task(
        phrase("Supply $amount to $protocol", {
          amount: tokenAmount(token, amountIn),
          protocol: adapter.name,
        }),
      )
      .send("supply", await withApproval(module, plan, token, from, opts), {
        noun: "supply",
      });
  },
});
