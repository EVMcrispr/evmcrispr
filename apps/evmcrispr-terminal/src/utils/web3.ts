import { displayAddress } from "@evmcrispr/sdk/host";
export function shortenAddress(value: string, separator = "…"): string {
  const address = displayAddress(value);
  return `${address.slice(0, 6)}${separator}${address.slice(-4)}`;
}
