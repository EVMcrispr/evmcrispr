import {
  defineHelper,
  text as evmlText,
  HelperFunctionError,
} from "@evmcrispr/sdk";
import { encodeFunctionData, parseAbi } from "viem";
import { normalize } from "viem/ens";
import type Ens from "..";
import { EMPTY_DYNAMIC_RETURN, universalResolverRead } from "../onchain";
import { ensClient, getNode } from "../utils";

const textAbi = parseAbi([
  "function text(bytes32 node, string key) view returns (string)",
]);

export default defineHelper({
  name: "text",
  batchable: false,
  description: "Read a text record from an ENS name.",
  compileDescription:
    "Mainnet only. A missing record or a name with no resolver reads as an empty string, and a record kept on a server is refused.",
  returnType: "string",
  args: [
    {
      name: "name",
      type: "string",
      description: "ENS name (e.g. vitalik.eth)",
    },
    {
      name: "key",
      type: "string",
      description: 'Text record key (e.g. "url", "com.twitter", "description")',
    },
  ],
  async run(
    module: Ens,
    { name: { value: name }, key: { value: key } },
    { node },
  ) {
    const client = await ensClient(module);
    const text = await client.getEnsText({ name: normalize(name), key });
    if (text === null || text === undefined) {
      throw new HelperFunctionError(
        node,
        `no text record "${key}" found for ${name}`,
      );
    }
    return evmlText(text);
  },
  compile: async (ctx, node) => {
    const name = String(await ctx.interpreters.interpretNode(node.args[0]));
    const key = String(await ctx.interpreters.interpretNode(node.args[1]));
    return universalResolverRead(
      ctx,
      "text",
      name,
      encodeFunctionData({
        abi: textAbi,
        functionName: "text",
        args: [getNode(name), key],
      }),
      EMPTY_DYNAMIC_RETURN,
      "String",
    );
  },
});
