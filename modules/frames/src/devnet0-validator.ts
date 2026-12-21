import { jointDevnet0 } from "@evmcrispr/viem-frames";
import {
  type Address,
  encodeAbiParameters,
  getAddress,
  getContractAddress,
  type Hex,
  isAddress,
  keccak256,
  zeroAddress,
  zeroHash,
} from "viem";
import {
  DETERMINISTIC_DEPLOYER,
  referenceAccount,
  runtimeHash,
} from "./addresses";
import {
  devnet0LeanSphincsFrameValidatorBytecode,
  devnet0LeanSphincsFrameValidatorDeployedBytecode,
  devnet0LeanSphincsFrameValidatorHelperRuntime,
  devnet0LeanSphincsFrameValidatorImmutableReferences,
  devnet0Secp256k1FrameValidatorBytecode,
  devnet0Secp256k1FrameValidatorDeployedBytecode,
  devnet0Secp256k1FrameValidatorHelperRuntime,
  devnet0Secp256k1FrameValidatorImmutableReferences,
} from "./contracts/artifacts";

type Options = { route?: 0 | 1; salt?: bigint } & (
  | { signer: Address }
  | { publicKey: Hex }
);

/** Predict a Devnet 0 deployment through the deterministic deployment proxy.
 * The account is unchanged. Its validator and helper use the stack HASCLAIM
 * from 2a8d5a46, so neither can be substituted by the local draft version. */
export function devnet0FrameAccount(input: Options) {
  const { route, salt, ...identity } = structuredClone(input);
  const pq = "publicKey" in identity;
  const secp = "signer" in identity;
  if (pq === secp) throw Error("Expected one Devnet 0 validator identity");
  const signer = pq ? identity.publicKey : identity.signer;
  if (pq) {
    if (
      typeof signer !== "string" ||
      !/^0x[0-9a-fA-F]{72}$/.test(signer) ||
      /^0x0+$/.test(signer)
    )
      throw Error("Expected a nonzero 36-byte leanSPHINCS public key");
  } else if (!isAddress(signer) || signer === zeroAddress)
    throw Error("Expected a nonzero secp256k1 signer");
  const validatorBytecode = pq
    ? devnet0LeanSphincsFrameValidatorBytecode
    : devnet0Secp256k1FrameValidatorBytecode;
  const address = getContractAddress({
    opcode: "CREATE2",
    from: DETERMINISTIC_DEPLOYER,
    salt: zeroHash,
    bytecode: validatorBytecode,
  });
  const codeHash = runtimeHash(
    address,
    pq
      ? devnet0LeanSphincsFrameValidatorDeployedBytecode
      : devnet0Secp256k1FrameValidatorDeployedBytecode,
    pq
      ? devnet0LeanSphincsFrameValidatorImmutableReferences
      : devnet0Secp256k1FrameValidatorImmutableReferences,
  );
  const reference = referenceAccount(
    { chainId: Number(jointDevnet0.chainId), route, salt },
    pq ? signer : encodeAbiParameters([{ type: "address" }], [signer]),
    {
      address,
      codeHash,
      context: "0x",
      ...(pq
        ? { scheme: "leanSPHINCS", signer }
        : { signer: getAddress(signer) }),
    },
  );
  return {
    ...reference,
    validatorBytecode,
    validatorHelper: getContractAddress({ from: address, nonce: 1n }),
    validatorHelperHash: keccak256(
      pq
        ? devnet0LeanSphincsFrameValidatorHelperRuntime
        : devnet0Secp256k1FrameValidatorHelperRuntime,
    ),
  };
}
