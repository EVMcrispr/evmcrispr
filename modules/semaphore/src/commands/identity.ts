import {
  BindingsSpace,
  defineCommand,
  ErrorException,
  Num,
  words,
} from "@evmcrispr/sdk";
import type Semaphore from "..";
import { deriveIdentity, IDENTITY_MESSAGE } from "../utils/identity";

export default defineCommand<Semaphore>({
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
  async run(module, { variable }, { interpreters, report }) {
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
      params: [IDENTITY_MESSAGE, account],
    });
    if (typeof seed !== "string" || !seed.startsWith("0x")) {
      throw new ErrorException(
        "semaphore:identity: the wallet did not return a signature",
      );
    }
    const identity = await deriveIdentity(seed);
    module.storeIdentity(identity);
    module.bindingsManager.setBinding(
      variable,
      Num.fromBigInt(identity.commitment),
      BindingsSpace.USER,
      true,
      undefined,
      true,
    );
    task.done(words`Ready, commitment \`${identity.commitment}\``);
  },
});
