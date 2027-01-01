import type { IModuleConstructor, ModuleChainDef } from "@evmcrispr/sdk";
import type { Entry } from "@evmcrispr/sdk/host";
import type { Address, Transport } from "viem";

/**
 * Environment configuration shared by the `evml` tag, the interpreter and
 * the editor workspace. Everything here is known *before* a script exists;
 * per-run options (wallet client, abort signal, ...) live on the method
 * arguments instead.
 */
export interface EvmlConfig {
  /** Explicit host input, exposed through @fetch(stdin:). No filesystem access. */
  stdin?: string;
  /** Sender account used by commands that need a connected account. */
  account?: Address;
  /** The account calls are sent from when it is not the connected one
   *  (what `@sender` resolves to); defaults to `account`. */
  sender?: Address;
  /** Initial chain id. Defaults to mainnet. */
  chainId?: number;
  /** Per-chain viem transports. Chains without an entry fall back to
   *  viem's default `http()` transport. */
  transports?: Record<number, Transport>;
  /** The lines of a run, for hosts that only print: each entry as text,
   *  once for every time it says something new. */
  onLog?: (line: string) => void;
  /** What a console shows: an entry that is new or changed, whole each
   *  time. One that is not `permanent` is what the run is busy with right
   *  now: it is sent once more, not `active`, when it is to go. */
  onEntry?: (entry: Entry) => void;
  /** Wait for entries that hold the run (default true). False ends
   *  them as "Stopped following" when the script ends. */
  follow?: boolean;
  /** Say what each transaction does, in an entry of its own: by the registry
   *  of clear signing (ERC-7730) if it describes it, and by its ABI if not.
   *  Experimental; off unless asked for. */
  details?: boolean;
  /** Printed text, without its terminating newline. When absent, it is an
   *  entry like any other. */
  onOutput?: (message: string) => void;
  /** Line listener, invoked as the interpreter advances through the
   *  script (`null` when the run finishes). */
  onLine?: (line: number | null) => void;
}

export type ModuleLoader = () => Promise<{ default: IModuleConstructor }>;

/**
 * Accepted inputs of `evml.use(...)`: an eagerly imported module class
 * (its `moduleName` static provides the registration name) or a lazy
 * loader entry, which keeps code-splitting in bundled apps.
 */
export type ModuleInput =
  | IModuleConstructor
  | {
      name: string;
      load: ModuleLoader;
      description?: string;
      /** Only available when `VITE_PUBLIC_EXPERIMENTAL` is enabled. */
      experimental?: boolean;
      /** Chains the module ships (its `src/chains.ts`), registered on
       *  `use` so `switch <id>` works before the module is even loaded. */
      chains?: ModuleChainDef[];
    };
