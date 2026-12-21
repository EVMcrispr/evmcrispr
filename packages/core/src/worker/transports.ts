import { http, type Transport } from "viem";
import type { WorkerEvmlConfig } from "./protocol";

export function toTransports(
  rpcUrls: Record<number, string> | undefined,
  expected?: WorkerEvmlConfig["rpcResponseHeaders"],
): Record<number, Transport> {
  const transports: Record<number, Transport> = {};
  for (const [chainId, url] of Object.entries(rpcUrls ?? {})) {
    // A worker must keep local reads on the operator's loopback endpoint.
    const host = URL.canParse(url) ? new URL(url).hostname : undefined;
    const local =
      host === "localhost" || host === "127.0.0.1" || host === "[::1]";
    const headers = expected?.[Number(chainId)];
    transports[Number(chainId)] = http(url, {
      ...(local && {
        fetchOptions: {
          redirect: "error" as const,
          credentials: "omit" as const,
          cache: "no-store" as const,
        },
      }),
      ...(headers && {
        retryCount: 0,
        onFetchResponse(response: Response) {
          for (const [name, value] of Object.entries(headers))
            if (response.headers.get(name) !== value)
              throw Error("RPC response does not match the configured session");
        },
      }),
    });
  }
  return transports;
}
