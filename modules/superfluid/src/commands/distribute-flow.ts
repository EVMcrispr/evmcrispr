import { defineCommand, encodeAction, phrase, unwrap } from "@evmcrispr/sdk";
import type Superfluid from "..";
import { GDA_FORWARDER } from "../addresses";
import { rateText } from "../utils/phrases";
import { requireCore } from "../utils/protocol";
import { parseFlowRateOrZero } from "../utils/rate";
import { resolveSuperToken } from "../utils/supertoken";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "distribute-flow",
  description:
    "Stream a SuperToken to all members of a GDA pool, split pro-rata to their units as they change over time. Rates are wei per second — use a rate literal like 1000e18/mo; a rate of 0 stops the distribution flow. Like any stream, it locks a buffer deposit from the distributor.",
  args: [
    {
      name: "rate",
      type: "number",
      explicitZero: true,
      runtime: true,
      description:
        "Flow rate in wei per second (e.g. 1000e18/mo), or 0 to stop",
    },
    {
      name: "token",
      type: "supertoken",
      description: "SuperToken symbol (e.g. USDCx) or address",
    },
    { name: "to", type: "keyword" },
    {
      name: "pool",
      type: "address",
      runtime: true,
      description: "GDA pool address",
    },
  ],
  opts: [
    {
      name: "from",
      type: "address",
      runtime: true,
      description:
        "Distributor account (defaults to the connected account; pools only accept third-party distributors when created with --open-distribution)",
    },
  ],
  async run(
    module: Superfluid,
    { rate, token: tokenArg, pool: poolArg },
    { opts, report },
  ) {
    const token = String(tokenArg);
    const pool = unwrap(poolArg);

    await requireCore(module);
    const superToken = await resolveSuperToken(module, token);
    const flowRate = parseFlowRateOrZero(rate, "<rate>", module);
    const account = await module.getSender();
    const from = unwrap(opts.from) ?? account;
    return report
      .task(
        phrase("Distribute $rate to the pool $pool", {
          rate: rateText(superToken, flowRate),
          pool,
        }),
      )
      .send(
        "distribute",
        encodeAction(
          GDA_FORWARDER,
          "distributeFlow(address,address,address,int96,bytes)",
          [superToken, from, pool, flowRate, "0x"],
        ),
        { noun: "distribution" },
      );
  },
});
