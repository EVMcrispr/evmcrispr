import { defineCommand, phrase, tokenAmount, unwrap } from "@evmcrispr/sdk";
import { parseAmount } from "@evmcrispr/sdk/onchain";
import type Lending from "..";
import { resolveAdapter } from "../adapters/registry";
import { explicitAmount, rejectNative } from "../utils/amounts";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "borrow",
  description:
    "Borrow a token from a lending market against the connected account's collateral (variable rate). The borrowed tokens go to the connected account.",
  args: [
    {
      name: "amount",
      runtime: true,
      snapshot: true,
      type: "number",
      description: "Amount to borrow, in base units (wei)",
    },
    {
      name: "token",
      type: "address",
      description: "Token to borrow (use @token(SYM))",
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
      description:
        "Account whose debt grows (requires prior credit delegation; defaults to the connected account)",
    },
  ],
  async run(
    module: Lending,
    { amount, token: { value: token } },
    { opts, report },
  ) {
    rejectNative(token);
    const amountOut = explicitAmount(module, parseAmount(amount, module));
    const chainId = await module.getChainId();
    const from = await module.getSender();
    const onBehalfOf = unwrap(opts["on-behalf-of"]) ?? from;
    const adapter = await resolveAdapter(module, opts.using?.toString());
    const plan = await adapter.buildBorrow(module, {
      chainId,
      token,
      amount: amountOut,
      from,
      onBehalfOf,
      to: from,
    });
    return report
      .task(
        phrase("Borrow $amount from $protocol", {
          amount: tokenAmount(token, amountOut),
          protocol: adapter.name,
        }),
      )
      .send("borrow", plan.actions, { noun: "loan" });
  },
});
