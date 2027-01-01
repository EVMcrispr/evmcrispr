import type { SimulationScope } from "@evmcrispr/sdk";
import { ErrorException } from "@evmcrispr/sdk";
import {
  failureDiagnostic,
  type ProjectionDiagnostic,
} from "@evmcrispr/sdk/host";
import { type Address, isAddress } from "viem";

import { Interpreter } from "../interpreter/Interpreter";
import { emptyScope } from "../interpreter/root-simulation";
import { plainDiagnostic } from "../worker/protocol";
import type { ModuleRegistry } from "./registry";
import type { EvmlConfig } from "./types";

const backends = [
  "anvil",
  "hardhat",
  "tenderly",
  "tenderly-multichain",
  "ethereumjs",
  "revm",
  "rpc",
] as const;

export interface SimulateOptions {
  blockNumber?: number;
  /** Account the script is run by, until it says `switch --as`. */
  from?: Address;
  /** What its forks run on, unless a `sim:fork` says another. */
  using?: (typeof backends)[number];
  /** The token of a backend that needs one (tenderly). */
  authToken?: string;
  /** Cancels the simulation between actions and aborts fork RPC fetches. */
  signal?: AbortSignal;
  /** Ask for assertions suggested from what the run did. `tolerance` is the
   *  percent of a balance change an amount check allows (default 1);
   *  `executor` is the account whose balances are guarded (default `from`);
   *  `exact` asks for amounts at exactly what the run left, for a batch
   *  that executes as soon as it is signed (`SuggestEnv.exact`). */
  suggest?:
    | boolean
    | { tolerance?: number; executor?: Address; exact?: boolean };
}

/** What the script did: in itself, and in each of its forks (`forks`). */
export interface SimulationResult extends SimulationScope {
  /** Log-listener output captured during the run (per-action results). */
  logs: string[];
  /** Why it failed, when a read could not be answered after the earlier
   *  actions: what was asked, and the lines of both. */
  diagnostic?: ProjectionDiagnostic;
}

const invalidOption = (options: SimulateOptions): string | undefined => {
  const { from, blockNumber, using } = options;
  if (from !== undefined && (typeof from !== "string" || !isAddress(from)))
    return "from must be an EVM address";
  if (
    blockNumber !== undefined &&
    (!Number.isSafeInteger(blockNumber) || blockNumber < 0)
  )
    return "blockNumber must be a non-negative safe integer";
  if (using !== undefined && !backends.includes(using))
    return `using must be one of ${backends.join(", ")}`;
  return undefined;
};

/**
 * Run `source`, as it is written, in a simulation: nothing it does leaves
 * it. A `sim:fork` in it is a scope of its own inside that one. Script
 * failures are reported via `{ success: false, error }` — this never throws
 * for them.
 */
export async function simulateScript(
  source: string,
  registry: ModuleRegistry,
  config: EvmlConfig,
  options: SimulateOptions = {},
): Promise<SimulationResult> {
  if (!registry.has("sim")) {
    throw new ErrorException(
      "simulate() needs the sim module: register it with evml.use(sim) " +
        "(import sim from '@evmcrispr/module-sim')",
    );
  }

  const logs: string[] = [];
  const interpreter = new Interpreter(registry, {
    ...config,
    account: options.from ?? config.account,
    onOutput: config.onOutput
      ? (message) => {
          logs.push(message);
          config.onOutput!(message);
        }
      : undefined,
  });
  interpreter.registerLogListener((message) => {
    logs.push(message);
  });

  if (options.suggest) {
    const asked = options.suggest === true ? {} : options.suggest;
    // A percentage: anything else would put a floor above the simulated
    // balance, or nowhere.
    const given = asked.tolerance ?? 1;
    const tolerance = Number.isFinite(given)
      ? Math.min(100, Math.max(0, given))
      : 1;
    interpreter.suggestAssertions({
      tolerance,
      executor: asked.executor,
      ...(asked.exact ? { exact: true } : {}),
    });
  }

  const refused = invalidOption(options);
  if (refused) return { ...emptyScope(), logs, error: refused };

  const { scope, error } = await interpreter.simulate(source, {
    signal: options.signal,
    using: options.using,
    blockNumber: options.blockNumber,
    authToken: options.authToken,
  });
  const diagnostic = failureDiagnostic(error);
  return {
    ...scope,
    logs,
    ...(diagnostic ? { diagnostic: plainDiagnostic(diagnostic) } : {}),
  };
}
