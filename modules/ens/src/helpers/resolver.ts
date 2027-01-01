import { defineValueHelper, ne, orStop, read } from "@evmcrispr/sdk/onchain";
import { zeroAddress } from "viem";
import { mainnet } from "viem/chains";
import type Ens from "..";
import { registryMap, requireAddress } from "../addresses";
import { registered } from "../registered";
import { getNode, registryAbi } from "../utils";

export default defineValueHelper<Ens>({
  name: "resolver",
  batchable: false,
  description: "Resolver contract address of an ENS name.",
  compileDescription:
    "Mainnet only, since an assertion reads the chain it runs on, and a name with no resolver reads as the zero address.",
  returnType: "address",
  args: [
    {
      name: "name",
      type: "string",
      description: "ENS name (e.g. vitalik.eth)",
    },
  ],
  fixed: ["name"],
  chain: mainnet.id,
  // The resolver the name itself has in its registry, not one inherited from
  // an ancestor. The Universal Resolver does not name it: since ENS v2 it
  // answers its v1 bridge (ENSV1Resolver) for every v1 name, a contract
  // that only resolves through ENSIP-10 and that a record is not set on.
  value: ({ name }) => {
    const registry = requireAddress(registryMap, mainnet.id, "ENS");
    const resolver = registered(
      name,
      "getResolver",
      read(registry, registryAbi, "resolver", [getNode(name)]),
    );
    return orStop(
      resolver,
      ne(resolver, zeroAddress),
      `no resolver found for ${name}`,
    );
  },
});
