import {
  chainNameForId,
  defineHelper,
  HelperFunctionError,
  text,
} from "@evmcrispr/sdk";
import type Ens from "..";

export default defineHelper({
  name: "coinType.decode",
  description:
    "Chain name of an ENSIP-11 coin type (the inverse of @ens:coinType).",
  returnType: "string",
  args: [
    {
      name: "coinType",
      type: "number",
      description: "ENSIP-11 coin type (e.g. 60, 2147483658)",
    },
  ],
  async run(_: Ens, { coinType }, { node }) {
    const value = Number(String(coinType));
    if (value === 60) return text("mainnet");
    if (value < 0x80000000 || value > 0xffffffff) {
      throw new HelperFunctionError(
        node,
        `coin type ${value} is not an ENSIP-11 EVM coin type`,
      );
    }
    const chainId = value & 0x7fffffff;
    return text(chainNameForId(chainId) ?? String(chainId));
  },
});
