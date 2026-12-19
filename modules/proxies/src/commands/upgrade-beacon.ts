import { defineCommand, encodeAction, words } from "@evmcrispr/sdk";
import type Proxies from "..";

export default defineCommand<Proxies>({
  smartSupport: { kind: "runtime" },
  name: "upgrade-beacon",
  description:
    "Upgrade an UpgradeableBeacon to a new implementation, upgrading every beacon proxy that points to it at once.",
  args: [
    {
      name: "beacon",
      type: "address",
      runtime: true,
      description: "UpgradeableBeacon address",
    },
    { name: "to", type: "keyword" },
    {
      name: "implementation",
      type: "address",
      runtime: true,
      description: "New implementation address",
    },
  ],
  async run(_module, { beacon, implementation }, { report }) {
    return report
      .task(
        words`Upgrade the beacon ${beacon} to ${words.or(implementation, "a new implementation")}`,
      )
      .send(
        "upgrade the beacon",
        encodeAction(beacon, "upgradeTo(address)", [implementation]),
        { noun: "upgrade" },
      );
  },
});
