import type { Action } from "@evmcrispr/sdk";
import {
  defineCommand,
  encodeAction,
  normalizeEnsName,
  phrase,
  unwrap,
} from "@evmcrispr/sdk";

import { parseAbi } from "viem";
import type Ens from "..";
import { requireAddress, reverseRegistrarMap } from "../addresses";
import { assertSupportedChain } from "../utils";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "set-primary-name",
  description:
    "Set the primary ENS name (reverse record) of the calling account.",
  args: [
    { name: "name", type: "string", description: "ENS name (e.g. mydao.eth)" },
  ],
  opts: [
    {
      name: "for",
      type: "address",
      runtime: true,
      description:
        "Set the primary name of this contract instead (the caller must be the contract, its Ownable owner, or an approved operator)",
    },
  ],
  async run(module: Ens, { name: { value: name } }, { opts, report }) {
    const forValue = unwrap(opts.for);
    const chainId = await module.getChainId();
    assertSupportedChain(chainId);
    const reverseRegistrar = requireAddress(
      reverseRegistrarMap,
      chainId,
      "ReverseRegistrar",
    );
    const normalized = normalizeEnsName(name);
    const send = (actions: Action | Action[]) =>
      report
        .task(
          phrase('Set "$name" as the primary name$owner', {
            name: normalized,
            owner: forValue
              ? phrase(" of $account", { account: forValue })
              : "",
          }),
        )
        .send("set the primary name", actions, { noun: "change" });

    if (forValue) {
      const client = await module.getClient();
      const defaultResolver = await client.readContract({
        address: reverseRegistrar,
        abi: parseAbi(["function defaultResolver() view returns (address)"]),
        functionName: "defaultResolver",
      });
      return send(
        encodeAction(
          reverseRegistrar,
          "setNameForAddr(address,address,address,string)",
          [forValue, await module.getSender(), defaultResolver, normalized],
        ),
      );
    }

    return send(
      encodeAction(reverseRegistrar, "setName(string)", [normalized]),
    );
  },
});
