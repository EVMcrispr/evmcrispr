import type { Address, Hex } from "viem";

/** The Arachnid deterministic deployer: `salt ‖ initCode` in, CREATE2 out. */
export const ARACHNID_DEPLOYER: Address =
  "0x4e59b44847b379578588920cA78FbF26c0B4956C";

/** keccak256 of its runtime, the same on mainnet and the Hegota devnet. */
export const ARACHNID_RUNTIME_HASH: Hex =
  "0x2fa86add0aed31f33a762c9d88e807c475bd51d0f52bd0955754b2608f7e4989";

/** A contract put on a chain by replaying its creation through the deployer. */
export interface Create2Contract {
  name: string;
  address: Address;
  kind: "create2";
  salt: Hex;
  initCode: Hex;
}

/** A transaction signed without a chain id, so it is valid on any chain. */
export interface PresignedTransaction {
  /** Its fixed gas limit. */
  gas: Hex;
  /** What it costs at its fixed gas price, plus its value (wei). */
  cost: Hex;
  rawTransaction: Hex;
}

/** A contract created at nonce 0 of a signer that only ever sends presigned
 *  transactions. A chain where that nonce is spent can never hold it. */
export interface PresignedContract {
  name: string;
  address: Address;
  kind: "presigned";
  signer: Address;
  /** The same creation at increasing gas limits; the smallest that fits is sent. */
  transactions: PresignedTransaction[];
}

export type KnownContract = Create2Contract | PresignedContract;

export interface KnownSet {
  contracts: KnownContract[];
}
