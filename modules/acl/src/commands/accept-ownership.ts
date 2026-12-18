import { defineCommand, encodeAction } from "@evmcrispr/sdk";
import type AccessControl from "..";
import { named } from "../named";

export default defineCommand<AccessControl>({
  smartSupport: { kind: "runtime" },
  name: "accept-ownership",
  description:
    "Accept a pending ownership transfer of an Ownable2Step contract. Must be sent by the pending owner.",
  args: [
    {
      name: "contract",
      type: "address",
      runtime: true,
      description: "Ownable2Step contract address",
    },
  ],
  async run(_module, { contract }, { report }) {
    return named(
      report,
      encodeAction(contract, "acceptOwnership()", []),
      "Accept the ownership of",
      contract,
      { does: "accept it", noun: "acceptance" },
    );
  },
});
