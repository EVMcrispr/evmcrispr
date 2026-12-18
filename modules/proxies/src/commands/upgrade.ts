import type { Action } from "@evmcrispr/sdk";
import {
  defineCommand,
  ErrorException,
  encodeAction,
  fieldItem,
  words,
} from "@evmcrispr/sdk";
import { smartFunctionData } from "@evmcrispr/sdk/onchain";
import { type AbiFunction, parseAbiItem } from "viem";
import type Proxies from "..";
import { ADMIN_SLOT, IMPLEMENTATION_SLOT, readSlotAddress } from "../utils";

export default defineCommand<Proxies>({
  smartSupport: { kind: "runtime" },
  name: "upgrade",
  description:
    "Upgrade an ERC-1967 proxy to a new implementation, detecting whether it is a transparent proxy (upgraded through its ProxyAdmin) or a UUPS proxy (upgraded through itself). Optionally calls an initializer on the new implementation.",
  args: [
    { name: "proxy", type: "address", description: "Proxy address" },
    { name: "to", type: "command", description: "Keyword `to`" },
    {
      name: "implementation",
      runtime: true,
      type: "address",
      description: "New implementation address",
    },
    {
      name: "signature",
      type: "write-abi",
      description:
        "Function to call on the new implementation after upgrading (e.g. a reinitializer)",
      optional: true,
    },
    {
      name: "params",
      runtime: true,
      type: "any",
      description: "Arguments matching the signature types",
      rest: true,
    },
  ],
  completions: { to: () => [fieldItem("to")] },
  async run(
    module,
    { proxy, to, implementation, signature, params },
    { report },
  ) {
    if (to !== "to") {
      throw new ErrorException(`expected keyword "to", got "${to}"`);
    }
    const data = signature
      ? smartFunctionData(module, {
          abi: [
            parseAbiItem(
              String(signature).startsWith("function ")
                ? String(signature)
                : `function ${signature}`,
            ) as AbiFunction,
          ],
          functionName: signature.replace(/^function\s+/, "").split("(")[0],
          args: params ?? [],
        })
      : "0x";

    const client = await module.getClient();
    const send = (actions: Action | Action[]) =>
      report
        .task(
          words`Upgrade ${words.or(proxy, "the proxy")} to ${words.or(implementation, "a new implementation")}`,
        )
        .send("upgrade the proxy", actions, { noun: "upgrade" });

    const admin = await readSlotAddress(client, proxy, ADMIN_SLOT);
    if (admin) {
      const adminCode = await client.getCode({ address: admin });
      if (adminCode && adminCode !== "0x") {
        // Transparent proxy owned by a ProxyAdmin contract
        return send(
          encodeAction(admin, "upgradeAndCall(address,address,bytes)", [
            proxy,
            implementation,
            data,
          ]),
        );
      }
      // Transparent proxy administered directly by an EOA (pre-v5 setups):
      // the admin calls the proxy itself
      return send(
        encodeAction(proxy, "upgradeToAndCall(address,bytes)", [
          implementation,
          data,
        ]),
      );
    }

    const currentImplementation = await readSlotAddress(
      client,
      proxy,
      IMPLEMENTATION_SLOT,
    );
    if (currentImplementation) {
      // UUPS proxy: the upgrade function lives in the implementation
      return send(
        encodeAction(proxy, "upgradeToAndCall(address,bytes)", [
          implementation,
          data,
        ]),
      );
    }

    throw new ErrorException(
      `${proxy} is not an ERC-1967 proxy (its admin and implementation slots are empty)`,
    );
  },
});
