import type { Address } from "viem";
import { getAddress, isAddress } from "viem";
import { ErrorException } from "../errors";
import {
  BindingsSpace,
  type CompletionContext,
  type CompletionItem,
} from "../types";
import { truncateAddress } from "./format";
import { text } from "./value";
import { fetchJson } from "./webRequest";

/** What a token list says about one token, as far as symbols go. */
export interface TokenListEntry {
  symbol: string;
  chainId: number;
  address: string;
}

/** The tokens of the list at `url`. */
export async function fetchTokenList<T extends TokenListEntry>(
  url: string,
): Promise<T[]> {
  const list = await fetchJson<{ tokens?: T[] } | null>(url, {
    service: `the token list ${url}`,
  });
  if (!Array.isArray(list?.tokens))
    throw new ErrorException(`${url} is not a token list`);
  return list.tokens;
}

/** A symbol that can be written bare in a script and read back as itself. */
export const PLAIN_WORD = /^[A-Za-z][A-Za-z0-9]*$/;

/** The token a symbol stands for in a list: the first entry of the chain
 *  with that symbol. The one rule, for resolving a symbol and for choosing
 *  to write one. */
export function tokenInList(
  tokens: readonly TokenListEntry[],
  chainId: number,
  symbol: string,
): Address | undefined {
  const found = tokens.find(
    (token) => token.symbol === symbol && token.chainId === chainId,
  )?.address;
  return found && isAddress(found) ? getAddress(found) : undefined;
}

/** The symbol that may be written for a token: one the list gives it and
 *  resolves back to exactly it. A symbol shared with an earlier entry, one
 *  that reads as the chain's own currency, and one that is not a plain
 *  word stand for something else, or for nothing: none is returned. */
export function symbolInList(
  tokens: readonly TokenListEntry[],
  chainId: number,
  nativeSymbol: string,
  address: Address,
): string | undefined {
  if (!isAddress(address)) return undefined;
  const wanted = getAddress(address);
  for (const { symbol, chainId: on, address: listed } of tokens) {
    if (on !== chainId || typeof symbol !== "string") continue;
    if (!isAddress(listed) || getAddress(listed) !== wanted) continue;
    if (!PLAIN_WORD.test(symbol) || /^(true|false)$/.test(symbol)) continue;
    if (symbol.toUpperCase() === nativeSymbol.toUpperCase()) continue;
    if (tokenInList(tokens, chainId, symbol) === wanted) return symbol;
  }
  return undefined;
}

/** A symbol the parser takes bare as an argument. */
const BARE_SYMBOL = /^[a-zA-Z0-9.-]+$/;
/** What a quoted symbol cannot hold. */
const UNQUOTABLE = /[\\'"]/;

export interface TokenCompletions<T> {
  /** Where the chain's items are kept between completions. */
  cacheKey: string;
  url: string;
  /** The chain's own currency, offered first. */
  native?: { symbol: string; name: string };
  /** Which tokens of the list to offer; all when left out. */
  accepts?(token: T): boolean;
}

/** The symbols of a token list, for an argument that takes one. A symbol
 *  that several tokens share, or that reads as the chain's own currency, is
 *  written with its address: `USDC:0x…`. Nothing when there is no list. */
export async function tokenSymbolCompletions<
  T extends TokenListEntry & { name: string },
>(
  ctx: CompletionContext,
  { cacheKey, url, native, accepts = () => true }: TokenCompletions<T>,
): Promise<CompletionItem[]> {
  const cached = ctx.cache.getBindingValue(cacheKey, BindingsSpace.CACHE);
  if (cached) {
    try {
      return JSON.parse(String(cached)) as CompletionItem[];
    } catch {
      // Not what was stored: it is asked for again.
    }
  }
  if (!url.startsWith("https://")) return [];
  try {
    const tokens = (await fetchTokenList<T>(url)).filter(
      (token) => token.chainId === ctx.chainId && accepts(token),
    );
    const uses = new Map<string, number>();
    for (const { symbol } of tokens)
      uses.set(symbol, (uses.get(symbol) ?? 0) + 1);

    const items: CompletionItem[] = native
      ? [
          {
            label: native.symbol,
            insertText: native.symbol,
            kind: "field",
            sortPriority: 0,
            detail: native.name,
          },
        ]
      : [];
    for (const { symbol, name, address } of tokens) {
      if (UNQUOTABLE.test(symbol)) continue;
      const ambiguous =
        (uses.get(symbol) ?? 0) > 1 ||
        symbol.toUpperCase() === native?.symbol.toUpperCase();
      const text = ambiguous ? `${symbol}:${address}` : symbol;
      items.push({
        label: symbol,
        insertText: BARE_SYMBOL.test(symbol) ? text : `"${text}"`,
        kind: "field",
        sortPriority: 1,
        detail: `${name} · ${truncateAddress(address)}`,
      });
    }
    ctx.cache.setBinding(
      cacheKey,
      text(JSON.stringify(items)),
      BindingsSpace.CACHE,
      false,
      undefined,
      true,
    );
    return items;
  } catch {
    return [];
  }
}
