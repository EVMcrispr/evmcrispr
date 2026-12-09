// Where the frame account contracts live: the same addresses on every chain of
// a build (the tracer devnets', the Hegota devnet's), through the
// deterministic CREATE2 deployer. Computed from the pinned codehashes, so
// predicting an address compiles nothing; deploying compiles the contracts.
import {
  type Address,
  concatHex,
  encodeAbiParameters,
  getContractAddress,
  type Hex,
  numberToHex,
  pad,
} from "viem";
import { CODEHASHES, creationCode, type FrameContract } from "./bytecode";
import { isHegotaBuild } from "./networks";

/** Arachnid's deterministic deployment proxy: `salt ‖ initCode` → CREATE2. */
export const DETERMINISTIC_DEPLOYER: Address =
  "0x4e59b44847b379578588920cA78FbF26c0B4956C";

const DEPLOY_SALT: Hex = pad("0x00", { size: 32 });

const created = (bytecodeHash: Hex): Address =>
  getContractAddress({
    opcode: "CREATE2",
    from: DETERMINISTIC_DEPLOYER,
    salt: DEPLOY_SALT,
    bytecodeHash,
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
  deploymentTransactions(): Promise<{ to: Address; data: Hex }[]>;
  /** The account an owner has, or will have, for a salt. */
  predictAccountAddress(owner: Address, salt: bigint): Address;
  /** FrameSponsor's creation code, to append its constructor arguments to. */
  sponsorBytecode(): Promise<Hex>;
}

/**
 * A build's contracts. The factory's init code ends with the
 * implementation's address, so its hash is pinned whole, init code and
 * address together.
 */
function contractsOf(
  account: FrameContract,
  sponsor: FrameContract,
  factoryInitCodeHash: Hex,
): AccountContracts {
  const implementation = created(CODEHASHES[account]);
  const factory = created(factoryInitCodeHash);
  return {
    implementation,
    factory,
    deploymentTransactions: async () =>
      [
        await creationCode(account),
        concatHex([
          await creationCode("FrameAccountFactory"),
          encodeAbiParameters([{ type: "address" }], [implementation]),
        ]),
      ].map((initCode) => ({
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
    sponsorBytecode: () => creationCode(sponsor),
  };
}

/** The tracer devnets' build (SIGDATACOPY at 0xb5, the EIP's number). */
const TRACER = contractsOf(
  "FrameAccount",
  "FrameSponsor",
  "0x508bed9e9e8b3b2c488270f07ccc610f19b638e624ee6d7338ea5d13467846b7",
);
/** The Hegota devnet's build (SIGDATACOPY at 0xba). */
const HEGOTA = contractsOf(
  "FrameAccountHegota",
  "FrameSponsorHegota",
  "0xc65ee7cb3b9c7659d793baeddf7e506d936a5c2e3f51ecfe760bb99367ebfd32",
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
