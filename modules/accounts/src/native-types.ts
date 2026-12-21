import type { Address, Hex } from "viem";

// JSON shared with the state owner. Wei, gas and nonce are decimal strings.
export interface NativeConfig {
  format: "native-local";
  rpcUrl: string;
  sessionId: Hex;
  deployment: { chainId: 31337; genesisHash: Hex };
}
export interface NativeIntent {
  sessionId: Hex;
  account: Address;
  calls: { to: Address; value: string }[];
  maxFeeWei: string;
  signers?: Address[];
  validator?: Address;
}
export interface NativeInfo {
  sessionId: Hex;
  genesisHash: Hex;
  account: Address;
  profile: string;
  revision: number;
  nonce: string;
  balance: string;
  owners: Address[];
  threshold: number;
  validator?: Address;
  validatorSigner?: Address;
}
export interface NativeReview {
  intent: NativeIntent;
  info: NativeInfo;
  txHash: Hex;
  digest: Hex;
  signers: Address[];
  gasLimits: { execution: string; state: string }[];
  execution: "success" | "reverted";
  priorityFee: string;
}
export interface NativeContext {
  format: "native-local";
  chainId: 31337;
  genesisHash: Hex;
  sessionId: Hex;
  payer: Address;
  revision: number;
  txHash: Hex;
}
export interface NativeReceipt {
  context: NativeContext;
  status: "success" | "reverted";
  gasUsed: string;
  fee: string;
  revision: number;
}
export interface NativeAdapter {
  config: NativeConfig;
  token: string;
}
export interface NativeStatus {
  context: NativeContext;
  state: "submitting" | "included" | "pending" | "refused";
  receipt?: NativeReceipt;
}
