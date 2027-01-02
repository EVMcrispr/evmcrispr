import type { Address } from "viem";
import { formatUnits, parseAbiItem, zeroAddress } from "viem";
import type { Module } from "../Module";
import type { ProgressAmount } from "../types";
import { viemChainById } from "./chains";
import { displayAddress } from "./value";

const decimalsAbi = parseAbiItem("function decimals() view returns (uint8)");
const symbolAbi = parseAbiItem("function symbol() view returns (string)");

const chainNames: Record<number, string> = {};

/** Human chain name for a chain id (e.g. 10 → "OP Mainnet"). */
export function chainLabel(chainId: number): string {
  chainNames[chainId] ??= viemChainById(chainId)?.name ?? `chain ${chainId}`;
  return chainNames[chainId];
}

/** Short form of an address for messages (e.g. "0x4f4F...9e75"). */
export function truncateAddress(value: string): string {
  const addr = displayAddress(value);
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

/**
 * Text someone else wrote (a token's contract, an explorer), made safe to
 * put in a sentence of ours. The console renders markdown, so nothing that
 * makes a link, code, emphasis or a new line is left, nor any invisible or
 * direction-changing character; and it is cut at `max` characters.
 */
export function outsideText(text: string, max = 200): string {
  const clean = text
    .replace(/\s+/gu, " ")
    .replace(/[\p{C}[\]<>`*\\|]/gu, "")
    // A bare URL becomes a link, also when written with an entity. Whole
    // runs go at once: removing one character of "&&#58;" or of ":://"
    // would leave what it was meant to remove.
    .replace(/&+(?=#?\w+;)/gu, "")
    .replace(/\/{2,}/gu, "/")
    .trim();
  const characters = [...clean];
  return characters.length > max
    ? `${characters.slice(0, max).join("")}…`
    : clean;
}

/** A token's symbol and decimals, for display only: any failure (no
 *  client, unreadable token) degrades to undefined so a formatter never
 *  masks the message it decorates. */
export async function tokenMeta(
  module: Module,
  token: Address,
): Promise<{ symbol: string; decimals: number } | undefined> {
  try {
    if (token === zeroAddress) {
      const chain = await module.getChain();
      return chain?.nativeCurrency ?? { symbol: "ETH", decimals: 18 };
    }
    const client = await module.getClient();
    const [decimals, symbol] = await Promise.all([
      client.readContract({
        address: token,
        abi: [decimalsAbi],
        functionName: "decimals",
      }),
      client.readContract({
        address: token,
        abi: [symbolAbi],
        functionName: "symbol",
      }),
    ]);
    const shown = outsideText(symbol, 32);
    return shown ? { symbol: shown, decimals } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Build a formatter that renders base-unit amounts of `token` as
 * human-readable strings with the token symbol (e.g. `0.72 USDC`), falling
 * back to raw base units + address when symbol/decimals are unreadable.
 */
export async function tokenAmountFormatter(
  module: Module,
  token: Address,
  { compact = false }: { compact?: boolean } = {},
): Promise<(amount: bigint) => string> {
  const meta = await tokenMeta(module, token);
  return (amount) => {
    if (!meta) return `${amount} of ${token}`;
    const value = formatUnits(amount, meta.decimals);
    return `${compact ? compactAmount(value) : value} ${meta.symbol}`;
  };
}

/** An account's balance for reading, cut at 6 decimals; one too small to
 *  show in them is said to be so, never zero. */
export function nativeAmount(wei: bigint, symbol: string): string {
  const [units, decimals = ""] = formatUnits(wei, 18).split(".");
  const shown = decimals.slice(0, 6).replace(/0+$/, "");
  if (wei > 0n && units === "0" && !shown) return `<0.000001 ${symbol}`;
  const grouped = units.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${shown ? `${grouped}.${shown}` : grouped} ${symbol}`;
}

const whole = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });
const fraction = new Intl.NumberFormat("en-US", {
  maximumSignificantDigits: 4,
});

/** A decimal amount for reading, not for arithmetic: at most 4 decimals
 *  (with thousands separators) from 1 up, 4 significant digits below 1.
 *  "1234.56789" → "1,234.5679", "0.000369077182443993" → "0.0003691". */
export function compactAmount(value: string): string {
  const n = Number(value);
  if (!Number.isFinite(n)) return value;
  return (Math.abs(n) >= 1 ? whole : fraction).format(n);
}

/**
 * A token's symbol for logs and errors (the zero address renders as the
 * chain's native currency), falling back to the raw address when the
 * symbol is unreadable.
 */
export async function tokenLabel(
  module: Module,
  token: Address,
): Promise<string> {
  return (await tokenMeta(module, token))?.symbol ?? token;
}

const MB = 1_000_000;

/** How far along some work is, in words: "3.2 / 12.0 MB", "340 / 1,200",
 *  "3.2 MB" when the total is not known, undefined when there is nothing to
 *  say. */
export function progressAmount({
  done,
  total,
  unit,
}: Partial<ProgressAmount>): string | undefined {
  if (done === undefined || (!total && !done)) return undefined;
  const inMB = (total || done) >= MB;
  const say = (value: number) =>
    unit !== "bytes"
      ? value.toLocaleString("en-US")
      : inMB
        ? (value / MB).toFixed(1)
        : Math.round(value / 1000).toLocaleString("en-US");
  const suffix = unit === "bytes" ? (inMB ? " MB" : " kB") : "";
  return `${total ? `${say(done)} / ${say(total)}` : say(done)}${suffix}`;
}
