import {
  defineHelper,
  address as evmlAddress,
  HelperFunctionError,
  rethrowUnanswered,
} from "@evmcrispr/sdk";
import {
  compileValue,
  orElse,
  read,
  readTarget,
  targetValue,
} from "@evmcrispr/sdk/onchain";
import { parseAbi } from "viem";
import type Proxies from "..";
import {
  BEACON_SLOT,
  beaconAbi,
  IMPLEMENTATION_SLOT,
  proxyAdminAbi,
  readSlotAddress,
  reportingAdmin,
} from "../utils";

const proxyAbi = parseAbi(["function beacon() view returns (address)"]);

export default defineHelper({
  name: "implementation",
  batchable: false,
  description:
    "Implementation address of an ERC-1967 proxy, following the beacon when the proxy is a beacon proxy.",
  compileDescription:
    "Resolves through the proxy's ProxyAdmin when one reports it, else an `implementation()` call or the beacon hop, so a slot-only proxy with no such admin reverts.",
  facesDiffer:
    "off-chain it reads the storage of the proxy, and on-chain it asks the contracts",
  returnType: "address",
  args: [{ name: "proxy", type: "address", description: "Proxy address" }],
  async run(module: Proxies, { proxy: { value: proxy } }, { node }) {
    const client = await module.getClient();

    const implementation = await readSlotAddress(
      client,
      proxy,
      IMPLEMENTATION_SLOT,
    );
    if (implementation) return evmlAddress(implementation);

    const beacon = await readSlotAddress(client, proxy, BEACON_SLOT);
    if (beacon) {
      return evmlAddress(
        await client.readContract({
          address: beacon,
          abi: beaconAbi,
          functionName: "implementation",
        }),
      );
    }

    throw new HelperFunctionError(
      node,
      `${proxy} is not an ERC-1967 proxy (its implementation and beacon slots are empty)`,
    );
  },
  compile: async (ctx, node) => {
    const target = await readTarget(ctx, "implementation!", node.args[0]);
    const proxy = targetValue(target);
    // A proxy that answers implementation() wins; otherwise its beacon is
    // asked. One that only has the ERC-1967 slot reverts on both: a contract
    // cannot read it, so that stays with the plain face.
    const asked = orElse(
      read(proxy, beaconAbi, "implementation"),
      read(read(proxy, proxyAbi, "beacon"), beaconAbi, "implementation"),
    );
    // A transparent proxy shows implementation() only to its admin. When
    // that admin is a ProxyAdmin that reports it (read while the script
    // builds, for a fixed proxy), it is asked first: it asks the proxy as
    // the admin, at assertion time. A proxy handed to another admin since
    // makes it revert, and the reads above are tried instead.
    const admin =
      typeof target === "string"
        ? await ctx.module
            .getClient()
            .then((client) => reportingAdmin(client, target))
            .catch((err) => {
              rethrowUnanswered(err);
              return undefined;
            })
        : undefined;
    return compileValue(
      ctx,
      admin
        ? orElse(
            read(admin, proxyAdminAbi, "getProxyImplementation", [proxy]),
            asked,
          )
        : asked,
    );
  },
});
