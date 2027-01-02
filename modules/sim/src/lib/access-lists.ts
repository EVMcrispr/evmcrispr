import { type Hex, numberToHex } from "viem";
import { rpcFetch } from "./backend";

export type ListEntry = { address: Hex; storageKeys: Hex[] };

/** What a list is asked for. */
export interface Listed {
  from: string;
  to?: string;
  data?: string;
  value?: string;
}

/** How many slots one access-list prefetch fetches at most. */
export const MAX_PREFETCH_SLOTS = 5000;

const word = (hex: unknown) => numberToHex(BigInt(hex as Hex), { size: 32 });

/** A balance no simulated sender runs out of, for the node's access list. */
const AMPLE_BALANCE = "0xffffffffffffffffffffffffffffffff";

/**
 * What the node says a transaction reads (eth_createAccessList), to fetch it
 * together and not as the EVM comes to it. It is a hint: it tells the accounts
 * and slots touched on the chain's state with the run's cheats, not with what
 * the run's transactions wrote.
 */
export function accessLists(url: string, blockTag: Hex, signal?: AbortSignal) {
  /** What the run's cheats changed, for the node to see the fork's accounts as
   *  the run left them, not as the chain has them (a Safe's delegatecall runs
   *  on code put there for it). */
  let cheats = new Map<
    string,
    { code?: string; balance?: string; stateDiff?: Record<string, string> }
  >();
  // How the node answers: with the cheats as state overrides, without them (a
  // node that refuses overrides), or not at all.
  let mode: "overrides" | "plain" | "none" = "overrides";

  /** Never throws: a node that refuses the overrides is asked without them,
   *  one without the method is not asked again, and anything else is no list. */
  async function ask({ from, to, data, value }: Listed): Promise<ListEntry[]> {
    if (mode === "none") return [];
    const call = {
      from,
      ...(to && { to }),
      ...(data && { data }),
      ...(value && { value }),
    };
    const overrides: Record<string, object> = Object.fromEntries(cheats);
    const sender = from.toLowerCase();
    overrides[sender] = { ...overrides[sender], balance: AMPLE_BALANCE };
    try {
      const result = await rpcFetch(
        url,
        "eth_createAccessList",
        mode === "overrides" ? [call, blockTag, overrides] : [call, blockTag],
        signal,
      );
      return Array.isArray(result?.accessList) ? result.accessList : [];
    } catch (err) {
      if (signal?.aborted) return [];
      const message = err instanceof Error ? err.message : String(err);
      if (
        mode === "overrides" &&
        /invalid (params|argument)|-32602/i.test(message)
      ) {
        mode = "plain";
        return ask({ from, to, data, value });
      }
      if (
        /not (whitelisted|supported|found|available)|does not exist|-32601/i.test(
          message,
        )
      )
        mode = "none";
      return [];
    }
  }

  return {
    ask,
    /** Notes what a cheat changed, for the lists asked from now on. */
    cheated(method: string, [address, ...params]: unknown[]) {
      const key = String(address).toLowerCase();
      const was = cheats.get(key);
      if (method.endsWith("_setBalance"))
        cheats.set(key, { ...was, balance: params[0] as string });
      else if (method.endsWith("_setCode"))
        cheats.set(key, { ...was, code: params[0] as string });
      else if (method.endsWith("_setStorageAt"))
        cheats.set(key, {
          ...was,
          stateDiff: {
            ...was?.stateDiff,
            [word(params[0])]: word(params[1]),
          },
        });
    },
    /** Returns what puts the cheats back. */
    snapshot() {
      const saved = new Map(cheats);
      return () => {
        cheats = saved;
      };
    },
  };
}
