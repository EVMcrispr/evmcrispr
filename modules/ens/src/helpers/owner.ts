import {
  defineValueHelper,
  eq,
  ne,
  orStop,
  read,
  when,
} from "@evmcrispr/sdk/onchain";
import { zeroAddress } from "viem";
import { mainnet } from "viem/chains";
import type Ens from "..";
import { nameWrapperMap, registryMap, requireAddress } from "../addresses";
import { registered } from "../registered";
import { getNode, nameWrapperAbi, registryAbi } from "../utils";

export default defineValueHelper<Ens>({
  name: "owner",
  batchable: false,
  description:
    "Owner of an ENS name (the real owner when the name is wrapped).",
  compileDescription:
    "Mainnet only, since an assertion reads the chain it runs on, and an unowned name reads as the zero address rather than an error.",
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
  value: ({ name }) => {
    const registry = requireAddress(registryMap, mainnet.id, "ENS");
    const wrapper = requireAddress(nameWrapperMap, mainnet.id, "NameWrapper");
    const node = getNode(name);
    // The registry says that a wrapped name is the wrapper's, which knows
    // whose it is.
    const holder = read(registry, registryAbi, "owner", [node]);
    const v1 = when(
      eq(holder, wrapper),
      read(wrapper, nameWrapperAbi, "ownerOf", [BigInt(node)]),
      holder,
    );
    const owner = registered(name, "getOwner", v1);
    return orStop(owner, ne(owner, zeroAddress), `no owner found for ${name}`);
  },
});
