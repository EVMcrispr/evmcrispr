import type { Address } from "viem";

/** A field of a descriptor of ERC-7730, or a group of them. */
export interface FieldFormat {
  path?: string;
  value?: unknown;
  label?: string;
  format?: string;
  params?: Record<string, unknown>;
  visible?: string | { ifNotIn?: unknown[]; mustMatch?: unknown[] };
  $ref?: string;
  fields?: FieldFormat[];
  iteration?: string;
  encryption?: unknown;
}

/** How the calls of one function are shown. */
export interface CallFormat {
  /** With the names of the parameters: "repay(address asset, uint256 amount)". */
  signature: string;
  intent: string | Record<string, string>;
  interpolatedIntent?: string;
  fields: FieldFormat[];
}

/** One descriptor, joined with what it includes. */
export interface Descriptor {
  metadata: { owner?: string; [key: string]: unknown };
  definitions?: Record<string, FieldFormat>;
  /** By the selector of the function. */
  formats: Record<string, CallFormat>;
}

/** The registry in one file. */
export interface ClearSigningCopy {
  version: typeof COPY_VERSION;
  /** The commit of the registry it was made from. */
  commit: string;
  descriptors: Descriptor[];
  /** `1:0x8787…`, in lower case, to its place in `descriptors`. */
  contracts: Record<string, number>;
}

export const COPY_VERSION = 1;

/** A transaction, as it is sent. */
export interface DescribedCall {
  chainId: number;
  to: Address;
  from?: Address;
  value?: bigint;
  data: `0x${string}`;
}

/** What is asked of outside to describe a call. Undefined when not known. */
export interface NameSource {
  token(
    chainId: number,
    address: Address,
  ): Promise<{ symbol: string; decimals: number } | undefined>;
  /** The currency of a chain. */
  native(chainId: number): { symbol: string; decimals: number } | undefined;
}

export interface CallDescription {
  /** What the call does, by the descriptor: "Repay loan". */
  intent: string;
  /** The same as a sentence with its values, when the descriptor has one. */
  sentence?: string;
  /** Who describes it, by their own words. */
  owner?: string;
  fields: DescribedField[];
}

export interface DescribedField {
  label: string;
  value: string;
  /** Its value is in the sentence. */
  said?: boolean;
  /** It is the value sent with the call, in the currency of the chain. */
  sent?: boolean;
}
