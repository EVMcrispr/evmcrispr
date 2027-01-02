import { defineCommand, ErrorException, Num, phrase } from "@evmcrispr/sdk";
import { isRuntimeValue } from "@evmcrispr/sdk/onchain";
import type Lending from "..";
import { resolveAdapter } from "../adapters/registry";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "set-emode",
  description:
    "Set the connected account's efficiency-mode category, unlocking higher LTV between correlated assets (e.g. stablecoins). Category 0 disables e-mode.",
  args: [
    {
      name: "categoryId",
      exactInteger: true,
      type: "number",
      explicitZero: true,
      runtime: true,
      description: "E-mode category id (0 disables e-mode)",
    },
  ],
  opts: [
    {
      name: "using",
      type: "lending-adapter",
      description:
        "Lending protocol: AaveV3, Spark or CompoundV3 (default: the best available on the chain)",
    },
  ],
  async run(module: Lending, { categoryId }, { opts, report }) {
    const category = isRuntimeValue(categoryId)
      ? categoryId
      : Num(categoryId).toBigInt();
    if (!isRuntimeValue(category) && (category < 0n || category > 255n)) {
      throw new ErrorException(
        `<categoryId> must be between 0 and 255, got ${categoryId}`,
      );
    }
    const chainId = await module.getChainId();
    const adapter = await resolveAdapter(module, opts.using?.toString());
    if (!adapter.buildSetEmode) {
      throw new ErrorException(`${adapter.name} does not support e-mode`);
    }
    const plan = await adapter.buildSetEmode(module, {
      chainId,
      categoryId: isRuntimeValue(category) ? category : Number(category),
    });
    return report
      .task(
        phrase("Set the e-mode of $protocol to $category", {
          protocol: adapter.name,
          category,
        }),
      )
      .send("set the e-mode", plan.actions, { noun: "change" });
  },
});
