import { defineCommand, ErrorException } from "@evmcrispr/sdk";
import type Contracts from "..";
import { isKnownSet, KNOWN_SETS, type KnownSetName } from "../known";
import { installKnownSets } from "../known/install";

export default defineCommand<Contracts>({
  smartSupport: {
    kind: "incompatible",
    reason: "Each contract is created now, by a transaction of its own.",
  },
  name: "install",
  description:
    "Put well-known contracts on the current chain at their canonical addresses, the ones missing only: the CREATE2 deployer, Multicall3, CreateX, the smart-batch executor, the assertions contracts, the ERC-4337 EntryPoint, Permit2 and Safe. Nothing is installed into an account.",
  args: [
    {
      name: "sets",
      type: "known-contracts",
      rest: true,
      description:
        "Sets to install: create2, multicall3, createx, smart-batches, assertions, entrypoint, permit2, safe",
    },
  ],
  batchable: false,
  async run(module, { sets = [] }, { interpreters }) {
    const names = (sets as string[]).map((name) => {
      if (!isKnownSet(name))
        throw new ErrorException(
          `unknown set ${name}: one of ${KNOWN_SETS.join(", ")}`,
        );
      return name as KnownSetName;
    });
    if (!names.length)
      throw new ErrorException(
        `name at least one set to install: ${KNOWN_SETS.join(", ")}`,
      );
    await installKnownSets(module, interpreters, names);
    return [];
  },
});
