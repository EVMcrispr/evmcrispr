import {
  defineCommand,
  fieldItem,
  phrase,
  tokenAmount,
  unwrap,
} from "@evmcrispr/sdk";
import { allowanceCompletions, parseAmountOrMax } from "@evmcrispr/sdk/onchain";
import { maxUint256 } from "viem";
import type Lending from "..";
import { resolveAdapter } from "../adapters/registry";
import { explicitAmount, rejectNative } from "../utils/amounts";
import { withApproval } from "../utils/plan";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "repay",
  primaryCall: -1,
  description:
    "Repay borrowed tokens, approving the pool automatically when needed. Pass `max` as the amount to clear the debt dust-exact: the approval covers the current debt plus a 0.1% interest buffer, and the pool pulls only what is owed.",
  args: [
    {
      name: "amount",
      runtime: true,
      snapshot: true,
      type: ["command", "number"],
      description:
        "Amount to repay in base units (wei), or the keyword `max` to repay the full debt",
    },
    {
      name: "token",
      type: "address",
      description: "Borrowed token to repay (use @token(SYM))",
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
        "Account whose debt is repaid (defaults to the connected account; not combinable with `max`)",
    },
    {
      name: "allowance",
      type: ["command", "number"],
      runtime: true,
      description:
        "What to do with the token allowance: `increase` (default) adds what is spent to it, `exact` makes it just that, an amount makes it that amount, `unlimited` has no limit, `keep` leaves it as it is",
    },
  ],
  completions: {
    ...allowanceCompletions(),
    amount: () => [fieldItem("max")],
  },
  async run(
    module: Lending,
    { amount, token: { value: token } },
    { opts, report },
  ) {
    rejectNative(token);
    // Both pools interpret the all-ones word as full repayment. An
    // explicit approval of that word would remain unlimited after the pull.
    const raw = parseAmountOrMax(amount, module);
    const parsed =
      raw === maxUint256 || raw === "max" ? "max" : explicitAmount(module, raw);
    const chainId = await module.getChainId();
    const from = await module.getSender();
    const onBehalfOf = unwrap(opts["on-behalf-of"]) ?? from;
    const adapter = await resolveAdapter(module, opts.using?.toString());
    const plan = await adapter.buildRepay(module, {
      chainId,
      token,
      amount: parsed,
      from,
      onBehalfOf,
      to: from,
    });
    return report
      .task(
        phrase("Repay $amount to $protocol", {
          amount: tokenAmount(token, parsed),
          protocol: adapter.name,
        }),
      )
      .send("repay", await withApproval(module, plan, token, from, opts), {
        noun: "repayment",
      });
  },
});
