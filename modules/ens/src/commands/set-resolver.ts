import type { Action } from "@evmcrispr/sdk";
import { defineCommand, encodeAction, phrase, unwrap } from "@evmcrispr/sdk";
import type Ens from "..";
import { nameWrapperMap, registryMap, requireAddress } from "../addresses";
import { v2Name } from "../ethRegistry";
import { assertSupportedChain, getNode, isWrapped } from "../utils";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "set-resolver",
  description: "Set the resolver contract of an ENS name.",
  args: [
    { name: "name", type: "string", description: "ENS name (e.g. mydao.eth)" },
    {
      name: "resolver",
      runtime: true,
      type: "address",
      description: "Resolver address",
    },
  ],
  async run(
    module: Ens,
    { name: { value: name }, resolver: resolverArg },
    { report },
  ) {
    const resolver = unwrap(resolverArg);

    const chainId = await module.getChainId();
    assertSupportedChain(chainId);
    const client = await module.getClient();
    const v2 = await v2Name(client, chainId, name);
    const send = (actions: Action | Action[]) =>
      report
        .task(
          phrase("Set the resolver of $name to $contract", {
            name,
            contract: resolver,
          }),
        )
        .send("set the resolver", actions, { noun: "change" });

    if (v2) {
      // ENSv2: the name's resolver is set on its registry token, by an
      // account with the set-resolver role (the owner gets it at registration).
      return send(
        encodeAction(v2.registry, "setResolver(uint256,address)", [
          v2.tokenId,
          resolver,
        ]),
      );
    }
    const node = getNode(name);
    const target = (await isWrapped(client, chainId, node))
      ? requireAddress(nameWrapperMap, chainId, "NameWrapper")
      : requireAddress(registryMap, chainId, "registry");
    return send(
      encodeAction(target, "setResolver(bytes32,address)", [node, resolver]),
    );
  },
});
