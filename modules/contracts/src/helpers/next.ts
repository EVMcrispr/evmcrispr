import { address, defineHelper } from "@evmcrispr/sdk";
import type Contracts from "..";

export default defineHelper({
  name: "next",
  batchable: false,
  description: "Predict the next contract address deployed by a given account.",
  returnType: "address",
  args: [
    { name: "creator", type: "address", description: "Deployer address" },
    {
      name: "offset",
      type: "number",
      description: "Nonce offset from current",
      optional: true,
    },
  ],
  async run(module: Contracts, { creator: { value: creator }, offset = 0 }) {
    return address(
      await module.predictNextAddress(creator, Number(offset ?? 0)),
    );
  },
});
