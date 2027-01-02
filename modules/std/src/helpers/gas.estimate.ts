import {
  defineHelper,
  encodeAction,
  HelperFunctionError,
  Num,
} from "@evmcrispr/sdk";
import type Std from "..";

export default defineHelper({
  name: "gas.estimate",
  batchable: false,
  description: "Estimate the gas required for a contract call.",
  returnType: "number",
  args: [
    {
      name: "address",
      type: "address",
      description: "Target contract address",
    },
    {
      name: "signature",
      type: "write-abi",
      description: 'Function signature (e.g. "transfer(address,uint256)")',
    },
    {
      name: "params",
      type: "any",
      description: "Arguments matching the signature types",
      rest: true,
    },
  ],
  async run(
    module: Std,
    { address: { value: address }, signature, params },
    { node },
  ) {
    const action = encodeAction(address, signature, params);
    const client = await module.getClient();
    // Keep anonymous estimates available to hosts without a wallet.
    const account = await module.getSender().catch(() => undefined);

    try {
      const gas = await client.estimateGas({
        account,
        to: action.to,
        data: action.data,
      });
      return Num.fromBigInt(gas);
    } catch (err) {
      throw new HelperFunctionError(
        node,
        `gas estimation failed: ${(err as Error).message}`,
      );
    }
  },
});
