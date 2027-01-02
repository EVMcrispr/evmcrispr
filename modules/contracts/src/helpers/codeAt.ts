import { bytes, defineHelper } from "@evmcrispr/sdk";
import type { Scalar } from "@evmcrispr/sdk/onchain";
import {
  liveRead,
  OP_SELECTORS,
  opReadParam,
  rawParam,
  readTarget,
  toWord,
} from "@evmcrispr/sdk/onchain";
import type Contracts from "..";

export default defineHelper({
  name: "codeAt",
  batchable: false,
  description: "Deployed bytecode at an address.",
  compileDescription:
    "Sees code a batch deployed in an earlier step, and an address that self-destructed or was redeployed, which a build-time read cannot.",
  returnType: "bytes",
  args: [
    {
      name: "address",
      type: "address",
      description: "Contract or account address",
    },
  ],
  async run(module: Contracts, { address: { value: address } }) {
    const client = await module.getClient();
    const code = await client.getCode({ address });
    return bytes(code ?? "0x");
  },
  compile: async (ctx, node): Promise<Scalar> => {
    const address = await readTarget(ctx, "codeAt!", node.args[0]);
    // The address may itself be live — a factory's predicted address, or
    // a proxy's implementation — so it materializes as a word rather
    // than resolving here.
    return liveRead(
      opReadParam(ctx, OP_SELECTORS.code, [
        typeof address === "string"
          ? rawParam(toWord(BigInt(address)))
          : address,
      ]),
      "bytes",
    );
  },
});
