import type { Action } from "@evmcrispr/sdk";
import {
  defineCommand,
  encodeAction,
  normalizeEnsName,
  phrase,
} from "@evmcrispr/sdk";
import { labelhash } from "viem";
import type Ens from "..";
import { nameWrapperMap, requireAddress } from "../addresses";
import { refuseV2 } from "../ethRegistry";
import { assertSupportedChain, eth2LDLabel, getNode, isEth2LD } from "../utils";

export default defineCommand({
  smartSupport: {
    kind: "static",
    reason:
      "The name selects a registrar/wrapper route and is normalized at build time.",
  },
  name: "unwrap",
  experimental: true,
  description: "Unwrap an ENS name from the NameWrapper.",
  args: [
    {
      name: "name",
      type: "string",
      description: "Wrapped ENS name (e.g. mydao.eth)",
    },
  ],
  async run(module: Ens, { name: { value: name } }, { report }) {
    const chainId = await module.getChainId();
    assertSupportedChain(chainId);
    await refuseV2(await module.getClient(), chainId, name, "ens:unwrap");
    const nameWrapper = requireAddress(nameWrapperMap, chainId, "NameWrapper");
    const owner = await module.getSender();
    const send = (actions: Action | Action[]) =>
      report
        .task(phrase("Unwrap $name", { name }))
        .send("unwrap the name", actions, { noun: "unwrap" });

    if (isEth2LD(name)) {
      return send(
        encodeAction(nameWrapper, "unwrapETH2LD(bytes32,address,address)", [
          labelhash(eth2LDLabel(name)),
          owner,
          owner,
        ]),
      );
    }

    const labels = normalizeEnsName(name).split(".");
    const parentNode = getNode(labels.slice(1).join("."));
    return send(
      encodeAction(nameWrapper, "unwrap(bytes32,bytes32,address)", [
        parentNode,
        labelhash(labels[0]),
        owner,
      ]),
    );
  },
});
