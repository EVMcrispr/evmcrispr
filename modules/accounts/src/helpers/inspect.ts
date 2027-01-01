import { defineHelper } from "@evmcrispr/sdk";
import { isAddressEqual } from "viem";
import type Accounts from "..";
import { inspectAccount } from "../inspect";
import { authority, checkInfo, nativeClient, request } from "../native-client";

export default defineHelper<Accounts>({
  name: "inspect",
  description:
    "Read ERC-7579 capabilities and verify a supported account and its signing authority as JSON.",
  returnType: "string",
  batchable: false,
  args: [
    { name: "address", type: "address", description: "Account address" },
    {
      name: "validator",
      type: "address",
      optional: true,
      description: "Require this validator instead of the default authority",
    },
  ],
  async run(module, { address, validator }) {
    const config = module.native;
    const chainId = await module.getChainId();
    if (config && chainId !== 31337)
      throw Error("Local Frames requires chain 31337");
    const report = await inspectAccount(
      config ? nativeClient(config) : await module.getClient(),
      chainId,
      address,
      validator,
      module.context.signal,
    );
    if (!config) return JSON.stringify(report, null, 2);
    const info = await request(
      config,
      "native_info",
      [config.sessionId],
      module.context.signal,
    );
    checkInfo(config, info);
    if (String(info.revision) !== report.erc8286.blockNumber)
      throw Error("Session revision changed during inspection");
    const blockers: string[] = [];
    const wallet = isAddressEqual(info.account, address);
    if (!wallet) blockers.push("Address is not the session wallet");
    else if (!report.deployed || report.migration.balanceWei !== info.balance)
      blockers.push("Session wallet code or balance does not match");
    if (
      validator &&
      (!info.validator || !isAddressEqual(info.validator, validator))
    )
      blockers.push("Validator is not qualified for this session wallet");
    const framesAvailable = !blockers.length;
    return JSON.stringify(
      {
        ...report,
        migration: {
          ...report.migration,
          native: {
            ...(wallet
              ? info
              : { sessionId: info.sessionId, revision: info.revision }),
            authority: framesAvailable ? authority(info, validator) : null,
          },
          framesAvailable,
          blockers,
          classification: framesAvailable ? "native-local" : "unverified",
          evidence: {
            scope: "session",
            version: 1,
            clientReplay: framesAvailable ? "verified" : "unverified",
          },
          nextStep: framesAvailable
            ? "Review payments with --via frames on this local session."
            : "Resolve the local session blockers before review.",
        },
      },
      null,
      2,
    );
  },
});
