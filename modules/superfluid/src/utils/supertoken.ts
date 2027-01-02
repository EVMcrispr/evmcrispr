import type { Module } from "@evmcrispr/sdk";
import {
  chainLabel,
  ErrorException,
  fetchTokenList,
  rethrowUnanswered,
} from "@evmcrispr/sdk";
import {
  isRuntimeValue,
  type Live,
  type SmartAmount,
  smartArithmetic,
} from "@evmcrispr/sdk/onchain";
import type { Abi, Address } from "viem";
import { erc20Abi, getAddress, isAddress, zeroAddress } from "viem";
import { superTokenAbi } from "../abis";
import { NATIVE_SUPERTOKEN } from "../addresses";

export interface SuperTokenEntry {
  symbol: string;
  name: string;
  chainId: number;
  address: string;
  extensions?: {
    superTokenInfo?: {
      type: "Wrapper" | "Native Asset" | "Pure";
      underlyingTokenAddress?: string;
    };
  };
}

export function tokenListUrl(module: Module): string {
  const url = String(module.getConfigBinding("tokenlist"));
  if (!url.startsWith("https://")) {
    throw new ErrorException(
      `$superfluid:tokenlist must be a valid HTTPS URL, got ${url}`,
    );
  }
  return url;
}

export async function fetchSuperTokens(
  module: Module,
  chainId: number,
): Promise<SuperTokenEntry[]> {
  const url = tokenListUrl(module);
  const tokens = await fetchTokenList<SuperTokenEntry>(url);
  return tokens.filter(
    (t) => t.chainId === chainId && t.extensions?.superTokenInfo !== undefined,
  );
}

/** Completions qualify duplicate symbols with the selected address.
 * The symbol itself may contain a colon. */
export function qualifiedSuperToken(input: string) {
  const colon = input.lastIndexOf(":");
  if (colon < 0) return;
  const address = input.slice(colon + 1);
  if (isAddress(address))
    return { symbol: input.slice(0, colon), address: getAddress(address) };
}

/**
 * Resolve a `supertoken`-typed arg to a SuperToken address: an address
 * passes through, a symbol (USDCx, xDAIx, …) is looked up in the Superfluid
 * token list for the current chain.
 */
export async function resolveSuperToken(
  module: Module,
  symbolOrAddress: string,
): Promise<Address> {
  if (isAddress(symbolOrAddress)) return symbolOrAddress;

  const qualified = qualifiedSuperToken(symbolOrAddress);
  if (qualified) return qualified.address;

  const chainId = await module.getChainId();
  const tokens = await fetchSuperTokens(module, chainId);
  const entry = tokens.find((t) => t.symbol === symbolOrAddress);
  if (!entry || !isAddress(entry.address)) {
    throw new ErrorException(
      `SuperToken ${symbolOrAddress} not found in ${tokenListUrl(module)} for ${chainLabel(chainId)}`,
    );
  }
  return getAddress(entry.address);
}

/** Underlying ERC-20 of a SuperToken; zero address for native-asset SuperTokens (ETHx, xDAIx). */
export async function getUnderlyingToken(
  module: Module,
  superToken: Address,
): Promise<Address> {
  const client = await module.getClient();
  try {
    return (await client.readContract({
      address: superToken,
      abi: superTokenAbi as Abi,
      functionName: "getUnderlyingToken",
    })) as Address;
  } catch (err) {
    rethrowUnanswered(err);
    throw new ErrorException(
      `${superToken} does not look like a SuperToken (getUnderlyingToken() reverted)`,
    );
  }
}

/**
 * Whether a SuperToken is the chain's native-asset SuperToken (ETHx,
 * xDAIx, …), which wraps via payable upgradeByETH instead of an ERC-20
 * pull. Detected against the metadata nativeTokenWrapper — NOT via
 * getUnderlyingToken(), which returns WXDAI-style wrapped natives on some
 * chains (Gnosis xDAIx) and the zero address on others.
 */
export function isNativeSuperToken(
  chainId: number,
  superToken: Address,
): boolean {
  const native = NATIVE_SUPERTOKEN[chainId];
  return native !== undefined && getAddress(native) === getAddress(superToken);
}

/** Pure SuperTokens have no underlying to wrap or unwrap. */
export function isPureSuperToken(underlying: Address): boolean {
  return underlying === zeroAddress;
}

/**
 * Scale an underlying-token amount to the SuperToken's 18-decimal
 * representation (SuperTokens are always 18 decimals; USDC is 6).
 */
export async function toSuperTokenAmount(
  module: Module,
  underlying: Address,
  amount: SmartAmount,
): Promise<SmartAmount> {
  const client = await module.getClient();
  const decimals = (await client.readContract({
    address: underlying,
    abi: erc20Abi,
    functionName: "decimals",
  })) as number;
  if (decimals > 18) {
    throw new ErrorException(
      `tokens with more than 18 decimals are not supported (got ${decimals})`,
    );
  }
  return smartArithmetic(module, "*", amount, 10n ** BigInt(18 - decimals));
}

/** Symbols resolve at build time; typed runtime addresses pass to call encoding. */
export async function resolveSmartSuperToken(
  module: Module,
  token: string | Live,
): Promise<Address | Live> {
  if (isRuntimeValue(token)) {
    if (token.abiType.type !== "address")
      throw new ErrorException("runtime SuperTokens must be addresses");
    return token;
  }
  return resolveSuperToken(module, token);
}
