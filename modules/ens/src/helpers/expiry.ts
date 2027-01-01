import { defineValueHelper, gt, orStop, read } from "@evmcrispr/sdk/onchain";
import { labelhash, parseAbi } from "viem";
import { mainnet } from "viem/chains";
import type Ens from "..";
import { baseRegistrarMap, requireAddress } from "../addresses";
import { registered } from "../registered";
import { eth2LDLabel, isEth2LD } from "../utils";

const registrarAbi = parseAbi([
  "function nameExpires(uint256 id) view returns (uint256)",
]);

export default defineValueHelper<Ens>({
  name: "expiry",
  batchable: false,
  description: "Registration expiry timestamp of a .eth name.",
  compileDescription:
    "Mainnet only, since an assertion reads the chain it runs on, and an unregistered name reads as 0 rather than erroring.",
  returnType: "number",
  args: [
    {
      name: "name",
      type: "string",
      description: ".eth second-level name (e.g. vitalik.eth)",
    },
  ],
  fixed: ["name"],
  chain: mainnet.id,
  value: ({ name }) => {
    const registrar = requireAddress(
      baseRegistrarMap,
      mainnet.id,
      "BaseRegistrar",
    );
    // ENS v1 keeps expiries for .eth names only; a v1 subname has none.
    const v1 = isEth2LD(name)
      ? read(registrar, registrarAbi, "nameExpires", [
          BigInt(labelhash(eth2LDLabel(name))),
        ])
      : orStop(
          0n,
          false,
          `${name} is not a second-level .eth name (e.g. vitalik.eth)`,
        );
    const expiry = registered(name, "getExpiry", v1);
    return orStop(expiry, gt(expiry, 0n), `${name} is not registered`);
  },
});
