import { isAddress } from "viem";
import type { Address } from "../types";
import { blockscoutApiUrl } from "./blockscout";
import { etherscanUrl, explorerCacheKey } from "./contract-verification";
import { fetchInTime } from "./fetchInTime";
import { isTxHash } from "./sendInline";
import { address as evmlAddress } from "./value";

/**
 * One entry of an address's transaction history, as reported by the
 * explorer's `account/txlist` endpoint (Etherscan and Blockscout share
 * the field names). Newest first.
 */
export interface AddressTxSummary {
  hash: `0x${string}`;
  from: Address;
  /** Empty for contract-creation transactions. */
  to?: Address;
  /** Value in wei (decimal string). */
  value: string;
  blockNumber: number;
  /** Unix seconds. */
  timestamp: number;
  /** True when the transaction reverted. */
  isError: boolean;
  /** Human-readable function name when the explorer knows it (Etherscan only). */
  functionName?: string;
  /** 4-byte selector of the call, when present. */
  methodId?: string;
}

interface RawTxlistEntry {
  hash?: string;
  from?: string;
  to?: string;
  contractAddress?: string;
  transactionIndex?: string;
  value?: string;
  blockNumber?: string;
  timeStamp?: string;
  isError?: string;
  txreceipt_status?: string;
  functionName?: string;
  methodId?: string;
}

interface TxlistResponse {
  status?: string;
  message?: string;
  result?: RawTxlistEntry[] | string;
}

/* Histories change with every new transaction — cache only briefly. */
const TTL_MS = 30 * 1000;
const MAX_ENTRIES = 50;
const cache = new Map<string, { expires: number; value: AddressTxSummary[] }>();

/** Test-only: drop the in-memory tx-history cache. */
export function clearAddressTransactionsCache(): void {
  cache.clear();
}

function parseEntries(
  json: TxlistResponse,
  address: Address,
  limit: number,
): AddressTxSummary[] | null {
  // Etherscan reports "no transactions found" as status "0" with an empty
  // result array — that's a valid empty history, not a failure.
  if (!Array.isArray(json.result)) return null;
  if (
    json.status !== "1" &&
    !(
      json.status === "0" &&
      !json.result.length &&
      (!json.message ||
        /^no (?:transactions|records) found\.?$/i.test(json.message))
    )
  )
    return null;
  const entries: { entry: AddressTxSummary; index: number }[] = [];
  const seen = new Set<string>();
  const target = address.toLowerCase();
  const quantity = (raw: unknown) =>
    typeof raw === "string" &&
    /^\d+$/.test(raw) &&
    Number.isSafeInteger(Number(raw))
      ? Number(raw)
      : undefined;
  for (const raw of json.result) {
    const blockNumber = quantity(raw.blockNumber);
    const timestamp = quantity(raw.timeStamp);
    const index = quantity(raw.transactionIndex ?? "0");
    // A bad page must not become an empty or partial history. Give the
    // other explorer a chance to answer for the requested account.
    if (
      !isTxHash(raw.hash) ||
      seen.has(raw.hash.toLowerCase()) ||
      !raw.from ||
      !isAddress(raw.from, { strict: false }) ||
      (raw.to && !isAddress(raw.to, { strict: false })) ||
      (raw.from.toLowerCase() !== target &&
        (raw.to || raw.contractAddress)?.toLowerCase() !== target) ||
      typeof raw.value !== "string" ||
      !/^\d+$/.test(raw.value) ||
      blockNumber === undefined ||
      timestamp === undefined ||
      index === undefined
    )
      return null;
    seen.add(raw.hash.toLowerCase());
    entries.push({
      index,
      entry: {
        hash: raw.hash,
        from: raw.from,
        to: raw.to ? (raw.to as Address) : undefined,
        value: raw.value,
        blockNumber,
        timestamp,
        isError: raw.isError === "1" || raw.txreceipt_status === "0",
        functionName: raw.functionName || undefined,
        methodId: raw.methodId || undefined,
      },
    });
  }
  return entries
    .sort(
      (a, b) => b.entry.blockNumber - a.entry.blockNumber || b.index - a.index,
    )
    .slice(0, limit)
    .map(({ entry }) => entry);
}

async function fetchTxlist(
  base: URL,
  address: Address,
  limit: number,
  signal?: AbortSignal,
): Promise<AddressTxSummary[] | null> {
  try {
    const url = withTxlistParams(base, address, limit);
    const res = await fetchInTime(url.toString(), undefined, signal);
    if (!res.ok) return null;
    return parseEntries((await res.json()) as TxlistResponse, address, limit);
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}

function withTxlistParams(url: URL, address: Address, limit: number): URL {
  url.searchParams.set("module", "account");
  url.searchParams.set("action", "txlist");
  url.searchParams.set("address", address);
  url.searchParams.set("sort", "desc");
  url.searchParams.set("page", "1");
  url.searchParams.set("offset", String(limit));
  return url;
}

/**
 * Fetch an address's most recent transactions (newest first) from
 * Etherscan V2 (with a key, or through a proxy that holds one), falling
 * back to the chain's Blockscout instance, which needs neither.
 *
 * Returns `null` when no source could answer (no way to ask Etherscan AND
 * no Blockscout host for the chain, or both requests failed) — distinct from an empty
 * array, which means the address genuinely has no transactions.
 */
export async function fetchAddressTransactions(
  chainId: number,
  address: Address,
  limit = 10,
  signal?: AbortSignal,
): Promise<AddressTxSummary[] | null> {
  signal?.throwIfAborted();
  const target = evmlAddress(address.replace(/^0X/, "0x"));
  const normalized = target.checksum;
  if (!Number.isSafeInteger(limit) || limit < 0)
    throw new Error("Transaction history limit must be a nonnegative integer");
  if (!limit) return [];
  const key = `${explorerCacheKey(chainId, normalized)}:${limit}`;

  const hit = cache.get(key);
  if (hit && hit.expires > Date.now())
    return hit.value.map((row) => ({ ...row }));

  let value: AddressTxSummary[] | null = null;

  const etherscan = etherscanUrl(chainId, "account", "txlist");
  if (etherscan) {
    value = await fetchTxlist(etherscan, normalized, limit, signal);
    signal?.throwIfAborted();
  }

  if (value === null) {
    const base = blockscoutApiUrl(chainId);
    if (base) value = await fetchTxlist(base, normalized, limit, signal);
    signal?.throwIfAborted();
  }

  if (value === null) return null;
  if (cache.size >= MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(key, { expires: Date.now() + TTL_MS, value });
  return value.map((row) => ({ ...row }));
}
