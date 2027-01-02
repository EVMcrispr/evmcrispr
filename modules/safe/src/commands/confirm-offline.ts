import { defineCommand } from "@evmcrispr/sdk";
import type Safe from "..";
import {
  acceptSafeInput,
  assertSafeVersion,
  classifySafeInput,
  fetchQueuedSignable,
} from "../utils";
import { ALLOW_OPTS, HASH_OPT } from "../utils/assess";
import { gateSignable } from "../utils/gate";
import { walletSignSafeSignable } from "../utils/nested";
import { stringifySafeTransaction } from "../utils/offline";
import { bindSafeOutput, expectHash } from "../utils/signables";

export default defineCommand({
  smartSupport: {
    kind: "incompatible",
    reason:
      "This command performs an immediate wallet, RPC, external-service or control-flow operation and cannot run inside an atomic batch.",
  },
  name: "confirm-offline",
  description:
    "Sign a Safe transaction or Safe message as an owner, or through an owner Safe, and bind the signed JSON to a variable without posting it to the Safe Transaction Service.",
  batchable: false,
  args: [
    {
      name: "variable",
      type: "variable",
      description: "Variable that receives the signed JSON",
    },
    { name: "safe", type: "address", description: "Safe address" },
    {
      name: "signable",
      type: ["bytes32", "string"],
      description:
        "Safe transaction or Safe message JSON, or the hash of one queued on the service (exported with its confirmations)",
    },
  ],
  opts: [
    {
      name: "message",
      type: "bool",
      description: "The hash is a safeMessageHash, not a safeTxHash",
    },
    {
      name: "via",
      type: "address",
      description:
        "Owner Safe to sign through, when you own several owner Safes",
    },
    HASH_OPT,
    ...ALLOW_OPTS,
  ],
  async run(
    module: Safe,
    { variable, safe: { value: safe }, signable: arg },
    { opts, interpreters, report },
  ) {
    const chainId = await module.getChainId();
    const input = classifySafeInput(arg, {
      chainId,
      safe,
      message: opts.message,
    });
    acceptSafeInput(
      input,
      ["signable", "txHash", "messageHash"],
      "safe:confirm-offline",
    );
    await assertSafeVersion(await module.getClient(), safe);
    const signable =
      input.kind === "signable"
        ? input.signable
        : (await fetchQueuedSignable(module, chainId, safe, input)).signable;
    expectHash(signable, opts.hash);
    // Competing transactions are only known to the service.
    await gateSignable(module, signable, opts, "safe:confirm-offline", {
      report,
      competing: input.kind === "txHash",
    });
    const signed = await walletSignSafeSignable(
      module,
      interpreters,
      report,
      signable,
      "safe:confirm-offline",
      { via: opts.via?.value },
    );
    const output = stringifySafeTransaction(signed);
    bindSafeOutput(module, variable, output, interpreters.simulation);
    report.exact("Signed Safe transaction", output);
  },
});
