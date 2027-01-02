import {
  address,
  defineHelper,
  HelperFunctionError,
  resolveName,
} from "@evmcrispr/sdk";
import { createPublicClient } from "viem";
import { mainnet } from "viem/chains";
import type Std from "..";

export default defineHelper({
  name: "ens",
  batchable: false,
  description: "Resolve an ENS name to its address.",
  returnType: "address",
  args: [
    {
      name: "name",
      type: "string",
      description: "ENS name (e.g. `vitalik.eth`)",
    },
  ],
  async run(module: Std, { name: { value: name } }, { node }) {
    const client = createPublicClient({
      chain: mainnet,
      transport: module.getTransport(mainnet.id),
    });
    const addr = await resolveName(name, client);
    if (!addr) {
      throw new HelperFunctionError(node, `ENS name ${name} not found`);
    }
    return address(addr);
  },
});
