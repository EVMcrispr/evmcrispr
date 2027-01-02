import {
  defineCommand,
  encodeAction,
  phrase,
  tokenAmount,
  unwrap,
} from "@evmcrispr/sdk";
import { isRuntimeValue, parseAmount } from "@evmcrispr/sdk/onchain";
import type Superfluid from "..";
import { GDA_FORWARDER } from "../addresses";
import { requireCore } from "../utils/protocol";
import { resolveSmartSuperToken } from "../utils/supertoken";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "distribute",
  description:
    "Distribute a SuperToken amount instantly to all members of a GDA pool, pro-rata to their units. The actual amount may round down slightly so every unit receives the same integer share.",
  args: [
    {
      name: "amount",
      type: "number",
      runtime: true,
      description: "Amount to distribute, in base units (18 decimals)",
    },
    {
      name: "token",
      runtime: true,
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
    { amount, token: tokenArg, pool: poolArg },
    { opts, report },
  ) {
    const token = isRuntimeValue(tokenArg) ? tokenArg : String(tokenArg);
    const pool = unwrap(poolArg);

    await requireCore(module);
    const superToken = await resolveSmartSuperToken(module, token);
    const parsed = parseAmount(amount, module);
    const account = await module.getSender();
    const from = unwrap(opts.from) ?? account;
    return report
      .task(
        phrase("Distribute $amount to the pool $pool", {
          amount: tokenAmount(superToken, parsed),
          pool,
        }),
      )
      .send(
        "distribute",
        encodeAction(
          GDA_FORWARDER,
          "distribute(address,address,address,uint256,bytes)",
          [superToken, from, pool, parsed, "0x"],
        ),
        { noun: "distribution" },
      );
  },
});
