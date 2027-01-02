import type { Hex, PublicClient } from "viem";
import { createPublicClient } from "viem";

import { ErrorException } from "../errors";
import type { Module } from "../Module";
import { resolveChain } from "./chains";

const cache = new WeakMap<Module, Map<number, PublicClient>>();

/** Some explorers omit identity fields from single-contract responses.
 * Any they supply must describe the contract that was requested. */
export function matchesContractRecord(
  record: unknown,
  chainId: number | string,
  address: string,
): boolean {
  if (!record || typeof record !== "object" || Array.isArray(record))
    return false;
  const fields = record as Record<string, unknown>;
  if (
    fields.chainId !== undefined &&
    ((typeof fields.chainId !== "number" &&
      typeof fields.chainId !== "string") ||
      String(fields.chainId) !== String(chainId))
  )
    return false;
  for (const key of [
    "Address",
    "address",
    "ContractAddress",
    "contractAddress",
  ]) {
    const value = fields[key];
    if (
      value !== undefined &&
      (typeof value !== "string" ||
        value.toLowerCase() !== address.toLowerCase())
    )
      return false;
  }
  return true;
}

/**
 * Public client for an arbitrary chain, built from the interpreter's
 * configured transports. Used for foreign-chain reads (bridge status,
 * tx introspection) without disturbing the active client.
 */
export async function clientFor(
  module: Module,
  chainId: number,
): Promise<PublicClient> {
  if ((await module.getChainId()) === chainId) {
    return module.getClient();
  }
  let clients = cache.get(module);
  if (!clients) {
    clients = new Map();
    cache.set(module, clients);
  }
  let client = clients.get(chainId);
  if (!client) {
    client = createPublicClient({
      // Attach the viem chain when it's known: features like multicall
      // aggregation need `chain.contracts.multicall3` to be present.
      chain: resolveChain(chainId, module.getTransport(chainId)),
      transport: module.getTransport(chainId),
    }) as PublicClient;
    clients.set(chainId, client);
  }
  return client;
}

/**
 * Validate a transaction-hash argument. `description` names the argument
 * in the error, e.g. `"<transferId> must be the source-chain transaction
 * hash of the bridge"`.
 */
export function assertTxHash(
  value: string,
  description = "<hash> must be a transaction hash",
): Hex {
  if (!/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new ErrorException(
      `${description} (0x + 64 hex chars), got ${value}`,
    );
  }
  return value as Hex;
}
