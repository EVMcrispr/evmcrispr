import { defineHelper, Num } from "@evmcrispr/sdk";
import { firstWordParam } from "@evmcrispr/sdk/onchain";
import { encodeFunctionData } from "viem";
import type Safe from "..";
import { getThreshold, safeAbi } from "../utils";
import { safeReadParam } from "../utils/onchain";
import { pendingForRead } from "../utils/pending";

export default defineHelper({
  name: "threshold",
  description: "Signature threshold of a Safe.",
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
    // What the Safe commands already collected is not on the chain yet.
    const pending = await pendingForRead(
      module,
      interpreters,
      "threshold",
      target,
    );
    return Num.fromBigInt(
      pending.state?.threshold ??
        (await getThreshold(await module.getClient(), target)),
    );
  },
  compile: async (ctx, node) => {
    const param = await safeReadParam(
      ctx,
      "threshold!",
      node.args[0],
      encodeFunctionData({ abi: safeAbi, functionName: "getThreshold" }),
    );
    return { kind: "call", param: firstWordParam(ctx, param), cat: "Uint" };
  },
});
