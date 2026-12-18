import { defineCommand, words } from "@evmcrispr/sdk";
import type Eez from "..";
import { eezConfig, ensureProxy, remoteLabel } from "../utils/eez";

export default defineCommand<Eez>({
  smartSupport: {
    kind: "static",
    reason:
      "The destination chain and proxy address are derived at build time.",
  },
  name: "deploy-proxy",
  description:
    "Create the cross-chain proxy on the current chain for a contract on another EEZ rollup. Does nothing if it already exists.",
  args: [
    {
      name: "target",
      type: "address",
      description: "Contract address on the other rollup",
    },
  ],
  opts: [
    {
      name: "chain",
      type: ["string", "number"],
      description:
        "Chain the target lives on (`--chain chiadoX`), or a bare rollup id. Defaults to the other side of the current chain.",
    },
  ],
  async run(module, { target }, { opts, report }) {
    const config = await eezConfig(module);
    const { proxy, rollupId, actions } = await ensureProxy(
      module,
      config,
      target,
      opts.chain,
    );
    const where = `${remoteLabel(config, rollupId)} contract ${target}`;
    if (actions.length === 0) {
      report.note(
        words`Cross-chain proxy for ${where} already exists at ${proxy} on ${words.chain(config.chainId)}`,
      );
      return;
    }
    return report
      .task(words`Create the cross-chain proxy ${proxy}`)
      .send("create the proxy", actions, { noun: "creation" });
  },
});
