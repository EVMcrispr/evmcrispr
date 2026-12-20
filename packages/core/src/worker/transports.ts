import { http, type Transport } from "viem";

export function toTransports(
  rpcUrls: Record<number, string> | undefined,
): Record<number, Transport> {
  const transports: Record<number, Transport> = {};
  for (const [chainId, url] of Object.entries(rpcUrls ?? {})) {
    transports[Number(chainId)] = http(url);
  }
  return transports;
}
