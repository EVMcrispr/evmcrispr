import { text } from "@evmcrispr/sdk";

export { literalNumber, outOfLimits } from "@evmcrispr/sdk/host";

/** Quoted hex can denote bytes only when it contains whole bytes. */
export function literalString(value: string) {
  return value.length % 2 ? text(value) : value;
}
