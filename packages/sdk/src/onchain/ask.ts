import type { Abi, AbiFunction, Address, BaseError, Hex } from "viem";
import { decodeFunctionResult, getContractError } from "viem";
import type { Module } from "../Module";
import { clientFor } from "../utils/clients";
import type { Param } from "../utils/encoders";

/** What a function of a contract answers now to `data`, its call with `args`.
 *  An error is viem's, with the contract's own reason read from `abi`. The
 *  caller encodes the call: what cannot be encoded is not the contract's fault.
 *  `chain` is where the contract is, when not on the script's. */
export async function ask(
  module: Module,
  address: Address,
  abi: Abi,
  fn: AbiFunction,
  args: Param[],
  data: Hex,
  chain?: number,
): Promise<unknown> {
  const client =
    chain === undefined
      ? await module.getClient()
      : await clientFor(module, chain);
  try {
    const { data: returned = "0x" } = await client.call({ to: address, data });
    return decodeFunctionResult({ abi: [fn], data: returned });
  } catch (err) {
    throw getContractError(err as BaseError, {
      abi,
      address,
      args,
      functionName: fn.name,
    });
  }
}
