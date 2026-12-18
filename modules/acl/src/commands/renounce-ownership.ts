import { defineCommand, encodeAction } from "@evmcrispr/sdk";
import type AccessControl from "..";
import { named } from "../named";

export default defineCommand<AccessControl>({
  smartSupport: { kind: "runtime" },
  name: "renounce-ownership",
  description:
    "Renounce ownership of an Ownable contract, leaving it without an owner and permanently disabling its onlyOwner functions.",
  args: [
    {
      name: "contract",
      type: "address",
      runtime: true,
      description: "Ownable contract address",
    },
  ],
  async run(_module, { contract }, { report }) {
    return named(
      report,
      encodeAction(contract, "renounceOwnership()", []),
      "Renounce the ownership of",
      contract,
      { does: "renounce it", noun: "renunciation" },
    );
  },
});
