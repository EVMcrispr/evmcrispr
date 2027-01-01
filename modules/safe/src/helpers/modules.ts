import {
  address,
  defineHelper,
  ErrorException,
  Num,
  validateArgType,
} from "@evmcrispr/sdk";
import { arrayWordsParam, lensedDataOperand } from "@evmcrispr/sdk/onchain";
import { encodeFunctionData } from "viem";
import type Safe from "..";
import { SENTINEL } from "../addresses";
import { getModules, safeAbi } from "../utils";
import { safeReadParam } from "../utils/onchain";

/** Default getModulesPaginated page size of the on-chain face — matches
 *  the off-chain pagination stride and comfortably covers real Safes. */
const DEFAULT_PAGE_SIZE = 100n;

export default defineHelper({
  name: "modules",
  description: "Enabled module addresses of a Safe.",
  compileDescription:
    "Reads one `getModulesPaginated` page, so a Safe with more modules than `pageSize` (default 100) is truncated.",
  facesDiffer:
    "off-chain it is all the modules, and on-chain the first page of them",
  returnType: "array",
  batchable: false,
  args: [
    {
      name: "safe",
      type: "address",
      optional: true,
      description:
        "Safe address (defaults to the context Safe or connected account)",
    },
    {
      name: "pageSize",
      type: "number",
      optional: true,
      description:
        "Page size of the single `getModulesPaginated` page the on-chain face reads (default 100)",
    },
  ],
  async run(module: Safe, { safe: safeArg }) {
    const safe = safeArg?.value;

    return (
      await getModules(await module.getClient(), await module.resolveSafe(safe))
    ).map(address);
  },
  compile: async (ctx, node) => {
    let pageSize = DEFAULT_PAGE_SIZE;
    if (node.args[1]) {
      const raw = await ctx.interpreters.interpretNode(node.args[1]);
      validateArgType("@modules! pageSize", raw, "number");
      pageSize = Num(raw).toBigInt();
      if (pageSize <= 0n) {
        throw new ErrorException("@modules! pageSize must be positive");
      }
    }
    const param = await safeReadParam(
      ctx,
      "modules!",
      node.args[0],
      encodeFunctionData({
        abi: safeAbi,
        functionName: "getModulesPaginated",
        args: [SENTINEL, pageSize],
      }),
    );
    const outputs = [{ type: "address[]" }, { type: "address" }] as const;
    // nav to the array component, then the array-face representation:
    // the live words payload with the count from a LEN-sentinel nav.
    return {
      kind: "call",
      param: arrayWordsParam(
        ctx,
        lensedDataOperand(ctx, { param, outputs, path: [0] }),
        "address",
      ),
      cat: "Bytes",
      collection: { element: { type: "address" }, transport: "words" },
    };
  },
});
