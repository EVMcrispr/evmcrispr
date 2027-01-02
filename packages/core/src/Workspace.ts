import Std, {
  checkModuleDeclaration,
  IPFS_FROM_RE,
  isModuleDefNode,
  moduleDeclaration,
  validModuleName,
} from "@evmcrispr/module-std";
import type {
  Binding,
  BlockExpressionNode,
  CommandExpressionNode,
  CompletionItem,
  IModuleConstructor,
  ImportValue,
  ModuleContext,
  Value,
} from "@evmcrispr/sdk";
import {
  BindingsManager,
  BindingsSpace,
  dataOf,
  ErrorException,
  ExperimentalDisabledError,
  NodeType,
  resolveChain,
  resolveModuleSource,
} from "@evmcrispr/sdk";
import type { HelperResolver, ModuleData, Position } from "@evmcrispr/sdk/host";
import {
  createOffchainOverlay,
  defaultTransport,
  experimentalDisabledMessage,
  IPFSResolver,
  isExperimentalEnabled,
  resolveHelper as resolveHelperFn,
} from "@evmcrispr/sdk/host";
import type { Chain, PublicClient, Transport } from "viem";
import { createPublicClient, http } from "viem";
import { mainnet } from "viem/chains";
import { getSemanticDiagnostics as getSemanticDiagnosticsImpl } from "./analysis";
import { isLoadCommand, isLoadLiteral, splitLoadTarget } from "./astWalk";
import {
  collectQualifiedModules,
  getAutoImportEdits as getAutoImportEditsImpl,
  type NormalizationRegion,
} from "./autoImport";
import {
  getCompletions as getCompletionsImpl,
  getKeywords as getKeywordsImpl,
} from "./completions";
import { synthesizeModuleData } from "./definitions";
import {
  getDiagnostics as getDiagnosticsImpl,
  type ParseDiagnostic,
} from "./diagnostics";
import {
  type DocumentSymbol,
  getDocumentSymbols as getDocumentSymbolsImpl,
} from "./documentSymbols";
import type { EvmlAST } from "./EvmlAST";
import type { ModuleRegistry } from "./evml/registry";
import type { EvmlConfig } from "./evml/types";
import { getHoverInfo as getHoverInfoImpl, type HoverInfo } from "./hover";
import { passthroughInterpreters, syntheticHelperNode } from "./interpreter";
import { readDefinition } from "./interpreter/moduleFiles";
import { parseScript } from "./parsers/script";
import {
  getRenameEdits as getRenameEditsImpl,
  prepareRename as prepareRenameImpl,
  type RenameEdit,
  type RenameRange,
  type RenameResult,
} from "./rename";
import {
  clientForChain,
  type PrewarmSnapshot,
  type VariableHistory,
  walkScript,
} from "./scriptWalk";
import {
  getSignatureHelp as getSignatureHelpImpl,
  type SignatureHelp,
} from "./signature";

/**
 * Long-lived editor/LSP session: completions, hover, signature help,
 * diagnostics, document symbols and prewarm. Holds the module cache and
 * prewarm state across keystrokes — create one per editor, feed it raw
 * script strings, and keep it alive between edits.
 */
export class EvmlWorkspace {
  readonly registry: ModuleRegistry;

  #std: Std;
  #chainId: number;
  #chain: Chain | undefined;
  #client: PublicClient | undefined;
  #transports?: Record<number, Transport>;
  #ipfsResolver: IPFSResolver;

  /** Registry schemas outlive a script. Only its own loads are in scope. */
  #moduleCache: BindingsManager;
  /** Helper, ABI and completion results shared until the next flush. */
  #results = new BindingsManager();
  /** A schema belongs to the whole source link, including the share key.
   * Keep the declared name so every load can check it independently. */
  #remoteModuleData = new Map<
    string,
    { declaredName: string; data: ModuleData }
  >();
  /** USER bindings produced by the most recent `prewarm(script)` call. */
  #scriptBindings?: BindingsManager;
  /** Per-variable `(line, value)` history from the most recent
   *  `prewarm(script)` call. Used by hover to render a variable's value
   *  as it stood at a specific line. */
  #variableHistory?: VariableHistory;
  /** Exact text the snapshot's lines and variable values belong to. */
  #prewarmedScript?: string;
  /** Whether a `load --from ipfs://…` module not fetched before is fetched
   *  to learn its schema, asked of the script being analysed. See
   *  `setRemoteModules`. */
  #fetchRemoteModules: boolean | ((script: string) => boolean) = true;
  /** Aliases the latest analysis left unfetched because of it. */
  #unfetchedModules: string[] = [];
  /** Monotonic guard so slower prewarm calls cannot publish stale state. */
  #prewarmSequence = 0;
  /** Per-command checkpoints from the most recent `prewarm(script)` walk.
   *  The next walk replays the byte-identical command prefix from here
   *  instead of re-resolving it. */
  #prewarmSnapshot?: PrewarmSnapshot;

  constructor(registry: ModuleRegistry, config: EvmlConfig = {}) {
    this.registry = registry;
    this.#chainId = config.chainId ?? mainnet.id;
    const initialTransport =
      config.transports?.[this.#chainId] ?? defaultTransport(this.#chainId);
    this.#chain = resolveChain(this.#chainId, initialTransport);
    this.#client = this.#chain
      ? (createPublicClient({
          chain: this.#chain,
          transport: initialTransport ?? http(),
        }) as PublicClient)
      : undefined;
    this.#transports = config.transports;
    this.#ipfsResolver = new IPFSResolver();

    this.#std = new Std(this.#createModuleContext());
    this.#moduleCache = new BindingsManager([this.#buildStdBinding()]);
  }

  #buildStdBinding(): Binding {
    return {
      type: BindingsSpace.MODULE,
      identifier: "std",
      value: this.#std.toModuleData(),
    };
  }

  /** Lightweight module context: enough for instantiating modules to read
   *  their command/helper metadata, never used to execute a script. */
  #createModuleContext(): ModuleContext {
    return {
      preview: true,
      bindingsManager: new BindingsManager(),
      nonces: {},
      offchain: createOffchainOverlay(),
      ipfsResolver: this.#ipfsResolver,
      modules: [],
      getClient: async () => {
        if (!this.#client) throw Error("No client available");
        return this.#client;
      },
      getChainId: async () => this.#chainId,
      getChain: async () => this.#chain,
      switchChainId: () => {
        throw new ErrorException("switchChainId not available in workspace");
      },
      getConnectedAccount: () => {
        throw new ErrorException(
          "getConnectedAccount not available in workspace",
        );
      },
      getTransport: (chainId) =>
        this.#transports?.[chainId] ?? defaultTransport(chainId) ?? http(),
      setClient: () => {},
      setConnectedAccount: () => {},
      getSender: () => {
        throw new ErrorException("getSender not available in workspace");
      },
      setSender: () => {},
      output: () => {},
      loadModule: async (name) => {
        if (this.registry.isExperimental(name) && !isExperimentalEnabled()) {
          throw new ExperimentalDisabledError(
            experimentalDisabledMessage("module", name),
          );
        }
        const loader = this.registry.get(name);
        if (!loader) throw new ErrorException(`Module ${name} not found`);
        return loader();
      },
      getAvailableModuleNames: () => this.registry.names(),
      parseEvml: (script) => parseScript(script),
      readDefinition: (module, source) =>
        readDefinition(module, source, () => {}),
      getSource: () => undefined,
    };
  }

  /**
   * Extract module names referenced by `load` commands in the given script.
   */
  #extractLoadModuleNames(script: string): string[] {
    try {
      const { ast } = parseScript(script);
      const lines = script.split("\n");
      const loadCommands = ast.getCommandsUntilLine(lines.length, ["load"]);
      return loadCommands
        .filter(
          (c: CommandExpressionNode) =>
            isLoadCommand(c) &&
            isLoadLiteral(c.args[0]) &&
            // `--from` loads bind script-derived modules — the registry
            // must not seed (and thereby shadow) those names.
            !c.opts?.some((o) => o.name === "from"),
        )
        .map((c: CommandExpressionNode) => c.args[0].value as string);
    } catch {
      return [];
    }
  }

  /**
   * Whether analysing a script may fetch the external modules it names
   * (`load <alias> --from ipfs://<cid>`), which is a request to an address
   * the script's text chose. On by default. Give a function to decide per
   * script: it is asked at each analysis (diagnostics, keywords,
   * completions, hover, signature help, prewarm) with the exact text
   * being analysed, so the answer cannot belong to another text; if it
   * throws, nothing is fetched. Where the answer is no, a module that was
   * not fetched before is bound as opaque (its commands and helpers are
   * not checked) and listed in `unfetchedModules`; one this workspace
   * already fetched is still used.
   */
  setRemoteModules(fetch: boolean | ((script: string) => boolean)): void {
    this.#fetchRemoteModules = fetch;
  }

  #mayFetchRemoteModules(script: string): boolean {
    const allowed = this.#fetchRemoteModules;
    if (typeof allowed !== "function") return allowed === true;
    try {
      return allowed(script) === true;
    } catch {
      return false;
    }
  }

  /** The external modules the latest analysis did not fetch because
   *  fetching is off: nothing of them was checked. */
  get unfetchedModules(): string[] {
    return [...this.#unfetchedModules];
  }

  /** Give every request its own module bindings. An older asynchronous
   * lookup can then finish without changing what a newer script sees. */
  async #modulesForScript(
    script: string,
    diagnostics?: ParseDiagnostic[],
  ): Promise<BindingsManager> {
    const names = new Set(this.#extractLoadModuleNames(script));
    await this.#ensureModulesInCache([...names]);
    names.add("std");
    const cache = new BindingsManager(
      this.#moduleCache
        .getAllBindings({
          spaceFilters: [BindingsSpace.MODULE],
        })
        .filter((b) => names.has(b.identifier)),
    );
    const unfetched: string[] = [];
    try {
      await this.#bindScriptDerivedModules(
        script,
        unfetched,
        cache,
        diagnostics,
      );
      return cache;
    } finally {
      this.#unfetchedModules = unfetched;
    }
  }

  async #bindScriptDerivedModules(
    script: string,
    unfetched: string[],
    cache: BindingsManager,
    diagnostics?: ParseDiagnostic[],
  ): Promise<void> {
    // Asked once, of this very text, before anything is awaited.
    const mayFetch = this.#mayFetchRemoteModules(script);
    let ast: EvmlAST;
    try {
      ({ ast } = parseScript(script));
    } catch {
      return;
    }
    const lines = script.split("\n");
    const nodes = ast.getCommandsUntilLine(lines.length, ["load", "def"]);

    // Names the script binds via plain `load` — those keep the registry
    // schema; every other script-derived name shadows the registry (local
    // definitions win, so future built-ins never break existing scripts).
    const plainLoaded = new Set<string>(
      nodes
        .filter(
          (c) =>
            isLoadCommand(c) &&
            isLoadLiteral(c.args[0]) &&
            !c.opts?.some((o) => o.name === "from"),
        )
        .map((c) => String(c.args[0].value)),
    );

    for (const c of nodes) {
      if (isModuleDefNode(c)) {
        const nameArg = c.args[1];
        const block = c.args.find((a) => a.type === NodeType.BlockExpression) as
          | BlockExpressionNode
          | undefined;
        if (nameArg?.type !== NodeType.Bareword || !block) continue;
        const name = nameArg.value as string;
        if (name === "std" || !validModuleName(name) || plainLoaded.has(name))
          continue;
        cache.setBinding(
          name,
          synthesizeModuleData(block.body, lines),
          BindingsSpace.MODULE,
          false,
          undefined,
          true,
        );
      } else if (isLoadCommand(c)) {
        const fromVal = c.opts?.find((o) => o.name === "from")?.value;
        const aliasArg = c.args[0];
        if (!fromVal || !isLoadLiteral(aliasArg)) continue;
        const target = splitLoadTarget(aliasArg.value);
        if (!target) continue;
        const alias = target.alias ?? target.canonical;
        if (
          alias === "std" ||
          !validModuleName(alias) ||
          plainLoaded.has(alias)
        )
          continue;
        const from = isLoadLiteral(fromVal) ? String(fromVal.value) : "";
        const match = from.match(IPFS_FROM_RE);
        let data: ModuleData | undefined;
        if (match) {
          const [, cid, key] = match;
          try {
            let remote = this.#remoteModuleData.get(from);
            if (!remote && mayFetch) {
              remote = await this.#fetchRemoteModule(cid, key);
              if (remote) this.#remoteModuleData.set(from, remote);
            } else if (!remote) unfetched.push(alias);
            if (remote) {
              checkModuleDeclaration(
                remote.declaredName,
                target.canonical,
                `ipfs://${cid}`,
              );
              data = remote.data;
            }
          } catch (error) {
            diagnostics?.push({
              line: fromVal.loc?.start.line ?? 1,
              col: fromVal.loc?.start.col ?? 0,
              endLine: fromVal.loc?.end.line,
              endCol: fromVal.loc?.end.col,
              message:
                error instanceof ErrorException
                  ? error.message
                  : "Could not read the external module.",
              code: "invalid-module-source",
              severity: "error",
              source: "semantic",
            });
          }
        }
        cache.setBinding(
          alias,
          data ?? { commands: {}, helpers: {}, opaque: true, synthetic: true },
          BindingsSpace.MODULE,
          false,
          undefined,
          true,
        );
      }
    }
  }

  /** Network failures leave the schema unknown. A file we did fetch
   * but execution cannot load is a validation error. */
  async #fetchRemoteModule(cid: string, decryptionKey?: string) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let raw: string;
    try {
      raw = await Promise.race([
        this.#ipfsResolver.evml(cid),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("timeout")), 5_000);
        }),
      ]);
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
    const source = await resolveModuleSource(raw, { decryptionKey });
    const { ast, errors } = parseScript(source);
    if (errors.length)
      throw new ErrorException(`Module file ipfs://${cid} has parse errors.`);
    const { declaredName, blockNode } = moduleDeclaration(ast, `ipfs://${cid}`);
    return {
      declaredName,
      data: synthesizeModuleData(blockNode.body, source.split("\n")),
    };
  }

  async #ensureModulesInCache(names: string[]): Promise<void> {
    const missing = [...new Set(names)].filter(
      (name) => !this.#moduleCache.hasBinding(name, BindingsSpace.MODULE),
    );
    if (!missing.length) return;
    const ctx = this.#createModuleContext();
    // Every module's code is fetched at once; the cache is still filled in
    // order below. One after another, each fetch waited for the last.
    const fetched = new Map(
      missing.map((name) => {
        const loader = this.registry.get(name);
        const loading = loader?.();
        loading?.catch(() => undefined);
        return [name, loading] as const;
      }),
    );
    for (const [name, loading] of fetched) {
      if (!loading) continue;
      try {
        const { default: Ctor } = await loading;
        const instance = new Ctor(ctx);
        this.#moduleCache.setBinding(
          name,
          instance.toModuleData(),
          BindingsSpace.MODULE,
          false,
          undefined,
          true,
        );
      } catch {
        // Module failed to load — skip it
      }
    }
  }

  /**
   * Create a HelperResolver callback that can execute helpers with
   * pre-resolved arguments.  Used by the completions engine to evaluate
   * expressions like `@token(USDC)` during the walk phase.
   */
  #createHelperResolver(): HelperResolver {
    return async (
      helper: Parameters<HelperResolver>[0],
      resolvedArgs: Value[],
      chainId: number,
      client: PublicClient,
      bindings: BindingsManager,
    ): Promise<Value> => {
      // Same resolution order as execution: qualified module → import
      // bindings (recorded by the walk) → std prelude.
      let ownerModuleName: string;
      let localName = helper.name;

      if (helper.module) {
        ownerModuleName = helper.module;
      } else {
        const imported = bindings.getBindingValue(
          `@${helper.name}`,
          BindingsSpace.IMPORT,
        ) as ImportValue | undefined;
        if (imported && imported.kind !== "command") {
          ownerModuleName = imported.module;
          localName = imported.name;
        } else {
          ownerModuleName = "std";
        }
      }

      const data = bindings.getBindingValue(
        ownerModuleName,
        BindingsSpace.MODULE,
      ) as ModuleData | undefined;

      if (!data?.helpers[localName]) {
        if (
          resolvedArgs.length === 0 &&
          data?.constants?.[localName] !== undefined
        ) {
          return dataOf(data.constants[localName]);
        }
        throw new ErrorException(
          `helper @${helper.module ? `${helper.module}:` : ""}${helper.name} not found`,
        );
      }

      // Load the module constructor and create a lightweight instance
      const loader = this.registry.get(ownerModuleName);
      let Ctor: IModuleConstructor;

      if (ownerModuleName === "std") {
        Ctor = Std as unknown as IModuleConstructor;
      } else if (loader) {
        const mod = await loader();
        Ctor = mod.default;
      } else {
        throw new ErrorException(
          `module ${ownerModuleName} not found in registry`,
        );
      }

      const ctx: ModuleContext = {
        preview: true,
        bindingsManager: bindings,
        nonces: {},
        offchain: createOffchainOverlay(),
        ipfsResolver: this.#ipfsResolver,
        modules: [],
        getClient: () => Promise.resolve(client),
        getChainId: () => Promise.resolve(chainId),
        getChain: () =>
          Promise.resolve(
            client?.chain ??
              (chainId === this.#chainId
                ? this.#chain
                : resolveChain(chainId, this.#transports?.[chainId])),
          ),
        switchChainId: () => {
          throw new ErrorException(
            "switchChainId not available during completions",
          );
        },
        getConnectedAccount: () => {
          throw new ErrorException(
            "getConnectedAccount not available during completions",
          );
        },
        getTransport: (cId) => this.#transports?.[cId] ?? http(),
        setClient: () => {},
        setConnectedAccount: () => {},
        getSender: () => {
          throw new ErrorException(
            "getSender not available during completions",
          );
        },
        setSender: () => {},
        output: () => {},
        loadModule: async (name) => {
          const l = this.registry.get(name);
          if (!l) throw new ErrorException(`Module ${name} not found`);
          return l();
        },
        getAvailableModuleNames: () => this.registry.names(),
        parseEvml: (script) => parseScript(script),
        readDefinition: (module, source) =>
          readDefinition(module, source, () => {}),
        getSource: () => undefined,
      };

      const instance = new Ctor(ctx);

      const syntheticNode = syntheticHelperNode(
        localName,
        resolvedArgs,
        undefined,
        helper.argNames,
        helper.words,
        helper.byteLiterals,
      );
      const helperFn = await resolveHelperFn(instance.helpers[localName]);
      const result = await helperFn(
        instance,
        syntheticNode,
        passthroughInterpreters,
      );
      if (result === undefined)
        throw new ErrorException("Helper returned no value");
      return result;
    };
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  async getCompletions(
    script: string,
    position: Position,
  ): Promise<CompletionItem[]> {
    const moduleCache = await this.#modulesForScript(script);

    // Store the current list of available module names in the cache so
    // the `load` command can suggest them during autocompletion.
    moduleCache.setMetadata(
      "__available_modules__",
      JSON.stringify(
        this.registry.names().map((name) => ({
          name,
          description: this.registry.description(name),
        })),
      ),
    );

    return getCompletionsImpl(
      script,
      position,
      moduleCache,
      this.#createHelperResolver(),
      this.#transports,
      this.#chainId,
      // A text the host does not let fetch gets what is known offline
      // (see `prewarm`): helpers, a module's own suggestions and the
      // chain may all ask the network for what the text names.
      !this.#mayFetchRemoteModules(script),
      this.#results,
    );
  }

  async getKeywords(
    script: string,
  ): Promise<{ commands: string[]; helpers: string[] }> {
    const moduleCache = await this.#modulesForScript(script);
    return getKeywordsImpl(script, moduleCache);
  }

  async getHoverInfo(
    script: string,
    position: Position,
  ): Promise<HoverInfo | null> {
    const moduleCache = await this.#modulesForScript(script);
    // Each command records its active chain, including nested switches.
    // A pending edit has no values until its own walk completes.
    const current = script === this.#prewarmedScript;
    const checkpoint = current
      ? this.#prewarmSnapshot?.checkpoints.findLast(
          (cp) => cp.startLine <= position.line,
        )
      : undefined;
    const chainId = checkpoint?.chainIdAfter ?? this.#chainId;
    const client =
      chainId === this.#chainId
        ? this.#client
        : clientForChain(chainId, this.#transports);
    // A text the host does not let fetch is described from the schemas
    // alone: no chain or explorer is read, and no value another text
    // resolved is shown as its own.
    if (!this.#mayFetchRemoteModules(script))
      return getHoverInfoImpl(script, position, {
        moduleCache,
        chainId: this.#chainId,
        offline: true,
      });
    return getHoverInfoImpl(script, position, {
      moduleCache,
      helperCache: this.#results,
      scriptBindings: current ? this.#scriptBindings : undefined,
      variableHistory: current ? this.#variableHistory : undefined,
      client,
      chainId,
    });
  }

  /**
   * Pre-resolve every helper call and `set` in `script`, populating the
   * module cache (helper CACHE entries) and `#scriptBindings` (USER values).
   *
   * Call this on every debounced script change so subsequent hover requests
   * can render rich values (e.g. the address card under `@ens(vitalik.eth)`
   * or under a `$dao` variable) without making any new RPC calls.
   *
   * A text the host does not let fetch its external modules (see
   * `setRemoteModules`) has none of its helpers resolved either, since a
   * helper may ask the network for whatever the text names: what an
   * earlier text resolved is dropped, and hovers show no values.
   *
   * Always resolves; failures during parsing or lookup are swallowed.
   */
  async prewarm(script: string): Promise<void> {
    const sequence = ++this.#prewarmSequence;
    if (!this.#mayFetchRemoteModules(script)) {
      this.#scriptBindings = undefined;
      this.#variableHistory = undefined;
      this.#prewarmSnapshot = undefined;
      this.#prewarmedScript = undefined;
      return;
    }
    try {
      const moduleCache = await this.#modulesForScript(script);
      if (sequence !== this.#prewarmSequence) return;

      const { bindings, variableHistory, snapshot } = await walkScript(
        script,
        Number.POSITIVE_INFINITY,
        moduleCache,
        this.#createHelperResolver(),
        this.#transports,
        this.#chainId,
        this.#prewarmSnapshot,
        this.#results,
      );

      if (sequence !== this.#prewarmSequence) return;

      this.#scriptBindings = bindings;
      this.#variableHistory = variableHistory;
      // Keep the previous checkpoints when the walk produced none (e.g.
      // an unparsable intermediate keystroke) — a later valid script may
      // still share its prefix with the last good walk.
      if (snapshot.checkpoints.length > 0) {
        this.#prewarmSnapshot = snapshot;
      }
      this.#prewarmedScript = snapshot.checkpoints.length ? script : undefined;
    } catch {
      // best-effort — never throw from prewarm
    }
  }

  async getSignatureHelp(
    script: string,
    position: Position,
  ): Promise<SignatureHelp | null> {
    const moduleCache = await this.#modulesForScript(script);
    return getSignatureHelpImpl(script, position, moduleCache);
  }

  /** Return document symbols for the outline view.
   *  This is synchronous and does not require module data. */
  getDocumentSymbols(script: string): DocumentSymbol[] {
    return getDocumentSymbolsImpl(script);
  }

  /** Edits that normalize qualified names written inside `regions` (whole
   *  script when omitted) to unqualified spellings backed by load
   *  import-list entries — auto-import for `ens:renew` → `renew` +
   *  `load ens [renew]`. Only rewrites names that resolve and whose
   *  unqualified spelling is free; returns [] otherwise. */
  async getAutoImportEdits(
    script: string,
    regions?: NormalizationRegion[],
  ): Promise<RenameEdit[]> {
    await this.#ensureModulesInCache([
      ...this.#extractLoadModuleNames(script),
      ...collectQualifiedModules(script).filter(
        (m) => this.registry.get(m) !== undefined,
      ),
    ]);
    return getAutoImportEditsImpl(
      script,
      (name) =>
        this.#moduleCache.getBindingValue(name, BindingsSpace.MODULE) as
          | ModuleData
          | undefined,
      regions,
    );
  }

  /** Range/text of the renameable imported name at `position`, or null.
   *  Purely syntactic — no module data required. */
  prepareRename(script: string, position: Position): RenameRange | null {
    return prepareRenameImpl(script, position);
  }

  /** Workspace edits renaming the imported name at `position` to `newName`:
   *  updates the load import-list entry (adding/updating its `>` rename)
   *  plus every unqualified usage. */
  getRenameEdits(
    script: string,
    position: Position,
    newName: string,
  ): RenameResult {
    return getRenameEditsImpl(script, position, newName);
  }

  /** Return parse diagnostics (errors) for the given script.
   *  This is synchronous and does not require module data. */
  getDiagnostics(script: string): ParseDiagnostic[] {
    return getDiagnosticsImpl(script);
  }

  /** Return the full diagnostic set (syntactic parse errors + static
   *  semantic diagnostics: unknown commands/helpers/modules, wrong argument
   *  counts, unknown options, undefined variables, type mismatches, …).
   *  Loads the modules referenced by `load` into the cache first; fully
   *  offline (no RPC). Never throws. */
  async getFullDiagnostics(script: string): Promise<ParseDiagnostic[]> {
    const parse = getDiagnosticsImpl(script);
    let semantic: ParseDiagnostic[] = [];
    try {
      const cache = await this.#modulesForScript(script, semantic);
      semantic.push(
        ...(await getSemanticDiagnosticsImpl(
          script,
          cache,
          this.registry.names(),
          this.registry.experimentalNames(),
        )),
      );
    } catch {
      semantic = [];
    }
    return [...parse, ...semantic].sort(
      (a, b) => a.line - b.line || a.col - b.col,
    );
  }

  /** Flush the helper result cache.  Call after a transaction is executed. */
  flushCache(): void {
    this.#results = new BindingsManager();
    // Discard pending reads too, so they cannot republish old values.
    this.#prewarmSequence++;
    this.#prewarmedScript = undefined;
    this.#prewarmSnapshot = undefined;
    this.#scriptBindings = undefined;
    this.#variableHistory = undefined;
  }

  setClient(client: PublicClient): void {
    this.#client = client;
    const chain = (client as any)?.chain as Chain | undefined;
    if (chain) {
      this.#chain = chain;
      this.#chainId = chain.id;
    }
    this.flushCache();
  }

  switchChainId(chainId: number): void {
    this.#chainId = chainId;
    const transport = this.#transports?.[chainId] ?? defaultTransport(chainId);
    this.#chain = resolveChain(chainId, transport);
    this.#client = this.#chain
      ? (createPublicClient({
          chain: this.#chain,
          transport: transport ?? http(),
        }) as PublicClient)
      : undefined;
    this.flushCache();
  }
}
