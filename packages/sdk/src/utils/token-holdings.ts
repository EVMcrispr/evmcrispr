import { getAddress, isAddress } from "viem";
import { ErrorException } from "../errors";
import type { Address } from "../types";
import { BLOCKSCOUT_HOSTS } from "./blockscout";
import { address as evmlAddress } from "./value";

/**
 * One ERC-20 an address holds, as reported by the explorer. The balance
 * is the explorer's indexed view and may lag the chain by a few blocks:
 * read the live amount with `balanceOf` before spending it.
 */
export interface TokenHolding {
  token: Address;
  symbol?: string;
  decimals?: number;
  /** Indexed balance in base units. */
  balance: bigint;
}

/* Blockscout v2 `addresses/{hash}/token-balances` entry (observed live;
 * older instances spell the token address `address`, newer `address_hash`). */
interface RawTokenBalance {
  value?: string;
  token?: {
    address?: string;
    address_hash?: string;
    symbol?: string | null;
    decimals?: string | null;
    type?: string;
  };
}

/* Holdings change with every transfer — cache only briefly. */
const TTL_MS = 30 * 1000;
const MAX_ENTRIES = 50;
const cache = new Map<
  string,
  { expires: number; value: TokenHolding[] | null }
>();

/** Test-only: drop the in-memory holdings cache. */
export function clearTokenHoldingsCache(): void {
  cache.clear();
}

function parseHoldings(json: unknown): TokenHolding[] | null {
  if (!Array.isArray(json)) return null;
  const holdings: TokenHolding[] = [];
  for (const raw of json as RawTokenBalance[]) {
    const token = raw.token?.address_hash ?? raw.token?.address;
    if (!token || !isAddress(token)) continue;
    // Only fungible tokens: NFTs and multi-tokens have no single balance
    // that a swap or transfer could spend.
    if (raw.token?.type !== "ERC-20") continue;
    let balance: bigint;
    try {
      balance = BigInt(raw.value ?? "0");
    } catch {
      continue;
    }
    if (balance <= 0n) continue;
    const decimals =
      raw.token?.decimals == null ? undefined : Number(raw.token.decimals);
    holdings.push({
      token: getAddress(token),
      symbol: raw.token?.symbol ?? undefined,
      decimals: Number.isInteger(decimals) ? decimals : undefined,
      balance,
    });
  }
  return holdings;
}

/** Ask one Blockscout instance, or throw with what went wrong. */
async function requestHoldings(
  host: string,
  address: Address,
): Promise<TokenHolding[]> {
  const url = `https://${host}/api/v2/addresses/${address}/token-balances`;
  let res: Response;
  try {
    res = await fetch(url);
  } catch (err) {
    throw new ErrorException(
      `could not reach the explorer at ${host}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!res.ok)
    throw new ErrorException(
      `the explorer at ${host} answered ${res.status}${res.statusText ? ` ${res.statusText}` : ""} for ${address}`,
    );
  let body: unknown;
  try {
    body = await res.json();
  } catch (err) {
    throw new ErrorException(
      `the explorer at ${host} returned an unreadable response: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const holdings = parseHoldings(body);
  if (holdings === null)
    throw new ErrorException(
      `the explorer at ${host} returned a token-balances payload that is not a list`,
    );
  return holdings;
}

/**
 * Fetch the ERC-20 tokens an address holds with a nonzero balance from the
 * chain's Blockscout instance (keyless), in the explorer's order (by fiat
 * value where it knows one).
 *
 * Three distinct answers, because a caller that skips a chain it cannot
 * serve must not skip a chain whose explorer is merely down:
 *
 * - `null` — the chain has no configured Blockscout instance. Nothing was
 *   asked, and nothing ever could be.
 * - `[]` — the explorer answered: the address holds no ERC-20.
 * - throws `ErrorException` — the request failed, the explorer answered
 *   with a non-OK status, or its payload was not a token-balances list.
 *
 * Answers are cached briefly, outages never are.
 */
export async function fetchTokenHoldings(
  chainId: number,
  address: Address,
): Promise<TokenHolding[] | null> {
  const target = evmlAddress(address.replace(/^0X/, "0x"));
  const normalized = target.checksum;
  const key = `${chainId}:${target.key}`;
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;

  const host = BLOCKSCOUT_HOSTS[chainId];
  const value = host ? await requestHoldings(host, normalized) : null;

  if (cache.size >= MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(key, { expires: Date.now() + TTL_MS, value });
  return value;
}
