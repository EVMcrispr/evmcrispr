// Where the frame account contracts live: the same addresses on every chain of
// a build (the tracer devnets', the Hegota devnet's), through the
// deterministic CREATE2 deployer. Computed from the committed
// artifacts, never written by hand, so they follow every recompile.
import type { Erc8286Profile } from "@evmcrispr/sdk/onchain/compiler";
import {
  type Address,
  concatHex,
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
  frameAccountBytecode,
  frameAccountFactory8286Bytecode,
  frameAccountFactoryBytecode,
  frameAccountHegotaBytecode,
  frameSponsorBytecode,
  frameSponsorHegotaBytecode,
  leanSphincsFrameValidatorBytecode,
  leanSphincsFrameValidatorDeployedBytecode,
  leanSphincsFrameValidatorImmutableReferences,
  secp256k1FrameValidatorBytecode,
  secp256k1FrameValidatorDeployedBytecode,
  secp256k1FrameValidatorImmutableReferences,
} from "./contracts/artifacts";
import { isHegotaBuild } from "./networks";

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

/** A network's frame account contracts: where they are, how they are
 *  deployed, and where an owner's account is. */
export interface AccountContracts {
  /** The FrameAccount implementation every clone delegates to. */
  implementation: Address;
  /** The FrameAccountFactory that makes accounts. */
  factory: Address;
  /** The two deployments, in order, each a call to the deterministic
   *  deployer. */
  deploymentTransactions(): { to: Address; data: Hex }[];
  /** The account an owner has, or will have, for a salt. */
  predictAccountAddress(owner: Address, salt: bigint): Address;
  /** FrameSponsor's creation code (constructor arguments appended). */
  sponsorBytecode: Hex;
}

function contractsOf(
  accountBytecode: Hex,
  sponsorBytecode: Hex,
): AccountContracts {
  const implementation = created(accountBytecode);
  const factoryInitCode: Hex = concatHex([
    frameAccountFactoryBytecode,
    encodeAbiParameters([{ type: "address" }], [implementation]),
  ]);
  const factory = created(factoryInitCode);
  return {
    implementation,
    factory,
    deploymentTransactions: () =>
      [accountBytecode, factoryInitCode].map((initCode) => ({
        to: DETERMINISTIC_DEPLOYER,
        data: concatHex([DEPLOY_SALT, initCode]),
      })),
    /**
     * The CREATE2 address of OpenZeppelin's clone with immutable arguments
     * (`Clones.predictDeterministicAddressWithImmutableArgs`), the argument
     * being `abi.encode(owner)`.
     */
    predictAccountAddress(owner, salt) {
      const args = encodeAbiParameters([{ type: "address" }], [owner]);
      const argsLength = (args.length - 2) / 2;
      const cloneInitCode = concatHex([
        "0x61",
        numberToHex(0x2d + argsLength, { size: 2 }),
        "0x3d81600a3d39f3363d3d373d3d3d363d73",
        implementation,
        "0x5af43d82803e903d91602b57fd5bf3",
        args,
      ]);
      return getContractAddress({
        opcode: "CREATE2",
        from: factory,
        salt: numberToHex(salt, { size: 32 }),
        bytecode: cloneInitCode,
      });
    },
    sponsorBytecode,
  };
}

/** The tracer devnets' build (hegota-support's ERC8421_WORKSHOP). */
const TRACER = contractsOf(frameAccountBytecode, frameSponsorBytecode);
/** The Hegota devnet's build (EIP7906_WORKSHOP, SIGDATACOPY at 0xba). */
const HEGOTA = contractsOf(
  frameAccountHegotaBytecode,
  frameSponsorHegotaBytecode,
);

/** The frame account contracts of `chainId`'s network. */
export function accountContracts(chainId: number): AccountContracts {
  return isHegotaBuild(chainId) ? HEGOTA : TRACER;
}

/** The tracer devnets' implementation, factory and accounts. */
export const IMPLEMENTATION_ADDRESS: Address = TRACER.implementation;
export const FACTORY_ADDRESS: Address = TRACER.factory;
export const deploymentTransactions = TRACER.deploymentTransactions;
export const predictAccountAddress = TRACER.predictAccountAddress;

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

function referenceAccount(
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
