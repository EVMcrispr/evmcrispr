import { resolveToken } from "@evmcrispr/module-std";
import { ErrorException, type Module } from "@evmcrispr/sdk";
import { type Address, zeroAddress } from "viem";

/** Resolves the token of a helper that only an ERC-20 can answer: `refusal`
 *  is what the native token is told. */
export const erc20 =
  (refusal: string) =>
  async (token: unknown, module: Module): Promise<Address> => {
    const address = await resolveToken(module, String(token));
    if (address === zeroAddress) throw new ErrorException(refusal);
    return address;
  };
