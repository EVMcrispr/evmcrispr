import type { Action } from "@evmcrispr/sdk";
import type { ActionReport } from "@evmcrispr/sdk/host";
import type { WalletClient } from "viem";

import {
  getDiagnostics as getDiagnosticsImpl,
  type ParseDiagnostic,
} from "../diagnostics";
import { type DocumentSymbol, getDocumentSymbols } from "../documentSymbols";
import type { EvmlAST } from "../EvmlAST";
import { Interpreter } from "../interpreter/Interpreter";
import { parseScript } from "../parsers/script";
import { EvmlWorkspace } from "../Workspace";
import {
  type ExecuteOptions,
  type ExecutionResult,
  executeScript,
} from "./execute";
import type { ModuleRegistry } from "./registry";
import {
  type SimulateOptions,
  type SimulationResult,
  simulateScript,
} from "./simulate";
import type { EvmlConfig } from "./types";

export interface InterpretOptions {
  /** Execution hook for a custom host. Supplying this enables service writes
   *  even if the callback itself only logs actions. `report.sent(hash)`
   *  shows the sent hash on the action's transaction box. */
  onAction?: (action: Action, report?: ActionReport) => Promise<unknown>;
  /** Cancels the run between nodes (and inside abort-aware commands). */
  signal?: AbortSignal;
}

/**
 * A parsed-on-demand EVML script bound to a tag's registry and config.
 * Construction is cheap (source text only); each `interpret`/`simulate`/
 * `execute` call runs on a fresh interpreter, so re-running a script has
 * clean-state semantics.
 */
export class EvmlScript {
  readonly source: string;
  readonly #registry: ModuleRegistry;
  readonly #config: EvmlConfig;

  #ast?: EvmlAST;
  #diagnostics?: ParseDiagnostic[];

  constructor(source: string, registry: ModuleRegistry, config: EvmlConfig) {
    this.source = source;
    this.#registry = registry;
    this.#config = config;
  }

  /** The script's source — lets fragments compose inside other `evml`
   *  templates. */
  toString(): string {
    return this.source;
  }

  /** Parsed AST (lazy, cached). Throws on hard parse failure. */
  get ast(): EvmlAST {
    if (!this.#ast) {
      this.#ast = parseScript(this.source).ast;
    }
    return this.#ast;
  }

  /** Parse diagnostics (lazy, cached). Never throws. */
  get diagnostics(): ParseDiagnostic[] {
    if (!this.#diagnostics) {
      this.#diagnostics = getDiagnosticsImpl(this.source);
    }
    return this.#diagnostics;
  }

  /** Document symbols for outline views. */
  get symbols(): DocumentSymbol[] {
    return getDocumentSymbols(this.source);
  }

  /** Full validation: syntactic parse diagnostics plus static semantic
   *  diagnostics (unknown commands/helpers/modules, wrong argument counts,
   *  unknown options, undefined variables, type mismatches, …). Loads the
   *  modules the script `load`s to resolve their schemas; no RPC. An
   *  external module (`load --from ipfs://…`) is fetched from IPFS unless
   *  `remoteModules` is false: it is then left unchecked and its alias is
   *  listed in `unfetched`. Never throws. */
  async validate(options: { remoteModules?: boolean } = {}): Promise<{
    diagnostics: ParseDiagnostic[];
    valid: boolean;
    /** External modules not fetched, so not checked. */
    unfetched: string[];
  }> {
    const workspace = new EvmlWorkspace(this.#registry, this.#config);
    workspace.setRemoteModules(options.remoteModules ?? true);
    const diagnostics = await workspace.getFullDiagnostics(this.source);
    const valid = diagnostics.every((d) => d.severity !== "error");
    return { diagnostics, valid, unfetched: workspace.unfetchedModules };
  }

  /** Resolve actions in a dry run unless an execution hook is supplied.
   *  A dry run still performs network reads, including quote requests. */
  async interpret(options: InterpretOptions = {}): Promise<Action[]> {
    const interpreter = new Interpreter(this.#registry, this.#config);
    return interpreter.interpret(this.source, options.onAction, {
      signal: options.signal,
    });
  }

  /** Run the script inside a `sim:fork` fork. Requires the `sim` module
   *  to be registered. */
  simulate(options: SimulateOptions = {}): Promise<SimulationResult> {
    return simulateScript(this.source, this.#registry, this.#config, options);
  }

  /** Interpret and execute every action with `walletClient` via the
   *  built-in executor. */
  execute(
    walletClient: WalletClient | undefined,
    options: ExecuteOptions = {},
  ): Promise<ExecutionResult> {
    return executeScript(
      this.source,
      this.#registry,
      this.#config,
      walletClient,
      options,
    );
  }
}
