import { defineHelper, Num } from "@evmcrispr/sdk";
import { firstWordParam } from "@evmcrispr/sdk/onchain";
import { encodeFunctionData } from "viem";
import type Safe from "..";
import { getSafeNonce, safeAbi } from "../utils";
import { safeReadParam } from "../utils/onchain";
import { pendingForRead } from "../utils/pending";

export default defineHelper({
  name: "nonce",
  description:
    "Current nonce of a Safe: the one its next transaction takes, after the executions the script already collected.",
  returnType: "number",
  args: [
    {
      name: "safe",
      type: "address",
      optional: true,
      description:
        "Safe address (defaults to the context Safe or connected account)",
    },
  ],
  async run(module: Safe, { safe: safeArg }, { interpreters }) {
    const safe = safeArg?.value;

    const target = await module.resolveSafe(safe);
    // Each execution already collected and not yet sent takes a nonce.
    const pending = await pendingForRead(module, interpreters, "nonce", target);
    return Num.fromBigInt(
      (await getSafeNonce(await module.getClient(), target)) +
        pending.executions,
    );
  },
  compile: async (ctx, node) => {
    const param = await safeReadParam(
      ctx,
      "nonce!",
      node.args[0],
      encodeFunctionData({ abi: safeAbi, functionName: "nonce" }),
    );
    return { kind: "call", param: firstWordParam(ctx, param), cat: "Uint" };
  },
});
