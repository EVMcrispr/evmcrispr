import { http, type Transport } from "viem";

export function toTransports(
  rpcUrls: Record<number, string> | undefined,
): Record<number, Transport> {
  const transports: Record<number, Transport> = {};
  for (const [chainId, url] of Object.entries(rpcUrls ?? {})) {
    // A worker must keep local reads on the operator's loopback endpoint.
    const host = URL.canParse(url) ? new URL(url).hostname : undefined;
    transports[Number(chainId)] =
      host === "localhost" || host === "127.0.0.1" || host === "[::1]"
        ? http(url, {
            fetchOptions: {
              redirect: "error",
              credentials: "omit",
              cache: "no-store",
            },
          })
        : http(url);
  }
  return transports;
}
