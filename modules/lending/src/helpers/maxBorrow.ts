import { defineValueHelper, plainOnly } from "@evmcrispr/sdk/onchain";
import type Lending from "..";
import { notOnchain, requireRead, resolveAdapter } from "../adapters/registry";

export default defineValueHelper<Lending>({
  name: "maxBorrow",
  batchable: false,
  description:
    "How much of a token an account can still borrow against its current collateral, in base units of the token.",
  compileDescription:
    "Aave-style markets only — CompoundV3 prices collateral by walking every listed asset, which has no on-chain form; a zero oracle price reads as 0.",
  returnType: "number",
  args: [
    { name: "account", type: "address", description: "Account to inspect" },
    {
      name: "token",
      type: "address",
      description: "Token to borrow (use @token(SYM))",
    },
    {
      name: "adapter",
      type: "lending-adapter",
      optional: true,
      description:
        "Lending protocol: AaveV3, Spark or CompoundV3 (default: the best available on the chain)",
    },
  ],
  fixed: ["token", "adapter"],
  value: async ({ account, token, adapter }, module) => {
    const resolved = await resolveAdapter(module, adapter);
    const chainId = await module.getChainId();
    const value = resolved.maxBorrowValue;
    if (value) return value(module, chainId, account, token);
    const read = requireRead(resolved, "maxBorrow");
    return plainOnly(
      [account],
      (known) => read(module, chainId, known, token),
      notOnchain(resolved, "maxBorrow"),
    );
  },
});
