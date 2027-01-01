import { address, defineHelper } from "@evmcrispr/sdk";
import { encodePick, staticCallParam } from "@evmcrispr/sdk/onchain";
import { encodeFunctionData } from "viem";
import type Safe from "..";
import { SINGLETON_STORAGE_SLOT } from "../addresses";
import { getSlotAddress, safeAbi } from "../utils";
import { safeReadParam } from "../utils/onchain";

export default defineHelper({
  name: "singleton",
  description:
    "Singleton (implementation) address a Safe proxy delegates every call to, read from its storage slot 0.",
  returnType: "address",
  batchable: false,
  args: [
    {
      name: "safe",
      type: "address",
      optional: true,
      description:
        "Safe address (defaults to the context Safe or connected account)",
    },
  ],
  async run(module: Safe, { safe: safeArg }) {
    const safe = safeArg?.value;

    return address(
      await getSlotAddress(
        await module.getClient(),
        await module.resolveSafe(safe),
        SINGLETON_STORAGE_SLOT,
      ),
    );
  },
  compile: async (ctx, node) => {
    // getStorageAt(slot, 1) returns bytes [0x20][32][slot word]: the
    // address word is word 2 of the envelope.
    const param = await safeReadParam(
      ctx,
      "singleton!",
      node.args[0],
      encodeFunctionData({
        abi: safeAbi,
        functionName: "getStorageAt",
        args: [BigInt(SINGLETON_STORAGE_SLOT), 1n],
      }),
    );
    return {
      kind: "call",
      param: staticCallParam(ctx.core, encodePick(param, 2n)),
      cat: "Address",
    };
  },
});
