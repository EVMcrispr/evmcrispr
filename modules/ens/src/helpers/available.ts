import { defineValueHelper, read } from "@evmcrispr/sdk/onchain";
import { mainnet } from "viem/chains";
import type Ens from "..";
import { ethRegistrarMap, requireAddress } from "../addresses";
import { ethRegistrarAbi } from "../ethRegistrar";
import { eth2LDLabel } from "../utils";

export default defineValueHelper<Ens>({
  name: "available",
  batchable: false,
  description:
    "Check whether a .eth name is available for registration (ENSv2's ETHRegistrar, which counts names still on ENS v1 as taken).",
  compileDescription:
    "Mainnet only: an assertion reads the chain it runs on, and ENS cannot be reached from another chain.",
  returnType: "bool",
  args: [
    {
      name: "name",
      type: "string",
      description: ".eth name or label (e.g. vitalik.eth or vitalik)",
    },
  ],
  fixed: ["name"],
  chain: mainnet.id,
  value: ({ name }) =>
    read(
      requireAddress(ethRegistrarMap, mainnet.id, "ETHRegistrar"),
      ethRegistrarAbi,
      "isAvailable",
      [name.includes(".") ? eth2LDLabel(name) : name],
    ),
});
