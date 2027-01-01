import { defineCommand, ErrorException, Num, phrase } from "@evmcrispr/sdk";
import { stringToHex } from "viem";
import type Semaphore from "..";
import { deriveIdentity, IDENTITY_MESSAGE } from "../utils/identity";

export default defineCommand({
  smartSupport: {
    kind: "incompatible",
    reason:
      "This command performs an immediate wallet, RPC, external-service or control-flow operation and cannot run inside an atomic batch.",
  },
  name: "identity",
  description:
    "Derive a Semaphore v4 identity and bind its public commitment to <variable>. The connected wallet signs a fixed message and the signature seeds the identity - deterministic per wallet, recoverable anywhere by re-signing. The secret never leaves module memory.",
  batchable: false,
  args: [
    {
      name: "variable",
      type: "variable",
      description: "Variable to bind the identity commitment to",
    },
  ],
  async run(module: Semaphore, { variable }, { interpreters, report }) {
    const { actionCallback, dispatch } = interpreters;
    if (!actionCallback || !dispatch) {
      throw new ErrorException(
        "semaphore:identity requires an execution context with wallet access",
      );
    }
    const account = await module.getConnectedAccount(true);
    const task = report.task("Semaphore identity");
    const seed = await task.ask("sign for it", {
      type: "wallet",
      method: "personal_sign",
      params: [stringToHex(IDENTITY_MESSAGE), account],
    });
    if (typeof seed !== "string" || !seed.startsWith("0x")) {
      throw new ErrorException(
        "semaphore:identity: the wallet did not return a signature",
      );
    }
    const identity = await deriveIdentity(seed);
    module.storeIdentity(identity);
    module.setVariable(variable, Num.fromBigInt(identity.commitment));
    task.done(
      phrase("Ready, commitment `$commitment`", {
        commitment: identity.commitment,
      }),
    );
  },
});
