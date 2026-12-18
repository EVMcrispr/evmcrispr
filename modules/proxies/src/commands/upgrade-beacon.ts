import {
  defineCommand,
  ErrorException,
  encodeAction,
  fieldItem,
  words,
} from "@evmcrispr/sdk";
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
    { name: "to", type: "command", description: "Keyword `to`" },
    {
      name: "implementation",
      type: "address",
      runtime: true,
      description: "New implementation address",
    },
  ],
  completions: { to: () => [fieldItem("to")] },
  async run(_module, { beacon, to, implementation }, { report }) {
    if (to !== "to") {
      throw new ErrorException(`expected keyword "to", got "${to}"`);
    }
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
