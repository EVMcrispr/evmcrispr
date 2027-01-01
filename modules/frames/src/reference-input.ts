import { ErrorException } from "@evmcrispr/sdk";
import { type Address, getAddress, type Hex, isAddressEqual } from "viem";
import {
  leanSphincsFrameValidatorAddress,
  referenceFrameAccount,
  referenceLeanSphincsAccount,
  secp256k1FrameValidatorAddress,
} from "./addresses";
import { saltValue } from "./salt";

export function referenceInput(
  chainId: number,
  validator: Address,
  initData: Hex,
  saltArg: unknown,
  routeArg: unknown,
) {
  const salt = saltValue(saltArg, "salt");
  const route = saltValue(routeArg, "route");
  if (route > 1n) throw new ErrorException("Expected route 0 or 1");
  const options = {
    chainId,
    salt,
    route: route === 0n ? (0 as const) : (1 as const),
  };
  if (isAddressEqual(validator, leanSphincsFrameValidatorAddress))
    return {
      ...referenceLeanSphincsAccount({ ...options, publicKey: initData }),
      salt,
    };
  if (!isAddressEqual(validator, secp256k1FrameValidatorAddress))
    throw new ErrorException(
      "Expected the reference secp256k1 or leanSPHINCS validator",
    );
  if (!/^0x0{24}[0-9a-f]{40}$/i.test(initData) || BigInt(initData) === 0n)
    throw new ErrorException(
      "Expected abi.encode(address) for a nonzero secp256k1 signer",
    );
  const signer = getAddress(`0x${initData.slice(-40)}`);
  return { ...referenceFrameAccount({ ...options, signer }), salt };
}
