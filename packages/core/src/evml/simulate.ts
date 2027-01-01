import type {
  Action,
  ArrayExpressionNode,
  CommandExpressionNode,
  Suggestion,
} from "@evmcrispr/sdk";
import {
  BindingsManager,
  ErrorException,
  NodeType,
  parseImportList,
  text,
} from "@evmcrispr/sdk";
import {
  failureDiagnostic,
  type ProjectionDiagnostic,
  serializeEvmlValue,
  sliceNodeText,
} from "@evmcrispr/sdk/host";
import { type Address, isAddress } from "viem";
import { isLoadCommand } from "../astWalk";

import { Interpreter } from "../interpreter/Interpreter";
import { parseScript } from "../parsers/script";
import { resolveSwitchChainId } from "../scriptWalk";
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
  /** Account the script is run by, passed as `sim:fork --as <from>`.
   *  Without it, a literal `--as` on the script's leading `switch`. */
  from?: Address;
  /** Fork backend passed as `sim:fork --using <backend>`. */
  using?: (typeof backends)[number];
  /** Auth token passed as `sim:fork --auth-token <token>` (tenderly). */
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

export interface SimulationResult {
  success: boolean;
  /** Log-listener output captured during the run (per-action results). */
  logs: string[];
  /** Every action the run dispatched, in execution order. `sim:fork`
   *  consumes its block's actions (and returns none), so these are
   *  observed at dispatch time — they include actions executed on the
   *  fork, each stamped with the chain id it targeted. */
  actions: Action[];
  error?: string;
  /** Why it failed, when a read could not be answered after the earlier
   *  actions: what was asked, and the lines of both. */
  diagnostic?: ProjectionDiagnostic;
  /** Suggested `assert` lines, when `suggest` was asked and the run
   *  succeeded. */
  suggestions?: Suggestion[];
  /** The run emitted more than the suggestions looked at: the list may be
   *  missing some. */
  suggestionsTruncated?: true;
  /** `suggest` was asked and the run succeeded, but no suggestions could
   *  be given with their guarantees, and this says why (a node that does
   *  not report where a transaction's currency went). `suggestions` is
   *  empty then. */
  suggestionsError?: string;
}

/** What a script's leading bare `switch` says, read from the text alone:
 *  the chain as it is written (when it is a known chain) and a literal
 *  `--as` address. Nothing for any other first statement. */
function leadingSwitch(first?: CommandExpressionNode): {
  on?: string;
  as?: string;
} {
  if (
    first?.name !== "switch" ||
    (first.module ?? "std") !== "std" ||
    first.args.some((a) => a.type === NodeType.BlockExpression)
  )
    return {};
  const chain = first.args[0];
  const id = resolveSwitchChainId(first, new BindingsManager());
  const as = first.opts.find((o) => o.name === "as")?.value;
  return {
    on:
      id === undefined
        ? undefined
        : chain.type === NodeType.Bareword
          ? String(chain.value)
          : String(id),
    as: as?.type === NodeType.AddressLiteral ? String(as.value) : undefined,
  };
}

/** The script as `simulateScript` runs it: inside a `sim:fork` built from
 *  the options and from the script's leading bare `switch`, so the fork
 *  starts on the chain and as the account the script says it runs with.
 *  Exported for its test. */
export function wrapScript(script: string, options: SimulateOptions): string {
  if (
    options.from !== undefined &&
    (typeof options.from !== "string" || !isAddress(options.from))
  )
    throw new ErrorException("from must be an EVM address");
  const { ast } = parseScript(script);
  const load = ast.body.find(
    (c) =>
      isLoadCommand(c) &&
      c.args[0]?.value === "sim" &&
      !c.opts.some((o) => o.name === "from"),
  );
  let preamble = "load sim";
  if (load?.loc) {
    // Look for commands, not words in comments, strings or import lists.
    const list = load.args[1];
    const imports =
      list?.type === NodeType.ArrayExpression
        ? parseImportList(list as ArrayExpressionNode).entries
        : [];
    const fork = imports
      .filter((i) => i.kind === "command" && i.sourceName === "fork")
      .map((i) => i.boundName);
    if (
      ast
        .getAllCommandsUntilLine(Infinity)
        .some((c) =>
          c.module
            ? c.module === "sim" && c.name === "fork"
            : fork.includes(c.name),
        )
    )
      return script;

    // The wrapper needs the user's load (including its imports) before the
    // fork. Leaving it inside the block would load the same module twice.
    const lines = script.split("\n");
    preamble = sliceNodeText(lines, load) ?? preamble;
    const { start, end } = load.loc;
    lines.splice(
      start.line - 1,
      end.line - start.line + 1,
      lines[start.line - 1].slice(0, start.col) +
        lines[end.line - 1].slice(end.col),
    );
    script = lines.join("\n");
  }
  const leading = leadingSwitch(ast.body[0]);
  const as = options.from ?? leading.as;
  const forkOpts: string[] = [];
  if (leading.on) {
    forkOpts.push(`--on ${leading.on}`);
  }
  if (options.blockNumber !== undefined) {
    if (!Number.isSafeInteger(options.blockNumber) || options.blockNumber < 0)
      throw new ErrorException(
        "blockNumber must be a non-negative safe integer",
      );
    forkOpts.push(`--block-number ${options.blockNumber}`);
  }
  if (as) {
    forkOpts.push(`--as ${as}`);
  }
  if (options.using !== undefined) {
    if (!backends.includes(options.using))
      throw new ErrorException(`using must be one of ${backends.join(", ")}`);
    forkOpts.push(`--using ${options.using}`);
  }
  if (options.authToken) {
    forkOpts.push(
      `--auth-token ${serializeEvmlValue(text(options.authToken))}`,
    );
  }

  const optsStr = forkOpts.length > 0 ? ` ${forkOpts.join(" ")}` : "";
  return `${preamble}\nsim:fork${optsStr} (\n${script}\n)`;
}

/**
 * Run `source` inside a `sim:fork` fork. Scripts that already fork
 * themselves (`load sim` + `sim:fork`) run unwrapped. Script failures are
 * reported via `{ success: false, error }` — this never throws for them.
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
  const dispatched: Action[] = [];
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
  interpreter.registerActionObserver((action) => {
    dispatched.push(action);
  });

  let suggestions: Suggestion[] | undefined;
  let truncated = false;
  let suggestionsError: string | undefined;
  if (options.suggest) {
    const asked = options.suggest === true ? {} : options.suggest;
    // A percentage: anything else would put a floor above the simulated
    // balance, or nowhere.
    const given = asked.tolerance ?? 1;
    const tolerance = Number.isFinite(given)
      ? Math.min(100, Math.max(0, given))
      : 1;
    interpreter.registerSuggestionSink(
      {
        tolerance,
        executor: asked.executor,
        ...(asked.exact ? { exact: true } : {}),
      },
      (found, info) => {
        suggestions = [...(suggestions ?? []), ...found];
        if (info?.truncated) truncated = true;
        if (info?.error) suggestionsError ??= info.error;
      },
    );
  }

  try {
    const script = wrapScript(source, options);
    // Returned actions are only those that escape execution (e.g. produced
    // outside any fork); actions run inside `sim:fork` are captured by the
    // dispatch observer instead.
    const returned = await interpreter.interpret(script, undefined, {
      signal: options.signal,
      // Explicit forks leave setup and cleanup outside their blocks. The
      // host is still simulating, so those lines must skip service writes.
      simulation: true,
    });
    return {
      success: true,
      logs,
      actions: [...dispatched, ...returned],
      ...(options.suggest
        ? { suggestions: suggestionsError ? [] : (suggestions ?? []) }
        : {}),
      ...(truncated && !suggestionsError
        ? { suggestionsTruncated: true as const }
        : {}),
      ...(suggestionsError ? { suggestionsError } : {}),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const diagnostic = failureDiagnostic(err);
    return {
      success: false,
      logs,
      actions: dispatched,
      error: message,
      ...(diagnostic ? { diagnostic: plainDiagnostic(diagnostic) } : {}),
    };
  }
}
