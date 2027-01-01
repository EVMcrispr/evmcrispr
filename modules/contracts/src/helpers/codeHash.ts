import {
  bytes,
  defineHelper,
  ErrorException,
  isTagged,
  NodeType,
} from "@evmcrispr/sdk";
import type { Scalar } from "@evmcrispr/sdk/onchain";
import {
  chainParam,
  coreCall,
  encodeOperator,
  encodeOpRead,
  OP_SELECTORS,
  opsCall,
  requireChainArg,
} from "@evmcrispr/sdk/onchain";
import { getAddress, isAddress, keccak256 } from "viem";
import type Contracts from "..";

export default defineHelper({
  name: "codeHash",
  batchable: false,
  description:
    "Code hash of an address, with EXTCODEHASH semantics: `bytes32(0)` for a nonexistent account (zero nonce, balance and code), `keccak256` of the code otherwise.",
  compileDescription:
    "The account may be a call resolving to an address (`::` at build time, `::!` on-chain), such as a proxy implementation.",
  returnType: "bytes32",
  args: [
    {
      name: "address",
      type: "address",
      description: "Address to read",
    },
  ],
  async run(module: Contracts, { address: { value: address } }) {
    const client = await module.getClient();
    const code = await client.getCode({ address });
    if (code && code !== "0x") return bytes(keccak256(code));
    // EXTCODEHASH distinguishes an existing code-less account (keccak256(""))
    // from a nonexistent one per EIP-161 (bytes32(0)).
    const [nonce, balance] = await Promise.all([
      client.getTransactionCount({ address }),
      client.getBalance({ address }),
    ]);
    if (nonce === 0 && balance === 0n)
      return bytes(
        "0x0000000000000000000000000000000000000000000000000000000000000000",
      );
    return bytes(keccak256("0x"));
  },
  compile: async (ctx, node): Promise<Scalar> => {
    if (node.args.length !== 1) {
      throw new ErrorException(
        "@codeHash! expects (account), e.g. @codeHash!(@me) or @codeHash!($proxy::!{implementation()(address)})",
      );
    }
    const [accountNode] = node.args;

    if (accountNode.type === NodeType.CallExpression) {
      // Runtime account: the core's read splices the resolved address
      // word into codeHash(address).
      const chain = await requireChainArg(ctx, "codeHash!", accountNode);
      const out = chain.lastAbi.outputs?.[0];
      if (chain.lastAbi.outputs?.length !== 1 || out?.type !== "address") {
        throw new ErrorException(
          "@codeHash! account call must return a single address",
        );
      }
      return coreCall(
        ctx,
        encodeOpRead(ctx.operators, OP_SELECTORS.codeHash, [
          chainParam(ctx, chain),
        ]),
        "bytes32",
      );
    }

    const value = await ctx.interpreters.interpretNode(accountNode);
    const account =
      isTagged(value) && value.kind === "Address" ? value.value : value;
    if (typeof account !== "string" || !isAddress(account)) {
      throw new ErrorException(
        `@codeHash! account must resolve to an address, got ${account}`,
      );
    }
    // Composition-time account: plain codeHash(account) calldata pointed
    // straight at the Operations contract.
    return opsCall(
      ctx,
      encodeOperator("codeHash", [getAddress(account)]),
      "bytes32",
    );
  },
});
