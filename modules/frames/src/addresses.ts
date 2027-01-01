// Reference contract addresses are derived from the committed bytecode.
import type { Erc8286Profile } from "@evmcrispr/sdk/onchain/compiler";
import {
  type Address,
  encodeAbiParameters,
  encodeDeployData,
  getAddress,
  getContractAddress,
  type Hex,
  isAddress,
  keccak256,
  numberToHex,
  pad,
  zeroAddress,
} from "viem";
import {
  frameAccount8286Abi,
  frameAccount8286Bytecode,
  frameAccount8286DeployedBytecode,
  frameAccount8286ImmutableReferences,
  frameAccountFactory8286Bytecode,
  leanSphincsFrameValidatorBytecode,
  leanSphincsFrameValidatorDeployedBytecode,
  leanSphincsFrameValidatorImmutableReferences,
  secp256k1FrameValidatorBytecode,
  secp256k1FrameValidatorDeployedBytecode,
  secp256k1FrameValidatorImmutableReferences,
} from "./contracts/artifacts";

/** Arachnid's deterministic deployment proxy: `salt ‖ initCode` → CREATE2. */
export const DETERMINISTIC_DEPLOYER: Address =
  "0x4e59b44847b379578588920cA78FbF26c0B4956C";

const DEPLOY_SALT: Hex = pad("0x00", { size: 32 });

const created = (bytecode: Hex): Address =>
  getContractAddress({
    opcode: "CREATE2",
    from: DETERMINISTIC_DEPLOYER,
    salt: DEPLOY_SALT,
    bytecode,
  });

export const secp256k1FrameValidatorAddress = created(
  secp256k1FrameValidatorBytecode,
);
export const leanSphincsFrameValidatorAddress = created(
  leanSphincsFrameValidatorBytecode,
);
const referenceFactory = created(frameAccountFactory8286Bytecode);
const referenceAccountId = "evmcrispr.frame-account-8286.1.0.0";

/** Both direct deployments create their opcode helper as their first child.
 * Solidity embeds that address at every immutable reference in the runtime. */
export function runtimeHash(
  address: Address,
  template: Hex,
  offsets: readonly { start: number; length: number }[],
) {
  const helper = getContractAddress({ from: address, nonce: 1n });
  let code = template;
  for (const { start, length } of offsets) {
    const index = 2 + start * 2;
    code =
      `${code.slice(0, index)}${pad(helper, { size: length }).slice(2)}${code.slice(index + length * 2)}` as Hex;
  }
  return keccak256(code);
}

export const referenceValidatorHash = runtimeHash(
  secp256k1FrameValidatorAddress,
  secp256k1FrameValidatorDeployedBytecode,
  secp256k1FrameValidatorImmutableReferences,
);
export const leanSphincsValidatorHash = runtimeHash(
  leanSphincsFrameValidatorAddress,
  leanSphincsFrameValidatorDeployedBytecode,
  leanSphincsFrameValidatorImmutableReferences,
);
export const referenceAccountHash = (address: Address) =>
  runtimeHash(
    address,
    frameAccount8286DeployedBytecode,
    frameAccount8286ImmutableReferences,
  );

type ReferenceOptions = {
  chainId: number;
  salt?: bigint;
  route?: 0 | 1;
};

/** Build trusted pins before running EVML. No RPC or existing deployment required. */
export function referenceFrameAccount({
  signer,
  ...options
}: ReferenceOptions & { signer: Address }) {
  if (!isAddress(signer) || signer === zeroAddress)
    throw Error("Expected a nonzero secp256k1 signer");
  return referenceAccount(
    options,
    encodeAbiParameters([{ type: "address" }], [signer]),
    {
      address: secp256k1FrameValidatorAddress,
      codeHash: referenceValidatorHash,
      context: "0x",
      signer: getAddress(signer),
    },
  );
}

export function referenceLeanSphincsAccount({
  publicKey,
  ...options
}: ReferenceOptions & { publicKey: Hex }) {
  if (
    typeof publicKey !== "string" ||
    !/^0x[0-9a-fA-F]{72}$/.test(publicKey) ||
    /^0x0+$/.test(publicKey)
  )
    throw Error("Expected a nonzero 36-byte leanSPHINCS public key");
  return referenceAccount(options, publicKey, {
    address: leanSphincsFrameValidatorAddress,
    codeHash: leanSphincsValidatorHash,
    context: "0x",
    scheme: "leanSPHINCS",
    signer: publicKey,
  });
}

export function referenceAccount(
  { chainId, salt = 0n, route = 0 }: ReferenceOptions,
  initData: Hex,
  pin: Erc8286Profile["validators"][number],
) {
  if (!Number.isSafeInteger(chainId) || chainId <= 0)
    throw Error("Invalid chain ID");
  if (route !== 0 && route !== 1) throw Error("Expected route 0 or 1");
  if (typeof salt !== "bigint" || salt < 0n || salt >= 2n ** 256n)
    throw Error("Expected uint256 salt");
  const validator = pin.address;
  const account = getContractAddress({
    opcode: "CREATE2",
    from: referenceFactory,
    salt: numberToHex(salt, { size: 32 }),
    bytecode: encodeDeployData({
      abi: frameAccount8286Abi,
      bytecode: frameAccount8286Bytecode,
      args: [route, validator, initData],
    }),
  });
  const profile: Erc8286Profile = {
    chainId,
    account,
    accountId: referenceAccountId,
    route,
    encoding: "abi",
    accountCodeHash: referenceAccountHash(account),
    defaultValidator: validator,
    validators: [pin],
  };
  return { account, validator, factory: referenceFactory, initData, profile };
}
