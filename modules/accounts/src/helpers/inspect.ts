import { defineHelper } from "@evmcrispr/sdk";
import type Accounts from "..";
import { clients } from "../actions";
import { inspectAccount } from "../inspect";

export default defineHelper<Accounts>({
  name: "inspect",
  description:
    "Read ERC-7579 capabilities and verify a supported account and its signing authority as JSON.",
  returnType: "string",
  batchable: false,
  args: [
    { name: "address", type: "address", description: "Account address" },
    {
      name: "validator",
      type: "address",
      optional: true,
      description: "Require this validator instead of the default authority",
    },
  ],
  async run(module, { address, validator }) {
    const report = await inspectAccount(
      clients(await module.getClient()).rpc,
      await module.getChainId(),
      address,
      validator,
    );
    return JSON.stringify(report, null, 2);
  },
});
