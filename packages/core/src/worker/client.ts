import type { Action } from "@evmcrispr/sdk";
import type { ActionHoldState, ActionReport, Entry } from "@evmcrispr/sdk/host";
import { endEntry } from "@evmcrispr/sdk/host";
import type { Transport, WalletClient } from "viem";
import { http } from "viem";

import {
  type ExecuteOptions,
  type ExecutionResult,
  executeScript,
} from "../evml/execute";
import { ModuleRegistry } from "../evml/registry";
import type { SimulateOptions, SimulationResult } from "../evml/simulate";
import type { EvmlConfig } from "../evml/types";
import { EntryLines } from "../interpreter/entry-lines";
import {
  deserializeError,
  type MainToWorkerMessage,
  type SerializedError,
  type SimulateRequestOptions,
  serializeError,
  type WorkerEvmlConfig,
  type WorkerLike,
  type WorkerToMainMessage,
} from "./protocol";

export type {
  SerializedError,
  WorkerEvmlConfig,
  WorkerLike,
} from "./protocol";

/** Worker config plus the main-thread callbacks the client bridges. */
export interface WorkerEvmlClientConfig extends WorkerEvmlConfig {
  /** The lines of a run, for hosts that only print. */
  onLog?: (line: string) => void;
  /** An entry that is new or changed, whole each time. */
  onEntry?: (entry: Entry) => void;
  onOutput?: (message: string) => void;
  onLine?: (line: number | null) => void;
}

export interface WorkerEvmlScript {
  /** Run the script inside `sim:fork` — entirely in the worker. */
  simulate(options?: SimulateOptions): Promise<SimulationResult>;
  /** Interpret in the worker, execute every action on this thread with
   *  `walletClient` (signing and custom handlers never leave it). */
  execute(
    walletClient: WalletClient | undefined,
    options?: ExecuteOptions,
  ): Promise<ExecutionResult>;
}

/** Minimal worker-backed mirror of the `evml` tag: `.with()` + `.script()`.
 *  Validation/workspace features stay on the main-thread tag. */
export interface WorkerEvml {
  with(overrides: WorkerEvmlClientConfig): WorkerEvml;
  script(source: string): WorkerEvmlScript;
  /** Hard-stop the worker; pending runs reject and the next run respawns. */
  terminate(): void;
}

interface RunCallbacks {
  onEntry?(entry: Entry): void;
  onOutput?(message: string): void;
  onLine?(line: number | null): void;
  onAction?(actionId: number, action: Action): void;
  signal?: AbortSignal;
}

interface PendingRun extends RunCallbacks {
  started: boolean;
  resolve(value: unknown): void;
  reject(error: Error): void;
  cleanup(): void;
  /** The run's result promise, so `terminate()` can mark abandoned runs
   *  as handled before rejecting them (teardown must not surface
   *  unhandled-rejection noise for consumers that already moved on). */
  result?: Promise<unknown>;
  /** The entries the worker last reported going on: a killed or crashed
   *  worker never ends them, so the client does. */
  live: Map<string, Entry>;
}

/** How long a soft abort may go unanswered before the worker is killed —
 *  covers the VM stuck in a synchronous loop that never sees the signal. */
const DEFAULT_KILL_GRACE_MS = 2_000;

class WorkerManager {
  #factory: () => WorkerLike;
  #killGraceMs: number;
  #worker: WorkerLike | null = null;
  #ready: Promise<void> | null = null;
  #pending = new Map<string, PendingRun>();
  #nextRunId = 0;

  constructor(factory: () => WorkerLike, killGraceMs: number) {
    this.#factory = factory;
    this.#killGraceMs = killGraceMs;
  }

  #ensureWorker(): WorkerLike {
    if (this.#worker) return this.#worker;
    const worker = this.#factory();
    this.#worker = worker;
    this.#ready = new Promise<void>((resolve) => {
      worker.addEventListener(
        "message",
        (event: { data: WorkerToMainMessage }) => {
          if (worker !== this.#worker) return;
          if (event.data?.kind === "ready") resolve();
          this.#handleMessage(event.data);
        },
      );
    });
    worker.addEventListener("error", (event: { message?: string }) => {
      if (worker !== this.#worker) return;
      this.#crash(
        new Error(`EVML worker crashed: ${event.message ?? "unknown error"}`),
      );
    });
    return worker;
  }

  /** Terminate the worker and reject everything in flight. The next run
   *  lazily respawns a fresh worker. */
  #crash(error: Error): void {
    const pending = [...this.#pending.values()];
    this.#pending.clear();
    const worker = this.#worker;
    this.#worker = null;
    this.#ready = null;
    worker?.terminate();
    // What the entries followed may still be going on (a sent transaction,
    // a posted proposal): they only stop being followed.
    const detail =
      error.message === "Execution cancelled"
        ? "Stopped following"
        : "Stopped following: the EVML worker crashed";
    for (const run of pending) {
      run.cleanup();
      for (const entry of run.live.values()) {
        try {
          run.onEntry?.(
            entry.permanent
              ? endEntry(entry, "stopped", detail)
              : { ...entry, state: "stopped" },
          );
        } catch {
          // A host that has already torn down its display must not
          // prevent this run or any other from settling.
        }
      }
      run.live.clear();
      run.reject(error);
    }
  }

  terminate(): void {
    // Deliberate teardown: whoever still had runs in flight is being
    // abandoned by design, so pre-attach no-op handlers — otherwise the
    // rejections below count as unhandled and fail bun test runs.
    for (const run of this.#pending.values()) {
      run.result?.catch(() => {});
    }
    this.#crash(new Error("Execution cancelled"));
  }

  #handleMessage(msg: WorkerToMainMessage): void {
    if (!msg || msg.kind === "ready") return;
    const run = this.#pending.get(msg.id);
    if (!run) return;
    switch (msg.kind) {
      case "entry":
        if (msg.entry.state === "active") run.live.set(msg.entry.id, msg.entry);
        else run.live.delete(msg.entry.id);
        run.onEntry?.(msg.entry);
        break;
      case "output":
        run.onOutput?.(msg.message);
        break;
      case "line":
        run.onLine?.(msg.line);
        break;
      case "action":
        if (!run.signal?.aborted) run.onAction?.(msg.actionId, msg.action);
        break;
      case "result":
        this.#pending.delete(msg.id);
        run.cleanup();
        if (run.signal?.aborted) run.reject(new Error("Execution cancelled"));
        else if (msg.ok) run.resolve(msg.value);
        else run.reject(deserializeError(msg.error));
        break;
    }
  }

  async #send(message: MainToWorkerMessage): Promise<void> {
    const worker = this.#ensureWorker();
    await this.#ready;
    // A run can be cancelled before the worker is even listening.
    const run = this.#pending.get(message.id);
    if (!run || this.#worker !== worker) return;
    if (message.kind === "simulate" || message.kind === "interpret")
      run.started = true;
    worker.postMessage(message);
  }

  run(
    message:
      | {
          kind: "simulate";
          source: string;
          config: WorkerEvmlConfig;
          options: SimulateRequestOptions;
        }
      | { kind: "interpret"; source: string; config: WorkerEvmlConfig },
    callbacks: RunCallbacks,
  ): { id: string; result: Promise<unknown> } {
    const id = `run-${this.#nextRunId++}`;
    const { signal } = callbacks;

    const result = new Promise<unknown>((resolve, reject) => {
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      const onAbort = () => {
        if (!entry.started) {
          this.#pending.delete(id);
          entry.cleanup();
          reject(new Error("Execution cancelled"));
          return;
        }
        const kill = () => {
          if (this.#pending.get(id) === entry)
            this.#crash(new Error("Execution cancelled"));
        };
        killTimer = setTimeout(kill, this.#killGraceMs);
        void this.#send({ kind: "abort", id }).catch(kill);
      };
      const entry: PendingRun = {
        ...callbacks,
        started: false,
        resolve,
        reject,
        live: new Map(),
        cleanup: () => {
          if (killTimer !== undefined) clearTimeout(killTimer);
          signal?.removeEventListener("abort", onAbort);
        },
      };
      this.#pending.set(id, entry);

      if (signal?.aborted) {
        this.#pending.delete(id);
        reject(new Error("Execution cancelled"));
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });

      this.#send({ ...message, id }).catch((err) => {
        if (this.#pending.get(id) !== entry) return;
        this.#pending.delete(id);
        entry.cleanup();
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });

    const entry = this.#pending.get(id);
    if (entry) entry.result = result;

    return { id, result };
  }

  /** Tell the worker a proxied action was sent (its box shows the hash). */
  reportSent(id: string, actionId: number, hash: `0x${string}`): void {
    // A run the worker no longer serves (killed, crashed) needs no word,
    // and sending one would respawn a worker for nothing.
    if (!this.#pending.has(id)) return;
    this.#send({ kind: "action-progress", id, actionId, hash }).catch(() => {});
  }

  /** Tell the worker where a proxied action stands while it is held. */
  reportStatus(id: string, actionId: number, state: ActionHoldState): void {
    if (!this.#pending.has(id)) return;
    this.#send({ kind: "action-status", id, actionId, state }).catch(() => {});
  }

  /** Losing the receipt must never authorize the next action. */
  replyAction(
    id: string,
    actionId: number,
    outcome:
      | { ok: true; value: unknown }
      | { ok: false; error: SerializedError },
  ): void {
    if (!this.#pending.has(id)) return;
    const base = { kind: "action-result" as const, id, actionId };
    const message = outcome.ok
      ? { ...base, ok: true as const, value: outcome.value }
      : { ...base, ok: false as const, error: outcome.error };
    this.#send(message).catch(() => {
      if (!this.#pending.has(id)) return;
      const error = {
        name: "Error",
        message:
          "Could not pass the action result to the EVML worker. Check the wallet before retrying.",
      };
      this.#send({ ...base, ok: false, error }).catch(() => {
        if (this.#pending.has(id)) this.#crash(new Error(error.message));
      });
    });
  }
}

function toTransports(
  rpcUrls: Record<number, string> | undefined,
): Record<number, Transport> {
  const transports: Record<number, Transport> = {};
  for (const [chainId, url] of Object.entries(rpcUrls ?? {})) {
    transports[Number(chainId)] = http(url);
  }
  return transports;
}

/**
 * Worker-backed `evml` mirror. Interpretation (and the whole `sim:fork`
 * VM) runs inside the worker created by `workerFactory`; wallet signing
 * and action handlers stay on the calling thread.
 *
 * ```ts
 * const workerEvml = createWorkerEvml(
 *   () => new Worker(new URL("./evml.worker.ts", import.meta.url), { type: "module" }),
 *   { rpcUrls },
 * );
 * await workerEvml.with({ account }).script(source).simulate();
 * ```
 */
export function createWorkerEvml(
  workerFactory: () => WorkerLike,
  config: WorkerEvmlClientConfig = {},
  opts: { killGraceMs?: number } = {},
): WorkerEvml {
  const manager = new WorkerManager(
    workerFactory,
    opts.killGraceMs ?? DEFAULT_KILL_GRACE_MS,
  );
  return makeWorkerEvml(manager, config);
}

function makeWorkerEvml(
  manager: WorkerManager,
  config: WorkerEvmlClientConfig,
): WorkerEvml {
  const workerConfig = (
    account?: WorkerEvmlConfig["account"],
  ): WorkerEvmlConfig => ({
    stdin: config.stdin,
    account: config.account ?? account,
    sender: config.sender,
    chainId: config.chainId,
    rpcUrls: config.rpcUrls,
    follow: config.follow,
    details: config.details,
  });

  const script = (source: string): WorkerEvmlScript => ({
    async simulate(options: SimulateOptions = {}): Promise<SimulationResult> {
      const { signal, ...rest } = options;
      const lines = new EntryLines((line) => config.onLog?.(line));
      const onEntry = (entry: Entry) => {
        config.onEntry?.(entry);
        lines.entry(entry);
      };
      let printed = 0;
      const { result } = manager.run(
        { kind: "simulate", source, config: workerConfig(), options: rest },
        {
          signal,
          onEntry,
          onOutput:
            config.onOutput ??
            ((title) =>
              onEntry({
                id: `output-${++printed}`,
                title,
                state: "done",
                severity: "info",
                permanent: true,
              })),
          onLine: config.onLine,
        },
      );
      return result as Promise<SimulationResult>;
    },

    execute(
      walletClient: WalletClient | undefined,
      options: ExecuteOptions = {},
    ): Promise<ExecutionResult> {
      // Main-thread config for the handlers: same account/chain view as
      // the worker, with real viem transports for receipts and calls.
      const mainConfig: EvmlConfig = {
        stdin: config.stdin,
        account: config.account,
        sender: config.sender,
        chainId: config.chainId,
        transports: toTransports(config.rpcUrls),
        onLog: config.onLog,
        onEntry: config.onEntry,
        onOutput: config.onOutput,
        onLine: config.onLine,
      };
      return executeScript(
        source,
        // Modules live in the worker; the main-thread interpreter this
        // registry feeds is only the log/status plumbing.
        new ModuleRegistry(),
        mainConfig,
        walletClient,
        {
          ...options,
          interpretRunner: (src, dispatch, hooks) => {
            const { id, result } = manager.run(
              {
                kind: "interpret",
                source: src,
                config: workerConfig(hooks.account),
              },
              {
                signal: hooks.signal,
                onEntry: hooks.onEntry,
                onOutput: hooks.onOutput,
                onLine: hooks.onLine,
                onAction: (actionId, action) => {
                  const report: ActionReport = {
                    sent: (hash) => manager.reportSent(id, actionId, hash),
                    status: (state) =>
                      manager.reportStatus(id, actionId, state),
                  };
                  dispatch(action, report).then(
                    (value) =>
                      manager.replyAction(id, actionId, { ok: true, value }),
                    (err) =>
                      manager.replyAction(id, actionId, {
                        ok: false,
                        error: serializeError(err),
                      }),
                  );
                },
              },
            );
            return result.then(() => undefined);
          },
        },
      );
    },
  });

  return {
    with: (overrides) => makeWorkerEvml(manager, { ...config, ...overrides }),
    script,
    terminate: () => manager.terminate(),
  };
}
