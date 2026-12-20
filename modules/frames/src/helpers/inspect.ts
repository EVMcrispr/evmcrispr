import { defineHelper } from "@evmcrispr/sdk";
import {
  inspectErc8286,
  pinAccountReads,
} from "@evmcrispr/sdk/onchain/compiler";
import type Frames from "..";

export default defineHelper<Frames>({
  name: "inspect",
  description:
    "Read ERC-8286 frame modes, route and validator installation as JSON.",
  returnType: "string",
  batchable: false,
  args: [
    { name: "address", type: "address", description: "Account address" },
    {
      name: "validator",
      type: "address",
      optional: true,
      description:
        "Check this validator even if the account cannot enumerate validators",
    },
  ],
  async run(module, { address, validator }) {
    const snapshot = await pinAccountReads(
      await module.getClient(),
      await module.getChainId(),
      module.context.signal,
    );
    const report = await inspectErc8286(snapshot, address, validator);
    return JSON.stringify(report, null, 2);
  },
});
