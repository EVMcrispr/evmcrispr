import type { Data, Module } from "@evmcrispr/sdk";
import {
  activeSimMode,
  chainLabel,
  ErrorException,
  ErrorNotFound,
} from "@evmcrispr/sdk";
import aaveV3 from "./aave-v3";
import compoundV3 from "./compound-v3";
import spark from "./spark";
import type { LendingAdapter } from "./types";

/** All adapters, keyed by lowercased name (--using is case-insensitive). */
export const ADAPTERS: Record<string, LendingAdapter> = Object.create(null);
for (const adapter of [aaveV3, spark, compoundV3])
  ADAPTERS[adapter.name.toLowerCase()] = adapter;

/** Preference order for implicit adapter selection. */
export const DEFAULT_ORDER: LendingAdapter[] = [aaveV3, spark, compoundV3];

/**
 * Pick the lending adapter: the --using value when given (validated against
 * the current chain and sim mode), otherwise the first adapter in
 * DEFAULT_ORDER that fits.
 */
export async function resolveAdapter(
  module: Module,
  name: Data | string | undefined,
): Promise<LendingAdapter> {
  const chainId = await module.getChainId();
  const sim = activeSimMode(module);

  if (name !== undefined) {
    const adapter = ADAPTERS[String(name).toLowerCase()];
    if (!adapter) {
      const known = Object.values(ADAPTERS)
        .map((a) => a.name)
        .join(", ");
      throw new ErrorNotFound(
        `unknown lending adapter "${name}" (known: ${known})`,
      );
    }
    if (!adapter.supports(chainId)) {
      throw new ErrorException(
        `${adapter.name} is not available on ${chainLabel(chainId)}`,
      );
    }
    if (sim && adapter.kind !== "onchain") {
      throw new ErrorException(
        `${adapter.name} depends on off-chain APIs and is not deterministic inside a simulation`,
      );
    }
    return adapter;
  }

  for (const adapter of DEFAULT_ORDER) {
    if (!adapter.supports(chainId)) continue;
    if (sim && adapter.kind !== "onchain") continue;
    return adapter;
  }
  throw new ErrorNotFound(
    `no lending adapter available on ${chainLabel(chainId)}`,
  );
}

type ReadMethod = "healthFactor" | "apy" | "maxBorrow" | "debt";

/** Get an optional read method, failing clearly when the adapter lacks it. */
export function requireRead<K extends ReadMethod>(
  adapter: LendingAdapter,
  method: K,
): NonNullable<LendingAdapter[K]> {
  const fn = adapter[method];
  if (!fn) {
    throw new ErrorException(`${adapter.name} does not expose ${method}`);
  }
  return fn;
}

export const notOnchain = (adapter: LendingAdapter, method: string): string =>
  `${adapter.name} cannot evaluate ${method} on-chain — use the plain @${method} face, or pass --using with a protocol that can`;

/** What a protocol gives for both faces, where it may have a read only
 *  off-chain: Comet prices a borrow by looping over every collateral asset. */
export function requireCompile(
  adapter: LendingAdapter,
  method: "maxBorrow",
): NonNullable<LendingAdapter["maxBorrowValue"]> {
  const fn = adapter.maxBorrowValue;
  if (!fn) throw new ErrorException(notOnchain(adapter, method));
  return fn;
}
