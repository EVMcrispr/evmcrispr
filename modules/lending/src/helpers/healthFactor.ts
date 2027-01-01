import { defineValueHelper } from "@evmcrispr/sdk/onchain";
import type Lending from "..";
import { requireRead, resolveAdapter } from "../adapters/registry";

export default defineValueHelper<Lending>({
  name: "healthFactor",
  batchable: false,
  description:
    "Health factor of an account's lending position: below 1 the position is liquidatable, and an account with no debt reads as effectively unbounded. Compare it directly, as in `>= 1.5`.",
  returnType: "number",
  args: [
    { name: "account", type: "address", description: "Account to inspect" },
    {
      name: "adapter",
      type: "lending-adapter",
      optional: true,
      description:
        "Lending protocol: AaveV3, Spark or CompoundV3 (default: the best available on the chain)",
    },
  ],
  fixed: ["adapter"],
  value: async ({ account, adapter }, module) => {
    const resolved = await resolveAdapter(module, adapter);
    const read = requireRead(resolved, "healthFactor");
    return read(module, await module.getChainId(), account);
  },
});
