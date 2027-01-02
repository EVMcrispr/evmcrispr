import { dataOf, ErrorException } from "@evmcrispr/sdk";
import {
  defineValueHelper,
  eq,
  orStop,
  read,
  when,
} from "@evmcrispr/sdk/onchain";
import { mainnet } from "viem/chains";
import { nameWrapperMap, registryMap, requireAddress } from "../addresses";
import { v2Name } from "../ethRegistry";
import { decodeFuses } from "../fuses";
import { ensClient, getNode, nameWrapperAbi, registryAbi } from "../utils";

export default defineValueHelper({
  name: "fuses.of",
  experimental: true,
  batchable: false,
  description: "Burned fuse names of a wrapped ENS name.",
  compileDescription:
    "Mainnet only; reads the raw fuse bitmap (compare against @ens:fuses) rather than decoded names, and an unwrapped name reads as 0 instead of erroring.",
  facesDiffer:
    "off-chain it is the names of the fuses, and on-chain their bitmap",
  returnType: "array",
  args: [{ name: "name", type: "string", description: "Wrapped ENS name" }],
  fixed: ["name"],
  chain: mainnet.id,
  value: async ({ name: { value: name } }, module) => {
    if (await v2Name(await ensClient(module), mainnet.id, name))
      throw new ErrorException(
        `${name} is an ENSv2 name: it has roles, not fuses`,
      );
    const wrapper = requireAddress(nameWrapperMap, mainnet.id, "NameWrapper");
    const registry = requireAddress(registryMap, mainnet.id, "ENS");
    const node = getNode(name);
    // The wrapper keeps the fuses of a name that has left it.
    const wrapped = eq(read(registry, registryAbi, "owner", [node]), wrapper);
    const fuses = read(wrapper, nameWrapperAbi, "getData", [BigInt(node)], {
      word: "fuses",
    });
    return orStop(when(wrapped, fuses, 0n), wrapped, `${name} is not wrapped`);
  },
  show: (fuses) => dataOf(decodeFuses(Number(fuses))),
});
