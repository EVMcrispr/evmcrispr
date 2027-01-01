import { defineCommand, encodeAction, phrase, unwrap } from "@evmcrispr/sdk";
import type Superfluid from "..";
import { GDA_FORWARDER } from "../addresses";
import { requireCore } from "../utils/protocol";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "connect-pool",
  description:
    "Connect the sender to a GDA pool so pool earnings count toward the real-time balance automatically. Disconnected members still accrue but must claim explicitly.",
  args: [
    {
      name: "pool",
      runtime: true,
      type: "address",
      description: "GDA pool address",
    },
  ],
  async run(module: Superfluid, { pool: poolArg }, { report }) {
    const pool = unwrap(poolArg);

    await requireCore(module);
    return report
      .task(phrase("Connect to the pool $pool", { pool }))
      .send(
        "connect to the pool",
        encodeAction(GDA_FORWARDER, "connectPool(address,bytes)", [pool, "0x"]),
        { noun: "connection" },
      );
  },
});
