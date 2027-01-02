import {
  defineHelper,
  ErrorException,
  address as evmlAddress,
  HelperFunctionError,
  Num,
} from "@evmcrispr/sdk";
import { toWord } from "@evmcrispr/sdk/onchain";
import { encodeFunctionData, parseAbi } from "viem";
import { normalize } from "viem/ens";

const resolverAddrAbi = parseAbi([
  "function addr(bytes32 node) view returns (address)",
]);

import type Ens from "..";
import { universalResolverRead } from "../onchain";
import { ensClient, getNode } from "../utils";

export default defineHelper({
  name: "addr",
  batchable: false,
  description: "Resolve an ENS name to an address, optionally per coin type.",
  compileDescription:
    "Mainnet only. A name with no resolver set reads as the zero address, and one whose address is kept on a server is refused.",
  returnType: "address",
  args: [
    {
      name: "name",
      type: "string",
      description: "ENS name (e.g. vitalik.eth)",
    },
    {
      name: "coinType",
      type: "number",
      optional: true,
      description: "ENSIP-9/11 coin type (defaults to 60, ETH)",
    },
  ],
  async run(module: Ens, { name: { value: name }, coinType }, { node }) {
    const coin = coinType === undefined ? undefined : Num(coinType);
    if (coin && (!coin.isInteger() || coin.num < 0n))
      throw new HelperFunctionError(
        node,
        "coin type must be a non-negative integer",
      );
    const client = await ensClient(module);
    const address = await client.getEnsAddress({
      name: normalize(name),
      coinType: coin?.toBigInt(),
    });
    if (!address) {
      throw new HelperFunctionError(node, `no address found for ${name}`);
    }
    return evmlAddress(address);
  },
  compile: async (ctx, node) => {
    if (node.args.length !== 1) {
      throw new ErrorException(
        "@addr! resolves the default (ETH) address on-chain; coin-typed resolution stays off-chain",
      );
    }
    const name = String(await ctx.interpreters.interpretNode(node.args[0]));
    // An unset address, or a name without a resolver, reads as the zero
    // address instead of reverting.
    return universalResolverRead(
      ctx,
      "addr",
      name,
      encodeFunctionData({
        abi: resolverAddrAbi,
        functionName: "addr",
        args: [getNode(name)],
      }),
      toWord(0n),
      "address",
    );
  },
});
