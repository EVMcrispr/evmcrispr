import { defineHelper } from "@evmcrispr/sdk";
import {
  inspectErc8286,
  pinAccountReads,
} from "@evmcrispr/sdk/onchain/compiler";
import { getAddress } from "viem";
import type Frames from "..";
import { referenceAccountHash } from "../addresses";
import { frameAccount8286Abi } from "../contracts/artifacts";
import { checkedDirect, referenceScheme } from "../reference-checks";

export default defineHelper<Frames>({
  name: "inspect",
  description:
    "Read ERC-8286 frame modes, route, installed validators and reference signers as JSON.",
  returnType: "string",
  batchable: false,
  args: [
    { name: "address", type: "address", description: "Account address" },
    {
      name: "validator",
      type: "address",
      optional: true,
      description:
        "Check this validator even if the account cannot enumerate validators",
    },
  ],
  async run(module, { address, validator }) {
    const snapshot = await pinAccountReads(
      await module.getClient(),
      await module.getChainId(),
      module.context.signal,
    );
    const report = await inspectErc8286(snapshot, address, validator);
    if (report.accountCodeHash !== referenceAccountHash(address))
      return JSON.stringify(report, null, 2);
    const validators = await Promise.all(
      report.validators.map(async (pin) => {
        const scheme = referenceScheme(pin.address);
        if (!pin.installed || !scheme) return pin;
        if (!(await checkedDirect(snapshot.client, pin.address, "validator")))
          return pin;
        const config = await snapshot.client.readContract({
          address,
          abi: frameAccount8286Abi,
          functionName: "validatorConfig",
          args: [pin.address],
        });
        const signer =
          scheme === "leanSPHINCS"
            ? config
            : getAddress(`0x${config.slice(-40)}`);
        return { ...pin, scheme, signer };
      }),
    );
    return JSON.stringify({ ...report, validators }, null, 2);
  },
});
