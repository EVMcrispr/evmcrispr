import { defineCommand, encodeAction, phrase } from "@evmcrispr/sdk";
import type Superfluid from "..";
import { GDA_FORWARDER } from "../addresses";
import { requireCore } from "../utils/protocol";

export default defineCommand<Superfluid>({
  smartSupport: { kind: "runtime" },
  name: "claim",
  description:
    "Claim all accrued earnings from a GDA pool without connecting to it. Anyone can trigger the claim; the tokens always go to the member.",
  args: [
    { name: "from", type: "keyword" },
    {
      name: "pool",
      runtime: true,
      type: "address",
      description: "GDA pool address",
    },
  ],
  opts: [
    {
      name: "for",
      runtime: true,
      type: "address",
      description: "Member to claim for (defaults to the connected account)",
    },
  ],
  async run(module, { pool }, { opts, report }) {
    await requireCore(module);
    const account = await module.getSender();
    const member = opts.for ?? account;
    return report
      .task(phrase("Claim from the pool $pool", { pool }))
      .send(
        "claim",
        encodeAction(GDA_FORWARDER, "claimAll(address,address,bytes)", [
          pool,
          member,
          "0x",
        ]),
        { noun: "claim" },
      );
  },
});
