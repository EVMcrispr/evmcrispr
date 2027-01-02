import type { Chain, PublicClient, Transport } from "viem";
import { getContractAddress } from "viem";
import { ErrorException, ExperimentalDisabledError } from "./errors";
import type {
  Address,
  CommandExpressionNode,
  CommandFunction,
  Commands,
  DefValue,
  HelperArgDefEntry,
  HelperFunction,
  HelperFunctionNode,
  HelperFunctions,
  ModuleContext,
  ModuleData,
  NodesInterpreters,
  TransactionAction,
} from "./types";
import { BindingsSpace, resolveCommand, resolveHelper } from "./types";
import { clientFor } from "./utils/clients";
import { substituteConfigDefault } from "./utils/configVars";
import { experimentalDisabledMessage } from "./utils/experimental";
import { Num } from "./utils/Num";
import type { ArgType, ConfigDef, CustomArgTypes } from "./utils/schema";
import { checkedNonce } from "./utils/transaction-options";
import { hostValue, type Value } from "./utils/value";

/** Only names the module declared are visible to a script. Tables made
 * by defineModule are already shared, prototype-free dictionaries. */
function names<T>(entries?: Record<string, T>): Record<string, T> {
  if (entries && Object.getPrototypeOf(entries) === null) return entries;
  return Object.assign(Object.create(null), entries);
}

/** In a structural run, ordinary sends consume the sender's nonce too.
 * Keep the count relative until a prediction actually needs an RPC read.
 * Both counters live in the reservations restored by a fork or a refusal. */
export async function notePreparedTransaction(
  module: Module,
  action: TransactionAction,
) {
  // Plain deployments already reserved their nonce when binding the address.
  if (action.expectedContractAddress || action.readOnly || action.plannedCall)
    return;
  const from = action.from ?? (await module.getSender().catch(() => undefined));
  if (!from) return;
  const chain = action.chainId ?? (await module.getChainId());
  const key = `${chain}:${from.toLowerCase()}`;
  const { nonces } = module;
  if (action.nonce !== undefined) {
    nonces[key] = Math.max(nonces[key] ?? 0, checkedNonce(action.nonce) + 1);
    return;
  }
  const queued = `queued:${key}`;
  nonces[queued] = (nonces[queued] ?? 0) + 1;
  if (nonces[key] !== undefined) nonces[key]++;
}

export abstract class Module {
  readonly name: string;
  readonly commands: Commands<any>;
  readonly helpers: HelperFunctions<any>;
  readonly helperReturnTypes: Record<string, ArgType>;
  readonly helperHasArgs: Record<string, boolean>;
  readonly helperArgDefs: Record<string, HelperArgDefEntry[]>;
  readonly helperDescriptions: Record<string, string>;
  readonly commandDescriptions: Record<string, string>;
  readonly constants: Record<string, string>;
  readonly types: CustomArgTypes;
  readonly context: ModuleContext;
  readonly configs: ConfigDef[];
  /** Command names hidden because they are experimental and
   *  `VITE_PUBLIC_EXPERIMENTAL` is not enabled. */
  readonly experimentalCommands: string[];
  /** Helper names hidden for the same reason. */
  readonly experimentalHelpers: string[];
  /** Registry keys that are on-chain faces (`name!`). */
  readonly helperOnchain: Record<string, boolean>;
  /** Declared `batchable: false` flags (only false values recorded). */
  readonly helperBatchable: Record<string, boolean>;
  /** Helpers declared `switchesChain` (only true values recorded). */
  readonly helperSwitchesChain: Record<string, boolean>;
  /** On-chain faces that check the number of their arguments themselves. */
  readonly helperCountsOwnArgs: Record<string, boolean>;
  readonly helperFacesDiffer: Record<string, boolean>;
  /** The `def @name!` of a module defined in EVML, by `name!`. */
  readonly onchainDefs: ReadonlyMap<string, DefValue> = new Map();

  constructor(data: ModuleData & { name: string }, context: ModuleContext) {
    this.name = data.name;
    this.context = context;
    this.commands = names(data.commands);
    this.helpers = names(data.helpers);
    this.helperReturnTypes = names(data.helperReturnTypes);
    this.helperHasArgs = names(data.helperHasArgs);
    this.helperArgDefs = names(data.helperArgDefs);
    this.helperDescriptions = names(data.helperDescriptions);
    this.commandDescriptions = names(data.commandDescriptions);
    this.constants = names(data.constants);
    this.types = names(data.types);
    this.configs = (data.configs ?? []).map((def) =>
      def.sensitive === undefined && /(?:Key|Jwt)$/.test(def.name)
        ? { ...def, sensitive: true }
        : def,
    );
    this.experimentalCommands = data.experimentalCommands ?? [];
    this.experimentalHelpers = data.experimentalHelpers ?? [];
    this.helperOnchain = names(data.helperOnchain);
    this.helperBatchable = names(data.helperBatchable);
    this.helperSwitchesChain = names(data.helperSwitchesChain);
    this.helperCountsOwnArgs = names(data.helperCountsOwnArgs);
    this.helperFacesDiffer = names(data.helperFacesDiffer);
  }

  // --- Convenience accessors delegating to context ---

  get bindingsManager() {
    return this.context.bindingsManager;
  }

  get nonces() {
    return this.context.nonces;
  }

  get ipfsResolver() {
    return this.context.ipfsResolver;
  }

  /** Simulated off-chain state recorded inside `sim:fork`. */
  get offchain() {
    return this.context.offchain;
  }

  buildConfigVar(name: string): string {
    return `$${this.name}:${name}`;
  }

  /** Snapshot of this module's metadata for MODULE-space bindings (editor
   *  cache and runtime config resolution). */
  toModuleData(): ModuleData {
    return {
      commands: this.commands,
      helpers: this.helpers,
      helperReturnTypes: this.helperReturnTypes,
      helperHasArgs: this.helperHasArgs,
      helperArgDefs: this.helperArgDefs,
      helperDescriptions: this.helperDescriptions,
      commandDescriptions: this.commandDescriptions,
      constants: this.constants,
      types: this.types,
      configs: this.configs,
      experimentalCommands: this.experimentalCommands,
      experimentalHelpers: this.experimentalHelpers,
      helperOnchain: this.helperOnchain,
      helperBatchable: this.helperBatchable,
      helperSwitchesChain: this.helperSwitchesChain,
      helperCountsOwnArgs: this.helperCountsOwnArgs,
      helperFacesDiffer: this.helperFacesDiffer,
    };
  }

  async interpretCommand(
    c: CommandExpressionNode,
    interpreters: NodesInterpreters,
  ): Promise<ReturnType<CommandFunction<this>>> {
    const commandOrLoader = this.commands[c.name];

    if (!commandOrLoader) {
      if (this.experimentalCommands.includes(c.name)) {
        throw new ExperimentalDisabledError(
          experimentalDisabledMessage("command", c.name),
        );
      }
      throw new ErrorException(`command not found on module ${this.name}`);
    }

    const command = await resolveCommand(commandOrLoader);
    return command.run(this, c, interpreters);
  }

  async interpretHelper(
    h: HelperFunctionNode,
    interpreters: NodesInterpreters,
  ): Promise<ReturnType<HelperFunction<this>>> {
    const helperOrLoader = this.helpers[h.name];
    if (!helperOrLoader) {
      if (this.experimentalHelpers.includes(h.name)) {
        throw new ExperimentalDisabledError(
          experimentalDisabledMessage("helper", h.name),
        );
      }
      throw new ErrorException(`helper not found on module ${this.name}`);
    }
    const helper = await resolveHelper(helperOrLoader);
    return helper(this, h, interpreters);
  }

  /** Read this module's own declared config variable: the `set` value if
   *  present, otherwise the declared default (with `{chainId}`-style
   *  placeholders substituted from `vars`). Throws on undeclared keys so
   *  module-code typos surface immediately. */
  getConfigBinding(name: string, vars?: Record<string, string | number>): any {
    const def = this.configs.find((c) => c.name === name);
    if (!def) {
      throw new ErrorException(
        `module ${this.name} declares no config variable "${name}" — declare it in src/configs.ts`,
      );
    }
    const identifier = this.buildConfigVar(name);
    if (
      def.sensitive &&
      this.context.preview &&
      (def.default !== undefined ||
        this.bindingsManager.hasBinding(identifier, BindingsSpace.USER))
    )
      throw new ErrorException(
        `${identifier} is unavailable during editor previews`,
      );
    const set = this.bindingsManager.getBindingValue(
      identifier,
      BindingsSpace.USER,
    );
    if (set !== undefined && set !== null) return hostValue(set);
    if (def.default === undefined) return undefined;
    return substituteConfigDefault(def.default, this.name, name, vars);
  }

  async #nextNonce(address: Address, chainId: number) {
    const key = `${chainId}:${address.toLowerCase()}`;
    const client = await clientFor(this, chainId);
    const count = checkedNonce(await client.getTransactionCount({ address }));
    // The state read may have them already.
    const queued = this.context.prepared?.covers(chainId)
      ? 0
      : (this.nonces[`queued:${key}`] ?? 0);
    return checkedNonce(Math.max(count + queued, this.nonces[key] ?? 0));
  }

  /**
   * Address of the next plain-CREATE deployment from `address` (nonce-derived
   * — CREATE2/CREATE3 are salt-based and need no reservation), and reserve
   * its nonce. The nonce is the on-chain transaction count, unless
   * transactions queued earlier in the script (not yet executed, so not
   * reflected in the count) advanced past it. Pass `nonce` to reserve a
   * caller-chosen one instead (e.g. a --nonce override).
   */
  async reserveNextAddress(
    address: Address,
    opts: { nonce?: bigint; chainId?: number } = {},
  ): Promise<Address> {
    const chainId = opts.chainId ?? (await this.getChainId());
    const key = `${chainId}:${address.toLowerCase()}`;
    let nonce: number;
    if (opts.nonce !== undefined) {
      nonce = checkedNonce(opts.nonce);
    } else {
      nonce = await this.#nextNonce(address, chainId);
    }
    this.nonces[key] = Math.max(this.nonces[key] ?? 0, nonce + 1);
    return getContractAddress({ from: address, nonce: BigInt(nonce) });
  }

  /**
   * Like `reserveNextAddress` but read-only: the address of the CREATE
   * happening `offset` deployments after the ones already queued, reserving
   * nothing.
   */
  async predictNextAddress(
    address: Address,
    offset: number | bigint | Num = 0,
    chainId?: number,
  ): Promise<Address> {
    const delta = Num(offset);
    if (!delta.isInteger())
      throw new ErrorException("CREATE nonce offset must be an integer");
    const chain = chainId ?? (await this.getChainId());
    const base = await this.#nextNonce(address, chain);
    return getContractAddress({
      from: address,
      nonce: BigInt(checkedNonce(BigInt(base) + delta.toBigInt())),
    });
  }

  /** Set a variable of the script, as `set $name value` does. What a command
   *  makes is one of its `outputs` instead. */
  setVariable(name: string, value: Value): void {
    this.bindingsManager.setBinding(
      name,
      value,
      BindingsSpace.USER,
      true,
      undefined,
      true,
    );
  }

  async getClient(): Promise<PublicClient> {
    return this.context.getClient();
  }

  /** Follow time or recheck a precondition after waiting for a wallet.
   *  Values used to build a transaction still come from getClient(). */
  getLiveClient(): Promise<PublicClient> {
    return this.context.getLiveClient?.() ?? this.getClient();
  }

  getTransport(chainId: number): Transport {
    return this.context.getTransport(chainId);
  }

  async getChainId(): Promise<number> {
    return this.context.getChainId();
  }

  async getChain(): Promise<Chain | undefined> {
    return this.context.getChain();
  }

  switchChainId(chainId: number): PublicClient {
    return this.context.switchChainId(chainId);
  }

  async getConnectedAccount(retreiveInjected?: boolean): Promise<Address> {
    return this.context.getConnectedAccount(retreiveInjected);
  }

  /** The account the current calls are sent from (see `@sender`). */
  async getSender(): Promise<Address> {
    return this.context.getSender();
  }
}
