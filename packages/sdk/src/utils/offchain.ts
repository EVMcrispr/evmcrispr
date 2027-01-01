import type { Module } from "../Module";
import type { OffchainOverlay } from "../types/modules";

/** A copy of the containers in `value`: what is recorded is often a map that
 *  later commands add to. Anything else is shared. */
function copied<T>(value: T): T {
  if (value instanceof Map)
    return new Map([...value].map(([k, v]) => [k, copied(v)])) as T;
  if (value instanceof Set) return new Set([...value].map(copied)) as T;
  if (Array.isArray(value)) return value.map(copied) as T;
  if (value && Object.getPrototypeOf(value) === Object.prototype)
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, copied(v)]),
    ) as T;
  return value;
}

/** Map-backed `OffchainOverlay`; one per interpreter run. */
export function createOffchainOverlay(): OffchainOverlay {
  const entries = new Map<string, unknown>();
  return {
    get<T>(key: string) {
      return entries.get(key) as T | undefined;
    },
    set(key, value) {
      entries.set(key, value);
    },
    update<T>(key: string, fn: (prev: T | undefined) => T) {
      const next = fn(entries.get(key) as T | undefined);
      entries.set(key, next);
      return next;
    },
    delete(key) {
      entries.delete(key);
    },
    checkpoint() {
      const before = copied(entries);
      return () => {
        entries.clear();
        for (const [key, value] of before) entries.set(key, value);
      };
    },
  };
}

/**
 * Read an off-chain value through the simulation overlay: the recorded
 * value when a command in the enclosing `sim:fork` wrote one, the fetcher's
 * result otherwise. Wrap a module's API-client reads with this so simulated
 * writes shadow the network.
 */
export async function overlaid<T>(
  module: Module,
  key: string,
  fetcher: () => Promise<T>,
): Promise<T> {
  const hit = module.context.offchain.get<T>(key);
  return hit === undefined ? fetcher() : hit;
}
