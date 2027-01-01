import { ErrorException } from "@evmcrispr/sdk";
import { defineValueHelper } from "@evmcrispr/sdk/onchain";
import type Lending from "..";
import { requireRead, resolveAdapter } from "../adapters/registry";
import type { RateSide } from "../adapters/types";

function rateSide(side: unknown): RateSide {
  if (side !== "supply" && side !== "borrow") {
    throw new ErrorException(
      `<side> must be \`supply\` or \`borrow\`, got ${side}`,
    );
  }
  return side;
}

export default defineValueHelper<Lending>({
  name: "apy",
  batchable: false,
  description:
    "Current APY of a lending-market reserve as a decimal fraction (2.04% is 0.0204), compounded the way the protocol accrues. Pass `supply` for the deposit rate or `borrow` for the variable borrow rate.",
  returnType: "number",
  args: [
    {
      name: "token",
      type: "address",
      description: "Reserve token to inspect (use @token(SYM))",
    },
    {
      name: "side",
      type: "string",
      description:
        "`supply` for the deposit rate, `borrow` for the borrow rate",
    },
    {
      name: "adapter",
      type: "lending-adapter",
      optional: true,
      description:
        "Lending protocol: AaveV3, Spark or CompoundV3 (default: the best available on the chain)",
    },
  ],
  fixed: ["token", "side", "adapter"],
  value: async ({ token, side, adapter }, module) => {
    const resolved = await resolveAdapter(module, adapter);
    const read = requireRead(resolved, "apy");
    return read(module, await module.getChainId(), token, rateSide(side));
  },
});
