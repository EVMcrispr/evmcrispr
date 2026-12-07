import { defineCommand, ErrorException, sendInline } from "@evmcrispr/sdk";
import type Contracts from "..";
import { isKnownSet, KNOWN_SETS, type KnownSetName } from "../known";
import { hasCode, planInstall, replayData } from "../known/install";
import { ARACHNID_DEPLOYER } from "../known/types";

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
    const chainId = await module.getChainId();
    const client = await module.getClient();
    const plan = await planInstall(client, names);
    for (const name of plan.added)
      module.context.log(
        `The ${name} set is installed too: the others are deployed through it`,
      );

    for (const step of plan.steps) {
      const { contract } = step;
      if (step.kind === "present") {
        module.context.log(
          `${contract.name} is already at ${contract.address}`,
        );
        continue;
      }
      if (step.kind === "create2") {
        await sendInline(module, interpreters, {
          to: ARACHNID_DEPLOYER,
          data: replayData(step.contract),
          chainId,
        });
      } else {
        if (step.funding > 0n)
          await sendInline(module, interpreters, {
            to: step.contract.signer,
            value: step.funding,
            chainId,
          });
        await sendInline(module, interpreters, {
          type: "rpc",
          method: "eth_sendRawTransaction",
          params: [step.transaction.rawTransaction],
        });
      }
      if (!(await hasCode(client, contract.address)))
        throw new ErrorException(
          `${contract.name} is not at ${contract.address} after its creation was mined`,
        );
      module.context.log(`${contract.name} deployed at ${contract.address}`);
    }
    return [];
  },
});
