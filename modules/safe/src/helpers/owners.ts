import { address, defineHelper } from "@evmcrispr/sdk";
import { arrayWordsParam } from "@evmcrispr/sdk/onchain";
import { encodeFunctionData } from "viem";
import type Safe from "..";
import { getOwners, safeAbi } from "../utils";
import { safeReadParam } from "../utils/onchain";
import { pendingForRead } from "../utils/pending";

export default defineHelper({
  name: "owners",
  description: "Owner addresses of a Safe.",
  returnType: "array",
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
      "owners",
      target,
    );
    return (
      pending.state?.owners ??
      (await getOwners(await module.getClient(), target))
    ).map(address);
  },
  compile: async (ctx, node) => {
    const param = await safeReadParam(
      ctx,
      "owners!",
      node.args[0],
      encodeFunctionData({ abi: safeAbi, functionName: "getOwners" }),
    );
    // The array-face representation: the getOwners() envelope re-framed
    // as its live words payload (count via a LEN-sentinel nav), so the
    // operand nests into the lang array faces like any nested array face.
    return {
      kind: "call",
      param: arrayWordsParam(ctx, param, "address"),
      cat: "Bytes",
      collection: { element: { type: "address" }, transport: "words" },
    };
  },
});
