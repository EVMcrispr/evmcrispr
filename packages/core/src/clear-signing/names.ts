import { outsideText } from "@evmcrispr/sdk";
import { defaultTransport } from "@evmcrispr/sdk/host";
import {
  type Address,
  type Chain,
  createPublicClient,
  http,
  parseAbi,
  type Transport,
} from "viem";
import type { NameSource } from "./types";

const erc20 = parseAbi([
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
]);

/** Reads the names of tokens from their contracts, each once. */
export function namesFrom(
  chainOf: (chainId: number) => Chain | undefined,
  transportOf: (chainId: number) => Transport | undefined,
): NameSource {
  const read = new Map<string, ReturnType<NameSource["token"]>>();
  const native = (chainId: number) => chainOf(chainId)?.nativeCurrency;
  const token = async (chainId: number, address: Address) => {
    const chain = chainOf(chainId);
    if (!chain) return undefined;
    const client = createPublicClient({
      chain,
      transport: transportOf(chainId) ?? defaultTransport(chainId) ?? http(),
    });
    const contract = { address, abi: erc20 } as const;
    try {
      const [symbol, decimals] = await Promise.all([
        client.readContract({ ...contract, functionName: "symbol" }),
        client.readContract({ ...contract, functionName: "decimals" }),
      ]);
      const shown = outsideText(symbol, 32);
      return shown ? { symbol: shown, decimals } : undefined;
    } catch {
      return undefined;
    }
  };
  return {
    native,
    token(chainId, address) {
      const key = `${chainId}:${address}`;
      const known = read.get(key) ?? token(chainId, address);
      read.set(key, known);
      return known;
    },
  };
}
