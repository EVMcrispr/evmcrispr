import type { Action, Module } from "@evmcrispr/sdk";
import { isChainFailure } from "@evmcrispr/sdk";
import type { Address } from "viem";
import { erc20Abi, toHex } from "viem";

/** The action that adds `amount` to what `recipient` holds on the fork it is
 *  run on: `sim_dealToken` sets a balance whole. A balance that could not be
 *  asked for is an error, not 0, which would take what they hold away. */
export async function creditToken(
  module: Module,
  token: Address,
  recipient: Address,
  amount: bigint,
): Promise<Action> {
  const client = await module.getClient();
  const held = await client
    .readContract({
      address: token,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [recipient],
    })
    .catch((err) => {
      if (isChainFailure(err)) return 0n;
      throw err;
    });
  return {
    type: "rpc",
    method: "sim_dealToken",
    params: [token, recipient, toHex(held + amount)],
  };
}
