import {
  IPFS_FROM_RE,
  isModuleDefNode as isModuleDef,
  validModuleName,
} from "@evmcrispr/module-std";
import type {
  ArgDef,
  ArrayExpressionNode,
  BatchableSpec,
  BindingsManager,
  BlockExpressionNode,
  CallExpressionNode,
  CommandExpressionNode,
  DestructurePatternNode,
  DestructureSlot,
  HelperFunctionNode,
  ICommand,
  Node,
} from "@evmcrispr/sdk";
import {
  assertionBrackets,
  assertionForm,
  checkOutputs,
  isComparison,
  NodeType,
  Num,
  parseConfigVarName,
  parseImportList,
  partitionHelperArgs,
  signatureNodes,
  signatureOf,
  validateArgType,
  wordOf,
} from "@evmcrispr/sdk";
import type { ArgType, NamedArgNode } from "@evmcrispr/sdk/host";
import {
  buildArgsLengthErrorMsg,
  commandBlockArguments,
  computeCommandArity,
  errorSignature,
  experimentalDisabledMessage,
  facesDifferMessage,
  findAbiArgForRest,
  givesNothing,
  isExperimentalEnabled,
  isSpecialArgType,
  nodeMatchesSpecialType,
  noPlainFormMessage,
  outputAtEnd,
  resolveArgDefIndex,
  selectCaptureErrorAbis,
  unsupportedSmartBlockMessage,
  wrongKeyword,
} from "@evmcrispr/sdk/host";
import { mapNodes } from "@evmcrispr/sdk/onchain/compiler";
import type { AbiParameter } from "viem";
import {
  collectHelpers,
  isLoadCommand,
  isLoadLiteral,
  lineHelpers,
  loadedAs,
  splitLoadTarget,
} from "../astWalk";
import {
  commentAbove,
  helpersIn,
  plainName,
  strangersIn,
  type TitleHelper,
} from "../comments";
import { synthesizeModuleData } from "../definitions";
import type { ParseDiagnostic } from "../diagnostics";
import {
  captureStructureIssues,
  runsBlockInline,
} from "../errors/captureStructure";
import type { DeclarationLookup } from "../errors/declarations";
import { collectLineDeclaredErrors } from "../errors/declarations";
import { unmarkedLiveMessage } from "../parsers/outputs";
import { parseScript } from "../parsers/script";
import { titleHelper } from "../parsers/title";
import { slotNames } from "../slots";
import { closeAtCursor } from "./cursor";
import type { StaticImportRef } from "./declarations";
import { staticDeclarationLookup } from "./declarations";
import type { Kinds, TypeIssue } from "./expressionTypes";
import {
  booleanIssues,
  conditionIssue,
  isOperatorToken,
  kindsOfCall,
  kindsOfLiteral,
  kindsOfReturn,
  numberIssue,
} from "./expressionTypes";
import { markFix } from "./fixes";
import { ModuleSchemaProvider } from "./moduleSchemas";
import { type LivePlace, NameChecker, parts, type Site } from "./names";
import type { Written } from "./writtenDecimals";
import {
  abiInputs,
  decimalsMessage,
  misplacedDecimals,
  WrittenScope,
  writtenFraction,
} from "./writtenDecimals";

/** One enclosing batch context (batch / connect / forward) on the walk
 *  stack. `smart` marks a smart batch: its compile-faced reads evaluate
 *  on-chain, so the non-batchable-helper gate is lifted for helpers with
 *  a `name!` sibling. */
/** What a command that looks at its options says of a batch, when those it
 *  looks at are written in the line. */
function batchableAsWritten(
  c: CommandExpressionNode,
  batchable: Extract<BatchableSpec, (...given: any[]) => unknown>,
): boolean | string | undefined {
  let unknown = false;
  const opts = new Proxy(Object.create(null), {
    get(_, name) {
      const value = c.opts.find((opt) => opt.name === name)?.value;
      if (!value) return undefined;
      if (value.type === NodeType.BoolLiteral) return value.value;
      if (
        value.type === NodeType.Bareword ||
        value.type === NodeType.StringLiteral
      )
        return value.value;
      unknown = true;
      return undefined;
    },
  });
  const args = new Proxy(Object.create(null), {
    get() {
      unknown = true;
      return undefined;
    },
  });
  try {
    const verdict = batchable(args, opts);
    return unknown ? undefined : verdict;
  } catch {
    return undefined;
  }
}

interface BatchFrame {
  name: string;
  smart?: boolean;
  conditional?: boolean;
  /** A command other than `set` was seen: no plain read of the chain is
   *  taken any more, as `BatchContext.openingOver` says when it runs. */
  openingOver?: boolean;
}

/** Literal builtin scalar types we can validate statically against a literal
 *  argument node with high confidence (value == runtime value). */
const CHECKABLE_LITERAL_TYPES = new Set(["address", "number", "bool"]);

/** The numbers of the next version that are not numbers yet: with a `_`
 *  between digits, or a negative scale. */
/** Arrows that never were in a release, and what they are now. */
const FORMER_ARROWS: Record<string, string | undefined> = {
  "=>": "`> $name`, without brackets",
  "=!>": "`!>`",
  "=?!>": "`?!>`",
};
const ERROR_ARROW_RE = /^-?\??[/!]>$/;
/** The arrows that names follow. */
const NAME_ARROW_RE = /^(?:>|->|-\*>)$/;
const NEW_NUMBER_RE =
  /^(?=.*(?:_|e-))-?\d+(?:_\d+)*(?:\.\d+(?:_\d+)*)?(?:e-?\d+|eth|gwei|wei)?(?:\/?(?:mo|[smhdwy]))?$/;

const LITERAL_NODE_TYPES = new Set<NodeType>([
  NodeType.AddressLiteral,
  NodeType.NumberLiteral,
  NodeType.BoolLiteral,
  NodeType.StringLiteral,
  NodeType.BytesLiteral,
  NodeType.Bareword,
]);

/** Turns the message of an older `assert` into its reason. */
const becauseEdit = ({ line, col }: { line: number; col: number }) => ({
  line,
  col,
  endCol: col,
  text: "--because ",
});

function diag(
  node: Node,
  message: string,
  code: string,
  severity: "error" | "warning" = "error",
): ParseDiagnostic {
  const loc = node.loc;
  return {
    line: loc?.start.line ?? 1,
    col: loc?.start.col ?? 0,
    endLine: loc?.end.line,
    endCol: loc?.end.col,
    message,
    severity,
    code,
    source: "semantic",
  };
}

/** Levenshtein distance, capped for short identifiers. */
function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j];
      dp[j] =
        a[i - 1] === b[j - 1] ? prev : Math.min(prev, dp[j], dp[j - 1]) + 1;
      prev = tmp;
    }
  }
  return dp[n];
}

/** Closest candidate to `word` within a small edit distance, or undefined. */
function suggest(
  word: string,
  candidates: Iterable<string>,
): string | undefined {
  let best: string | undefined;
  let bestDist = Infinity;
  const max = Math.max(2, Math.floor(word.length / 3));
  for (const c of candidates) {
    const d = levenshtein(word, c);
    if (d < bestDist && d <= max) {
      bestDist = d;
      best = c;
    }
  }
  return best;
}

/** Diagnostic for a registered-but-hidden experimental module. Used instead
 *  of "unknown-module" so no `didYouMean` suggests the hidden name. */
function experimentalModuleDiag(name: string, node: Node): ParseDiagnostic {
  return diag(
    node,
    experimentalDisabledMessage("module", name),
    "experimental-disabled",
  );
}

/** One ABI error item, as the capture resolver hands them out. */
type CaptureAbi = ReturnType<typeof selectCaptureErrorAbis>[number];

/** The SDK's own messages start lowercase; analyzer messages don't. */
function capitalize(message: string): string {
  return message.charAt(0).toUpperCase() + message.slice(1);
}

function didYouMean(word: string, candidates: Iterable<string>): string {
  const s = suggest(word, candidates);
  return s ? ` Did you mean "${s}"?` : "";
}

/** All variable names used inside an argument expression (descends into
 *  arrays, helpers and calls). Definition-position nodes are handled by the
 *  caller, not here. */
function collectVariableUses(node: Node, out: string[]): void {
  switch (node.type) {
    case NodeType.VariableIdentifier:
      out.push(node.value as string);
      break;
    case NodeType.ArrayExpression:
      for (const el of (node as any).elements as Node[]) {
        collectVariableUses(el, out);
      }
      break;
    case NodeType.HelperFunctionExpression:
      for (const a of (node as HelperFunctionNode).args) {
        collectVariableUses(a, out);
      }
      break;
    case NodeType.CallExpression: {
      const call = node as CallExpressionNode;
      collectVariableUses(call.target, out);
      for (const a of call.args) collectVariableUses(a, out);
      break;
    }
    case NodeType.Signature:
      for (const value of signatureNodes(node)) collectVariableUses(value, out);
      break;
    case NodeType.NamedArg:
      collectVariableUses((node as any).value as Node, out);
      break;
    default:
      break;
  }
}

/** Every call node reachable inside an argument expression. */
function collectCalls(node: Node, out: CallExpressionNode[]): void {
  switch (node.type) {
    case NodeType.CallExpression: {
      const call = node as CallExpressionNode;
      out.push(call);
      collectCalls(call.target, out);
      for (const a of call.args) collectCalls(a, out);
      break;
    }
    case NodeType.HelperFunctionExpression:
      for (const a of (node as HelperFunctionNode).args) collectCalls(a, out);
      break;
    case NodeType.ArrayExpression:
      for (const el of (node as any).elements as Node[]) collectCalls(el, out);
      break;
    case NodeType.Signature:
      for (const value of signatureNodes(node)) collectCalls(value, out);
      break;
    case NodeType.NamedArg:
      collectCalls((node as any).value as Node, out);
      break;
    default:
      break;
  }
}

/** Every bareword node reachable inside an argument expression. */
function collectBarewords(node: Node, out: Node[]): void {
  switch (node.type) {
    case NodeType.Bareword:
      out.push(node);
      break;
    case NodeType.ArrayExpression:
      for (const el of (node as any).elements as Node[])
        collectBarewords(el, out);
      break;
    case NodeType.HelperFunctionExpression:
      for (const a of (node as HelperFunctionNode).args)
        collectBarewords(a, out);
      break;
    case NodeType.CallExpression: {
      const call = node as CallExpressionNode;
      collectBarewords(call.target, out);
      for (const a of call.args) collectBarewords(a, out);
      break;
    }
    case NodeType.Signature:
      for (const value of signatureNodes(node)) collectBarewords(value, out);
      break;
    case NodeType.NamedArg:
      collectBarewords((node as any).value as Node, out);
      break;
    default:
      break;
  }
}

/** The `$` markers of a return destructure, its inner lists included. */
function captureMarkers(slots: DestructureSlot[]): number {
  return slots.reduce(
    (n: number, s) =>
      n + (Array.isArray(s) ? captureMarkers(s) : s === "$" ? 1 : 0),
    0,
  );
}

/** Whether a list, or one inside it, has two gaps of any size. */
function hasTwoRests(slots: DestructureSlot[]): boolean {
  return (
    slots.filter((s) => s === "...").length > 1 ||
    slots.some((s) => Array.isArray(s) && hasTwoRests(s))
  );
}

function isDefCommand(c: CommandExpressionNode): boolean {
  return (c.module ?? "std") === "std" && c.name === "def";
}

/** `def return` — early exit from a def command body. */
function isReturnDef(c: CommandExpressionNode): boolean {
  return (
    isDefCommand(c) &&
    c.args[0]?.type === NodeType.Bareword &&
    c.args[0].value === "return"
  );
}

function isLoopCommand(c: CommandExpressionNode): boolean {
  return (c.module ?? "std") === "std" && c.name === "loop";
}

/** The loop connector keyword (`of` / `until` / `break` / `continue`),
 *  read from the first bareword among the leading args. */
function loopConnector(c: CommandExpressionNode): string | undefined {
  for (const a of c.args.slice(0, 2)) {
    if (a.type === NodeType.Bareword) return a.value as string;
  }
  return undefined;
}

function getFromOpt(c: CommandExpressionNode): Node | undefined {
  return c.opts.find((o) => o.name === "from")?.value;
}

function isVariableDef(type: ArgType): boolean {
  return Array.isArray(type) ? type.includes("variable") : type === "variable";
}

/** A `load` import binding — the shape the static declaration lookup
 *  reads (`analysis/declarations.ts`). */
type ImportRef = StaticImportRef;

interface AnalyzerMeta {
  /** bound name -> module command import (from `load m [cmd cmd>bound]`). */
  importedCommands: Map<string, ImportRef>;
  /** bound name (without `@`) -> module helper/constant import. */
  importedHelpers: Map<string, ImportRef>;
  /** user command names defined via `def`. */
  defCommands: Set<string>;
  /** user helper names (without `@`) defined via `def`. */
  defHelpers: Set<string>;
  /** the bodies of those that are on-chain, by name. */
  onchainBodies: Map<string, Node>;
  /** What each `def` has after its name; a helper's is under `@name`. */
  defNodes: Map<string, Node[]>;
  /** every variable name defined anywhere in the script. */
  everDefined: Set<string>;
  /** every value `set` gives a variable, or null when something else also
   *  defines it and its type is unknown. */
  assigned: Map<string, Node[] | null>;
  /** inline `module` names seen (for duplicate detection). */
  inlineModules: Set<string>;
}

export class SemanticAnalyzer {
  #schemas: ModuleSchemaProvider;
  #diagnostics: ParseDiagnostic[] = [];
  /** The blocks around that are no batch and send their calls as one. */
  #together: BatchFrame[] = [];
  /** Variables defined earlier in document order (monotonic — never popped,
   *  so cross-scope references stay lenient). */
  #definedSoFar = new Set<string>();
  #meta: AnalyzerMeta = {
    importedCommands: new Map(),
    importedHelpers: new Map(),
    defCommands: new Set(),
    defHelpers: new Set(),
    onchainBodies: new Map(),
    defNodes: new Map(),
    everDefined: new Set(),
    assigned: new Map(),
    inlineModules: new Set(),
  };

  /** Resolves the definitions a line names, offline (see
   *  `analysis/declarations.ts`). Reads `#meta` as it fills up. */
  #declarations: DeclarationLookup;

  /** What is given to a definition as an EVM type it declares. */
  #takes = new Map<Node, AbiParameter>();

  constructor(schemas: ModuleSchemaProvider) {
    this.#schemas = schemas;
    this.#declarations = staticDeclarationLookup(schemas, this.#meta);
  }

  async analyze(
    body: CommandExpressionNode[],
    script?: string,
  ): Promise<ParseDiagnostic[]> {
    await this.#collectMeta(body);
    await this.#check(body, []);
    await this.#checkControlFlow(body, { loopDepth: 0, inDefBody: false });
    await this.#checkNames(body, script);
    await this.#checkDecimals(body, new WrittenScope());
    this.#diagnostics.sort((a, b) => a.line - b.line || a.col - b.col);
    return this.#diagnostics;
  }

  /** What may be live where a text ends. */
  async placeAtEnd(body: CommandExpressionNode[]): Promise<LivePlace> {
    await this.#collectMeta(body);
    return this.#checkNames(body);
  }

  // --- Pass 1: metadata (imports, def names, all variable definitions) -----

  async #collectMeta(body: CommandExpressionNode[]): Promise<void> {
    for (const written of body) {
      let c = written;
      // Inline `def module` blocks: synthesize a schema under the module
      // name so qualified calls validate; don't descend (their defs are
      // module-scoped, not script-level).
      if (isModuleDef(c)) {
        const nameNode = c.args[1];
        const blockNode = c.args.find(
          (a) => a.type === NodeType.BlockExpression,
        ) as BlockExpressionNode | undefined;
        if (nameNode?.type === NodeType.Bareword && blockNode) {
          const name = nameNode.value as string;
          if (!this.#meta.inlineModules.has(name)) {
            this.#schemas.addSyntheticModule(
              name,
              synthesizeModuleData(blockNode.body),
            );
            this.#meta.inlineModules.add(name);
          }
        }
        continue;
      }

      // Record `load m [imports]` bindings (validated in pass 2).
      if (isLoadCommand(c)) {
        // `load name[>alias] --from ipfs://…`: external module — without a
        // fetched schema, register an opaque placeholder so qualified calls
        // don't produce false diagnostics offline.
        const fromVal = getFromOpt(c);
        const targetNode = c.args[0];
        if (fromVal && isLoadLiteral(targetNode)) {
          const target = splitLoadTarget(targetNode.value as string);
          if (
            target &&
            !this.#schemas.isLoaded(target.alias ?? target.canonical)
          ) {
            this.#schemas.addSyntheticModule(target.alias ?? target.canonical, {
              commands: {},
              helpers: {},
              opaque: true,
              synthetic: true,
            });
          }
        }
        const moduleName = loadedAs(c.args[0]?.value);
        const listNode = c.args[1];
        if (moduleName && listNode?.type === NodeType.ArrayExpression) {
          const { entries } = parseImportList(listNode as any);
          for (const entry of entries) {
            const ref: ImportRef = {
              module: moduleName,
              sourceName: entry.sourceName,
            };
            if (entry.kind === "command") {
              this.#meta.importedCommands.set(entry.boundName, ref);
            } else {
              this.#meta.importedHelpers.set(entry.boundName, ref);
            }
          }
        }
      }

      // Record `def` command / helper names. `def return` is control flow,
      // not a definition — it never binds a name.
      if (isDefCommand(c)) {
        const nameNode = c.args[0];
        if (nameNode?.type === NodeType.Bareword && !isReturnDef(c)) {
          this.#meta.defCommands.add(nameNode.value as string);
          this.#meta.defNodes.set(nameNode.value as string, c.args.slice(1));
        } else if (nameNode?.type === NodeType.HelperFunctionExpression) {
          const { name } = nameNode as HelperFunctionNode;
          this.#meta.defHelpers.add(name);
          this.#meta.defNodes.set(`@${name}`, c.args.slice(1));
          if (name.endsWith("!") && c.args[2])
            this.#meta.onchainBodies.set(name, c.args[2]);
        }
        this.#collectUnknownVariables(c.args);
        continue; // don't descend into def bodies
      }

      const cmd = await this.#resolveCommand(written);
      c = this.#outputAtEnd(written, cmd);
      // Variable definitions from capture clauses.
      this.#collectCaptureDefs(c, this.#meta.everDefined);

      // Variable definitions from variable-typed argDefs.
      if (cmd) this.#collectVariableDefs(c, cmd, this.#meta.everDefined);

      this.#collectAssignments(c, cmd);

      // Recurse into block bodies.
      for (const blk of this.#blocks(c)) {
        await this.#collectMeta(blk.body);
      }
    }
  }

  /** Note what `set` gives a variable, and the names anything else defines. */
  #collectAssignments(
    c: CommandExpressionNode,
    cmd: ICommand | undefined,
  ): void {
    const { assigned } = this.#meta;
    if (!cmd) this.#collectUnknownVariables(c.args);
    const names = new Set<string>();
    if (cmd) this.#collectVariableDefs(c, cmd, names);
    const value = this.#isStd(c, "set") ? c.args[1] : undefined;
    const single = c.args[0]?.type === NodeType.VariableIdentifier;
    for (const name of names) {
      const known = assigned.get(name);
      if (!value || !single) assigned.set(name, null);
      else if (known !== null) assigned.set(name, [...(known ?? []), value]);
    }
    const captured = new Set<string>();
    this.#collectCaptureDefs(c, captured);
    for (const name of captured) assigned.set(name, null);
  }

  /** Every variable named in a part of the script the analysis cannot read:
   *  it may be given any value there. */
  #collectUnknownVariables(node: unknown): void {
    if (!node || typeof node !== "object") return;
    const { type, value } = node as Node;
    if (type === NodeType.VariableIdentifier)
      this.#meta.assigned.set(String(value), null);
    for (const [key, child] of Object.entries(node))
      if (key !== "loc") this.#collectUnknownVariables(child);
  }

  #isStd(c: CommandExpressionNode, name: string): boolean {
    if (c.name !== name || (c.module ?? "std") !== "std") return false;
    const { importedCommands, defCommands } = this.#meta;
    return !!c.module || !(importedCommands.has(name) || defCommands.has(name));
  }

  #runtimeNames = new Set<string>();

  #collectCaptureDefs(c: CommandExpressionNode, into: Set<string>): void {
    for (const cap of [
      ...(c.eventCaptures ?? []),
      ...(c.errorCaptures ?? []),
    ]) {
      const names: string[] = [];
      slotNames(cap.captures, names);
      for (const n of names) into.add(`$${n}`);
      if ("boolVar" in cap && cap.boolVar) into.add(`$${cap.boolVar}`);
    }
    const returned: string[] = [];
    slotNames(c.returnCapture ?? [], returned);
    slotNames(c.outputCapture ?? [], returned);
    for (const name of returned) into.add(`$${name}`);
    for (const cap of c.txCaptures ?? []) {
      into.add(`$${cap.variable}`);
    }
  }

  #collectVariableDefs(
    c: CommandExpressionNode,
    cmd: ICommand,
    into: Set<string>,
  ): void {
    for (const opt of c.opts) {
      if (
        cmd.optDefs.some((d) => d.name === opt.name && isVariableDef(d.type)) &&
        opt.value.type === NodeType.VariableIdentifier
      )
        into.add(opt.value.value as string);
    }
    for (let i = 0; i < cmd.argDefs.length; i++) {
      if (!isVariableDef(cmd.argDefs[i].type)) continue;
      const node = c.args[i];
      if (!node) continue;
      if (node.type === NodeType.VariableIdentifier) {
        into.add(node.value as string);
      } else if (node.type === NodeType.DestructurePattern) {
        const names: string[] = [];
        slotNames((node as DestructurePatternNode).slots, names);
        for (const n of names) into.add(n);
      }
    }
  }

  // --- Pass 2: emit diagnostics -------------------------------------------

  async #check(
    body: CommandExpressionNode[],
    batchStack: BatchFrame[],
  ): Promise<void> {
    const imports = new Set<string>();
    const modules = new Set(["std"]);
    for (const c of body) {
      const binding = isModuleDef(c)
        ? c.args[1]
        : isLoadCommand(c)
          ? c.args[0]
          : undefined;
      // Reserved names on definitions and external aliases have their own
      // diagnostic. Count other bindings in source order, once per block.
      const name = isLoadLiteral(binding) ? loadedAs(binding.value) : undefined;
      if (
        binding &&
        name &&
        (name !== "std" || (isLoadCommand(c) && !getFromOpt(c)))
      ) {
        if (modules.has(name))
          this.#diagnostics.push(
            diag(
              binding,
              `Module "${name}" is already loaded.`,
              "module-name-collision",
            ),
          );
        modules.add(name);
      }

      if (!this.#isStdSet(c))
        for (const frame of batchStack) frame.openingOver = true;

      // `def module` blocks get their own validation (and are NOT recursed
      // into generically — their defs are module-scoped).
      if (isModuleDef(c)) {
        await this.#checkModuleCommand(c);
        continue;
      }

      // def bodies are opaque to the checker (params may be $vars or
      // @helpers we can't see) — validate the def name for import
      // collisions, nothing else. (`def return` placement is validated by
      // the control-flow pass.)
      if (isDefCommand(c)) {
        const cmd = await this.#resolveCommand(c);
        if (cmd) this.#checkSmartBlocks(c, cmd);
        if (!isReturnDef(c)) this.#checkDefImportCollision(c);
        continue;
      }

      if (isLoadCommand(c)) this.#checkLoadImports(c, imports);
      await this.#checkCommand(c, batchStack);
    }
  }

  /** The command is the `set` of std, however it is called. */
  #isStdSet(c: CommandExpressionNode): boolean {
    if (c.module) return c.module === "std" && c.name === "set";
    if (this.#meta.defCommands.has(c.name)) return false;
    const imported = this.#meta.importedCommands.get(c.name);
    return imported
      ? imported.module === "std" && imported.sourceName === "set"
      : c.name === "set";
  }

  /** Validate a `def module <name> ( ... )` definition: name rules,
   *  def-only block body and def signatures. */
  async #checkModuleCommand(c: CommandExpressionNode): Promise<void> {
    const cmd = await this.#resolveCommand(c);
    if (cmd) {
      this.#checkArity(c, cmd);
      this.#checkOutputs(c, cmd);
      this.#checkOptions(c, cmd);
    }

    const nameNode = c.args[1];
    if (nameNode?.type !== NodeType.Bareword) return;
    const name = nameNode.value as string;

    if (!validModuleName(name)) {
      this.#diagnostics.push(
        diag(
          nameNode,
          `Invalid module name "${name}" — use letters and dashes, starting with a letter.`,
          "invalid-module-name",
        ),
      );
    } else if (name === "std") {
      this.#diagnostics.push(
        diag(nameNode, `Module name "std" is reserved.`, "invalid-module-name"),
      );
    } else if (
      this.#schemas.isRegistered(name) &&
      this.#schemas.isSynthetic(name)
    ) {
      // Shadowing a registered-but-unloaded module is allowed (forwards
      // compatibility: future built-ins must not break published scripts).
      this.#diagnostics.push(
        diag(
          nameNode,
          `Module "${name}" shadows the registered module of the same name — consider a different name.`,
          "module-shadows-registered",
          "warning",
        ),
      );
    }

    const blockNode = c.args.find((a) => a.type === NodeType.BlockExpression) as
      | BlockExpressionNode
      | undefined;
    if (!blockNode) return;

    const seenDefs = new Set<string>();
    for (const node of blockNode.body) {
      if (!isDefCommand(node)) {
        this.#diagnostics.push(
          diag(
            node,
            `Module blocks may only contain def commands (found "${node.module ? `${node.module}:` : ""}${node.name}").`,
            "module-def-only",
          ),
        );
        continue;
      }
      if (isModuleDef(node)) {
        this.#diagnostics.push(
          diag(
            node,
            `Nested module definitions are not allowed.`,
            "module-def-only",
          ),
        );
        continue;
      }
      const definitionCommand = await this.#resolveCommand(node);
      if (definitionCommand) this.#checkSmartBlocks(node, definitionCommand);
      const defName = node.args[0];
      const key =
        defName?.type === NodeType.Bareword
          ? (defName.value as string)
          : defName?.type === NodeType.HelperFunctionExpression
            ? `@${(defName as HelperFunctionNode).name}`
            : undefined;
      if (key) {
        if (seenDefs.has(key)) {
          this.#diagnostics.push(
            diag(
              defName as Node,
              `Duplicate def name ${key} in module ${name}.`,
              "duplicate-def",
            ),
          );
        }
        seenDefs.add(key);
      }
      const sigNode = node.args[1];
      if (sigNode?.type === NodeType.StringLiteral) {
        try {
          signatureOf(sigNode);
        } catch (e: any) {
          this.#diagnostics.push(
            diag(sigNode, e.message, "invalid-def-signature"),
          );
        }
      }
    }
  }

  #checkDefImportCollision(c: CommandExpressionNode): void {
    const nameNode = c.args[0];
    if (nameNode?.type === NodeType.Bareword) {
      const name = nameNode.value as string;
      if (this.#meta.importedCommands.has(name)) {
        this.#diagnostics.push(
          diag(
            nameNode,
            `"${name}" is already bound by a load import list.`,
            "import-collision",
          ),
        );
      }
    } else if (nameNode?.type === NodeType.HelperFunctionExpression) {
      const name = (nameNode as HelperFunctionNode).name;
      if (this.#meta.importedHelpers.has(name)) {
        this.#diagnostics.push(
          diag(
            nameNode,
            `"@${name}" is already bound by a load import list.`,
            "import-collision",
          ),
        );
      }
    }
  }

  /** Validate a load command's import list: shape, unknown exports,
   *  duplicates, and collisions with `def` names. */
  #checkLoadImports(c: CommandExpressionNode, imports: Set<string>): void {
    const moduleName = loadedAs(c.args[0]?.value);
    const listNode = c.args[1];
    if (!listNode) return;

    if (listNode.type !== NodeType.ArrayExpression) {
      this.#diagnostics.push(
        diag(
          listNode,
          "Import list must be a literal array (e.g. load ens [renew @addr]).",
          "invalid-import",
        ),
      );
      return;
    }

    const { entries, errors } = parseImportList(listNode as any);
    for (const err of errors) {
      this.#diagnostics.push(diag(err.node, err.message, "invalid-import"));
    }

    const seen = new Set<string>();
    const moduleLoaded =
      !!moduleName &&
      this.#schemas.isLoaded(moduleName) &&
      !this.#schemas.isOpaque(moduleName);

    for (const entry of entries) {
      // Unknown export (only checkable when the module schema is available).
      if (moduleLoaded && moduleName) {
        if (entry.kind === "command") {
          if (!this.#schemas.hasCommand(moduleName, entry.sourceName)) {
            this.#diagnostics.push(
              diag(
                entry.node,
                `Module "${moduleName}" has no command "${entry.sourceName}".${didYouMean(
                  entry.sourceName,
                  this.#schemas.commandNames(moduleName),
                )}`,
                "unknown-import",
              ),
            );
          }
        } else if (
          !this.#schemas.hasHelper(moduleName, entry.sourceName) &&
          !this.#schemas.hasConstant(moduleName, entry.sourceName)
        ) {
          this.#diagnostics.push(
            diag(
              entry.node,
              `Module "${moduleName}" has no helper or constant "@${entry.sourceName}".${didYouMean(
                entry.sourceName,
                this.#schemas.helperNames(moduleName),
              )}`,
              "unknown-import",
            ),
          );
        }
      }

      // Duplicates within this list.
      const key =
        entry.kind === "command" ? entry.boundName : `@${entry.boundName}`;
      if (seen.has(key)) {
        this.#diagnostics.push(
          diag(entry.node, `Duplicate import ${key}.`, "duplicate-import"),
        );
      } else if (imports.has(key)) {
        this.#diagnostics.push(
          diag(
            entry.node,
            `Import ${key} collides with an earlier import in this block.`,
            "import-collision",
          ),
        );
      }
      seen.add(key);
      imports.add(key);

      // Collision with a def-defined name.
      const defSet =
        entry.kind === "command"
          ? this.#meta.defCommands
          : this.#meta.defHelpers;
      if (defSet.has(entry.boundName)) {
        this.#diagnostics.push(
          diag(
            entry.node,
            `Import ${key} collides with a def-defined name.`,
            "import-collision",
          ),
        );
      }
    }
  }

  #patternRuntime(slots: DestructureSlot[]): boolean {
    return slots.some((slot) =>
      typeof slot === "string"
        ? this.#runtimeNames.has(slot.startsWith("$") ? slot : `$${slot}`)
        : Array.isArray(slot) && this.#patternRuntime(slot),
    );
  }

  #containsRuntime(node: any): boolean {
    return (
      !!node &&
      typeof node === "object" &&
      node.type !== NodeType.BlockExpression &&
      (Array.isArray(node)
        ? node.some((child: any) => this.#containsRuntime(child))
        : (node.type === NodeType.HelperFunctionExpression &&
            node.name.endsWith("!")) ||
          (node.type === NodeType.CallExpression && node.bang) ||
          (node.type === NodeType.DestructurePattern &&
            (node.live || this.#patternRuntime(node.slots))) ||
          (node.type === NodeType.VariableIdentifier &&
            (node.live || this.#runtimeNames.has(node.value))) ||
          Object.entries(node).some(
            ([key, value]) =>
              key !== "loc" && key !== "type" && this.#containsRuntime(value),
          ))
    );
  }

  async #checkCommand(
    written: CommandExpressionNode,
    batchStack: BatchFrame[],
  ): Promise<void> {
    let c = written;
    const isDef = !c.module && this.#meta.defCommands.has(c.name);
    const imported = c.module
      ? undefined
      : this.#meta.importedCommands.get(c.name);
    const owningModule = c.module ?? imported?.module ?? "std";

    if (isDef) await this.#checkDefReads(c, c.name, batchStack);
    this.#checkCaptures(c, owningModule, batchStack);
    if (owningModule === "std" && c.name === "switch") this.#checkSwitch(c);

    // 0. `load <module>`: target must be registered; import list must be
    //    well-formed and name real exports. With `--from`, the first arg is
    //    a local alias instead — validate the source URL, not the registry.
    if (isLoadCommand(c)) {
      const target = c.args[0];
      const rawName = target?.value as string | undefined;
      const parsedTarget = rawName ? splitLoadTarget(rawName) : null;
      const fromVal = getFromOpt(c);
      if (
        target &&
        ((rawName && !parsedTarget) ||
          target.type === NodeType.NumberLiteral ||
          target.type === NodeType.BoolLiteral)
      ) {
        this.#diagnostics.push(
          diag(
            target,
            `Invalid module name "${rawName}" — expected name or name>alias.`,
            "invalid-module-name",
          ),
        );
      } else if (fromVal) {
        const from = isLoadLiteral(fromVal) ? String(fromVal.value) : undefined;
        if (from === undefined || !IPFS_FROM_RE.test(from)) {
          this.#diagnostics.push(
            diag(
              fromVal,
              '--from requires a literal ipfs://<cid> or "ipfs://<cid>#<key>" source.',
              "invalid-module-source",
            ),
          );
        }
        const local = parsedTarget?.alias ?? parsedTarget?.canonical;
        if (local && (!validModuleName(local) || local === "std")) {
          this.#diagnostics.push(
            diag(
              target,
              local === "std"
                ? 'Module name "std" is reserved.'
                : `Invalid module name "${local}" — use letters and dashes, starting with a letter.`,
              "invalid-module-name",
            ),
          );
        } else if (local && this.#schemas.isRegistered(local)) {
          this.#diagnostics.push(
            diag(
              target,
              `"${local}" shadows the registered module of the same name — rename it with ${parsedTarget?.canonical}>alias to keep both available.`,
              "module-shadows-registered",
              "warning",
            ),
          );
        }
      } else if (parsedTarget?.alias !== undefined) {
        this.#diagnostics.push(
          diag(
            target,
            `Module renames (name>alias) are only supported with --from.`,
            "invalid-module-name",
          ),
        );
      } else if (
        isLoadLiteral(target) &&
        rawName &&
        !this.#schemas.isRegistered(rawName) &&
        !this.#schemas.isLoaded(rawName)
      ) {
        this.#diagnostics.push(
          this.#schemas.isExperimentalModule(rawName)
            ? experimentalModuleDiag(rawName, target)
            : diag(
                target,
                `Module "${rawName}" is not registered.${didYouMean(
                  rawName,
                  this.#schemas.registeredNames(),
                )}`,
                "unknown-module",
              ),
        );
      }
    }

    // 1. Module resolution diagnostics (qualified commands and commands
    //    resolving through an import).
    if (owningModule !== "std" && !this.#schemas.isLoaded(owningModule)) {
      if (this.#schemas.isRegistered(owningModule)) {
        this.#diagnostics.push(
          diag(
            c,
            `Module "${owningModule}" is registered but not loaded. Add "load ${owningModule}" before this line.`,
            "module-not-loaded",
          ),
        );
      } else {
        this.#diagnostics.push(
          this.#schemas.isExperimentalModule(owningModule)
            ? experimentalModuleDiag(owningModule, c)
            : diag(
                c,
                `Module "${owningModule}" is not registered.${didYouMean(
                  owningModule,
                  this.#schemas.registeredNames(),
                )}`,
                "unknown-module",
              ),
        );
      }
      return;
    }

    const cmd = await this.#resolveCommand(written);
    c = this.#outputAtEnd(written, cmd, true);

    // 2. Unknown command (only when the owning module is loaded and not an
    //    opaque external placeholder).
    if (!cmd && !isDef) {
      if (
        this.#schemas.isLoaded(owningModule) &&
        !this.#schemas.isOpaque(owningModule)
      ) {
        const known = [
          ...this.#schemas.commandNames(c.module ?? "std"),
          ...(c.module ? [] : this.#meta.importedCommands.keys()),
        ];
        this.#diagnostics.push(
          this.#schemas.isExperimentalCommand(c.module ?? "std", c.name)
            ? diag(
                c,
                experimentalDisabledMessage("command", c.name),
                "experimental-disabled",
              )
            : diag(
                c,
                `Command "${this.#displayName(c)}" does not exist${
                  c.module ? ` on module "${c.module}"` : ""
                }.${didYouMean(c.name, known)}${
                  c.module
                    ? ""
                    : " Qualify it as <module>:name or add it to the module's load import list."
                }`,
                "unknown-command",
              ),
        );
      }
      // Still check helpers / variables inside its args below.
    }

    // 3-6. Schema-driven checks for resolved commands.
    if (cmd) {
      this.#checkArity(c, cmd);
      this.#checkOutputs(c, cmd);
      if (batchStack.some(({ smart }) => smart)) this.#checkLiveOutputs(c, cmd);
      this.#checkOptions(c, cmd);
      this.#checkKeywords(c, cmd);
      this.#checkLiteralTypes(c, cmd);
      if (batchStack.length > 0) this.#checkBatchable(c, cmd, batchStack);
      else if (cmd.waits && this.#together.length)
        this.#checkBatchable(c, cmd, this.#together);
      this.#checkVariableUses(c, cmd);
      this.#checkOnchainReadHops(c, cmd);
      this.#checkConfigDefPositions(c, cmd);
      this.#checkRecordShapes(c, cmd);
      if (batchStack.some((frame) => frame.smart)) {
        if (
          batchStack.some((frame) => frame.conditional) &&
          (cmd.smartSupport?.kind !== "runtime" || c.returnCapture)
        )
          this.#diagnostics.push(
            diag(
              c,
              "command cannot perform build-time operations or capture returns inside a runtime conditional",
              "runtime-conditional-command",
            ),
          );
        const ast = computeCommandArity(cmd.argDefs, c.args).astArgs;
        let cursor = 0;
        for (const field of cmd.argDefs) {
          if (field.type === "block") continue;
          if (
            field.optional &&
            isSpecialArgType(field.type) &&
            ast[cursor] &&
            !nodeMatchesSpecialType(field.type, ast[cursor])
          )
            continue;
          const nodes = field.rest
            ? ast.slice(cursor)
            : ast.slice(cursor, cursor + 1);
          cursor += nodes.length;
          if (
            !field.runtime &&
            field.type !== "variable" &&
            field.type !== "block" &&
            nodes.some((node) => this.#containsRuntime(node))
          )
            this.#diagnostics.push(
              diag(
                nodes[0],
                `<${field.name}> requires a build-time value`,
                "runtime-build-time-field",
              ),
            );
        }
        for (const option of c.opts) {
          const field = cmd.optDefs.find((field) => field.name === option.name);
          if (field && !field.runtime && this.#containsRuntime(option.value))
            this.#diagnostics.push(
              diag(
                option.value,
                `--${field.name} requires a build-time value`,
                "runtime-build-time-field",
              ),
            );
        }
        if (cmd.smartSupport?.kind === "incompatible")
          this.#diagnostics.push(
            diag(
              c,
              cmd.smartSupport.reason ??
                "command cannot run inside a smart batch",
              "smart-batch-incompatible",
            ),
          );
      }
    }

    // 7. Helpers anywhere in the args (module-agnostic resolution).
    await this.#checkHelpers(c, cmd, batchStack);

    this.#checkExpressionTypes(c, cmd);

    // 7a. Error captures, each family against its own source: refusals
    // against the union the command and its helpers declare, reverts
    // against what is legible offline. Runs after resolution and for every
    // command — one that takes an abi signature can still refuse through
    // its helpers.
    await this.#checkErrorCaptures(c);

    // 7b. Malformed hex/address literals anywhere in the args.
    this.#checkMalformedHexLiterals(c);

    this.#checkNumberForms(c);
    this.#checkEmptyCaptures(c);

    // 7c. Structural named-arg checks (mixed record arrays, named args in
    // inline calls) anywhere in the args/opt values.
    this.#checkNamedArgStructures(c);

    // 8. Return-capture markers in nested calls.
    this.#checkReturnCaptures(c);
    if (c.returnCapture && !batchStack.some((frame) => frame.smart)) {
      this.#diagnostics.push(
        diag(c, givesNothing(this.#displayName(c)), "return-capture-context"),
      );
    }

    // Record this command's own definitions so later commands (and its own
    // block body) see them.
    const beforeCommandDefined = new Set(this.#definedSoFar);
    const beforeCommandRuntime = new Set(this.#runtimeNames);
    this.#recordDefs(c, cmd);
    if (
      batchStack.some((frame) => frame.smart) &&
      cmd &&
      ((c.name === "set" && this.#containsRuntime(c.args[1])) ||
        (c.name === "loop" && this.#containsRuntime(c.args[2])))
    ) {
      const assigned = new Set<string>();
      this.#collectVariableDefs(c, cmd, assigned);
      for (const name of assigned) this.#runtimeNames.add(name);
    }
    const captured: string[] = [];
    slotNames(c.returnCapture ?? [], captured);
    captured.push(...(c.outputLive ?? []));
    for (const name of captured) this.#runtimeNames.add(`$${name}`);

    // The payload selects smart compilation; plain nested blocks inherit.
    const opensBatch = !!cmd?.createsBatchContext;
    const smartBlocks = new Set(
      commandBlockArguments(cmd?.argDefs ?? [], c.args)
        .filter(
          ({ block, definition }) =>
            block.smart && definition?.supportsSmartBlock,
        )
        .map(({ block }) => block),
    );
    for (const blk of this.#blocks(c)) {
      const conditional = c.name === "if" && this.#containsRuntime(c.args[0]);
      const nextStack = opensBatch
        ? [
            ...batchStack,
            { name: this.#batchName(c), smart: smartBlocks.has(blk) },
          ]
        : conditional
          ? [...batchStack, { name: c.name, smart: true, conditional: true }]
          : batchStack;
      const beforeRuntime = new Set(this.#runtimeNames);
      const beforeDefined = new Set(this.#definedSoFar);
      if (cmd?.sendsTogether) this.#together.push({ name: c.name });
      await this.#check(blk.body, nextStack);
      if (cmd?.sendsTogether) this.#together.pop();
      if (c.name === "if" && this.#containsRuntime(c.args[0])) {
        this.#runtimeNames = beforeRuntime;
        this.#definedSoFar = beforeDefined;
      } else if (smartBlocks.has(blk)) {
        for (const name of this.#runtimeNames)
          if (!beforeRuntime.has(name) && !beforeDefined.has(name))
            this.#definedSoFar.delete(name);
        this.#runtimeNames = beforeRuntime;
      }
    }
    // What a pass assigns is lost only when the pass itself is conditional.
    if (
      c.name === "loop" &&
      loopConnector(c) === "until" &&
      batchStack.some((frame) => frame.smart) &&
      this.#containsRuntime(c.args[1])
    ) {
      for (const name of this.#runtimeNames)
        if (!beforeCommandRuntime.has(name) && !beforeCommandDefined.has(name))
          this.#definedSoFar.delete(name);
      const loopVariable = c.args[0];
      if (
        loopVariable?.type === NodeType.VariableIdentifier &&
        !beforeCommandDefined.has(loopVariable.value)
      )
        this.#definedSoFar.delete(loopVariable.value);
      this.#runtimeNames = beforeCommandRuntime;
    }
  }

  #checkSmartBlocks(c: CommandExpressionNode, cmd: ICommand): void {
    for (const { block, definition } of commandBlockArguments(
      cmd.argDefs,
      c.args,
    )) {
      if (block.smart && !definition?.supportsSmartBlock)
        this.#diagnostics.push(
          diag(
            block,
            unsupportedSmartBlockMessage(
              this.#displayName(c),
              definition?.name,
            ),
            "unsupported-smart-block",
          ),
        );
    }
  }

  /** `switch [<chain>] [--as <address>] [( … )]`: it must name
   *  something. */
  #checkSwitch(c: CommandExpressionNode): void {
    const chain = c.args.some((a) => a.type !== NodeType.BlockExpression);
    const as = c.opts.some((o) => o.name === "as");
    if (!chain && !as) {
      this.#diagnostics.push(
        diag(
          c,
          "switch needs a chain, --as <address>, or both.",
          "switch-needs-target",
        ),
      );
    }
  }

  /** The line as it is written now: see `outputAtEnd` of the SDK. */
  #outputAtEnd(
    c: CommandExpressionNode,
    cmd: ICommand | undefined,
    report = false,
  ): CommandExpressionNode {
    if (!cmd) return c;
    try {
      const { line, former } = outputAtEnd(c, cmd);
      if (report && former)
        this.#diagnostics.push(
          diag(
            c,
            `What ${this.#displayName(c)} gives is named after the line now: write \`> ${former}\` at its end`,
            "deprecated-output",
            "warning",
          ),
        );
      return line;
    } catch (err) {
      if (report)
        this.#diagnostics.push(diag(c, (err as Error).message, "outputs"));
      // Read as it was meant: nothing else of it is wrong.
      return {
        ...c,
        args: c.args.slice(1),
        outputCapture: c.outputCapture ?? [
          String((c.args[0] as { value?: unknown }).value).replace(/^\$/, ""),
        ],
      };
    }
  }

  #checkOutputs(c: CommandExpressionNode, cmd: ICommand): void {
    try {
      checkOutputs(c, c.name, cmd.outputs);
    } catch (err) {
      this.#diagnostics.push(diag(c, (err as Error).message, "outputs"));
    }
  }

  /** One that an argument makes live is named with a `!`. */
  #checkLiveOutputs(c: CommandExpressionNode, cmd: ICommand): void {
    cmd.outputs?.forEach(({ live }, i) => {
      const name = c.outputCapture?.[i];
      if (!live || typeof name !== "string" || c.outputLive?.includes(name))
        return;
      const given = c.args[cmd.argDefs.findIndex((d) => d.name === live.arg)];
      if (given?.value === live.is)
        this.#diagnostics.push(
          diag(c, unmarkedLiveMessage(`$${name}`), "outputs"),
        );
    });
  }

  #checkArity(c: CommandExpressionNode, cmd: ICommand): void {
    const arity = computeCommandArity(cmd.argDefs, c.args);
    this.#checkSmartBlocks(c, cmd);
    if (arity.missingBlockName) {
      this.#diagnostics.push(
        diag(
          c,
          `"${c.name}" requires a ( ... ) block for <${arity.missingBlockName}>.`,
          "missing-block",
        ),
      );
      return;
    }
    if (arity.isError) {
      this.#diagnostics.push(
        diag(
          c,
          `"${c.name}": ${buildArgsLengthErrorMsg(
            arity.effectiveArgCount,
            arity.comparison,
          )}`,
          "arg-count",
        ),
      );
    }
  }

  #checkOptions(c: CommandExpressionNode, cmd: ICommand): void {
    for (const opt of c.opts) {
      if (
        !cmd.optDefs.some((d) => d.name === opt.name && isVariableDef(d.type))
      )
        continue;
      if (opt.value.type !== NodeType.VariableIdentifier)
        this.#diagnostics.push(
          diag(opt, `--${opt.name} requires a $variable`, "variable-option"),
        );
      else if (String(opt.value.value).includes(":"))
        this.#diagnostics.push(
          diag(
            opt,
            "Config variables can only be assigned with set.",
            "config-set-only",
          ),
        );
    }
    const valid = new Set(cmd.optDefs.map((o) => o.name));
    const experimentalOff = !isExperimentalEnabled();
    const seen = new Set<string>();
    for (const opt of c.opts) {
      if (
        experimentalOff &&
        cmd.optDefs.find((o) => o.name === opt.name)?.experimental
      ) {
        this.#diagnostics.push(
          diag(
            opt,
            experimentalDisabledMessage("option", opt.name),
            "experimental-disabled",
          ),
        );
        seen.add(opt.name);
        continue;
      }
      if (!valid.has(opt.name)) {
        this.#diagnostics.push(
          diag(
            opt,
            `Unknown option --${opt.name} for "${c.name}".${
              valid.size
                ? ` Valid options: ${[...valid].map((o) => `--${o}`).join(", ")}`
                : " This command takes no options."
            }`,
            "unknown-option",
          ),
        );
      } else if (seen.has(opt.name)) {
        this.#diagnostics.push(
          diag(
            opt,
            `--${opt.name} is given twice; an option is written once.`,
            "duplicate-option",
          ),
        );
      } else {
        const deprecated = cmd.optDefs.find(
          (o) => o.name === opt.name,
        )?.deprecated;
        if (deprecated)
          this.#diagnostics.push(
            diag(
              opt,
              `--${opt.name} is deprecated for "${this.#displayName(c)}". ${deprecated}`,
              "deprecated-option",
              "warning",
            ),
          );
      }
      seen.add(opt.name);
    }
  }

  #checkKeywords(c: CommandExpressionNode, cmd: ICommand): void {
    c.args.forEach((node, i) => {
      const def = cmd.argDefs[resolveArgDefIndex(cmd.argDefs, c.args, i)];
      if (def?.type !== "keyword" || node.type === NodeType.BlockExpression)
        return;
      if (node.type !== NodeType.Bareword || node.value !== def.name)
        this.#diagnostics.push(
          diag(node, wrongKeyword(def.name, node), "wrong-keyword"),
        );
    });
  }

  #checkLiteralTypes(c: CommandExpressionNode, cmd: ICommand): void {
    const customTypes = this.#schemas.customTypes();
    // Only walk the leading run of plain (non-optional, non-rest,
    // non-special) argDefs so direct index alignment is guaranteed.
    for (let i = 0; i < cmd.argDefs.length; i++) {
      const def = cmd.argDefs[i];
      if (def.optional || def.rest || isSpecialArgType(def.type)) break;
      if (Array.isArray(def.type) || !CHECKABLE_LITERAL_TYPES.has(def.type)) {
        continue;
      }
      const node = c.args[i];
      if (!node || !LITERAL_NODE_TYPES.has(node.type)) continue;
      const value = node.value;
      const formatted = `<${def.name}>`;
      try {
        validateArgType(formatted, value, def.type, customTypes);
      } catch (e: any) {
        this.#diagnostics.push(diag(node, e.message, "literal-type-mismatch"));
      }
    }
  }

  /** The kinds the value of `node` could have; undefined when unknown. */
  #kindsOf = (node: Node): Kinds => {
    if (node.type === NodeType.CallExpression)
      return kindsOfCall(node as CallExpressionNode);
    if (node.type === NodeType.HelperFunctionExpression) {
      const owner = this.#helperOwner(node as HelperFunctionNode);
      return (
        owner &&
        kindsOfReturn(this.#schemas.helperReturnType(owner.module, owner.name))
      );
    }
    if (node.type !== NodeType.VariableIdentifier) return kindsOfLiteral(node);
    // A variable is any of the values the script sets it to, through other
    // variables too.
    const kinds = new Set<NonNullable<Kinds>[number]>();
    const names = new Set([String(node.value)]);
    for (const name of names) {
      const values = this.#meta.assigned.get(name);
      if (!values) return undefined;
      for (const value of values) {
        if (value.type === NodeType.VariableIdentifier) {
          names.add(String(value.value));
          continue;
        }
        const known = this.#kindsOf(value);
        if (!known) return undefined;
        for (const kind of known) kinds.add(kind);
      }
    }
    return [...kinds];
  };

  /** The module and local name a helper resolves to, when it is a module's. */
  #helperOwner(
    h: HelperFunctionNode,
  ): { module: string; name: string } | undefined {
    if (h.module) return { module: h.module, name: h.name };
    if (this.#meta.defHelpers.has(h.name)) return undefined;
    const imported = this.#meta.importedHelpers.get(h.name);
    if (imported) return { module: imported.module, name: imported.sourceName };
    return this.#schemas.hasHelper("std", h.name)
      ? { module: "std", name: h.name }
      : undefined;
  }

  /** Expressions and conditions that fail whatever their values are: text
   *  compared with a number, a number used as a condition. */
  #checkExpressionTypes(
    c: CommandExpressionNode,
    cmd: ICommand | undefined,
  ): void {
    const report = (issues: (TypeIssue | undefined)[]) => {
      for (const issue of issues) {
        if (!issue) continue;
        const { from, to, message } = issue;
        const loc = from.loc && to.loc && { ...from.loc, end: to.loc.end };
        this.#diagnostics.push(
          diag({ ...from, loc } as Node, capitalize(message), "type-mismatch"),
        );
      }
    };
    const condition = (node: Node, what: string) =>
      conditionIssue(
        { kinds: this.#kindsOf(node), from: node, to: node },
        what,
      );

    for (const h of lineHelpers(c)) {
      const owner = this.#helperOwner(h);
      if (owner?.module !== "std") continue;
      if (h.args.some((arg) => arg.type === NodeType.NamedArg)) continue;
      const [only, ...rest] = h.args;
      switch (owner.name.replace(/!$/, "")) {
        case "bool": {
          // On its own, text is converted: `@bool("true")`.
          const converts =
            !rest.length &&
            !!only &&
            (only.type === NodeType.StringLiteral
              ? only.value === "true" || only.value === "false"
              : this.#kindsOf(only)?.includes("String"));
          if (!converts)
            report(booleanIssues(h.args, this.#kindsOf, "@bool: the result"));
          break;
        }
        case "ifElse": {
          const end = h.args.findIndex((arg) => isOperatorToken(arg) === "?");
          // A `?` inside parentheses belongs to a nested ternary.
          const nodes = h.args.slice(0, Math.max(end, 0));
          report(booleanIssues(nodes, this.#kindsOf, "the condition"));
          break;
        }
        case "num":
        case "calc":
          report(h.args.map((arg) => numberIssue(arg, this.#kindsOf(arg))));
      }
    }

    if (this.#isStd(c, "assert")) {
      const [first, second, third] = c.args;
      const held = assertionBrackets(first, wordOf(second));
      let nodes: readonly Node[] = [first, second, third].filter(Boolean);
      let operator: string | undefined = second && (wordOf(second) ?? "~=");
      if (held)
        try {
          const form = assertionForm(held);
          nodes =
            "tokens" in form
              ? form.tokens
              : [
                  form.left,
                  { type: NodeType.Bareword, value: form.operator } as Node,
                  form.right,
                ];
          operator = "operator" in form ? form.operator : undefined;
        } catch (error) {
          this.#diagnostics.push(
            diag(
              first,
              capitalize((error as Error).message),
              "assertion-condition",
            ),
          );
          return;
        }
      else if (first && isComparison(wordOf(second)) && third)
        this.#bareAssertion(
          first,
          second,
          third,
          c.opts.find((opt) => opt.name === "delta")?.value,
          c.args[3],
        );
      if (second && !third && !isComparison(wordOf(second)))
        this.#messageByPlace(second);
      const delta = c.opts.find((opt) => opt.name === "delta");
      if (delta && operator !== "~=")
        report([
          {
            from: delta.value,
            to: delta.value,
            message: "--delta requires the ~= operator",
          },
        ]);
      if (held || isComparison(wordOf(second)))
        report(booleanIssues(nodes, this.#kindsOf, "the condition"));
    }
    if (this.#isStd(c, "loop") && loopConnector(c) === "until" && c.args[1])
      report([condition(c.args[1], "<condition>")]);

    if (!cmd) return;
    c.args.forEach((node, i) => {
      const def = cmd.argDefs[resolveArgDefIndex(cmd.argDefs, c.args, i)];
      // A literal is checked with the other literals.
      if (def?.type === "bool" && !LITERAL_NODE_TYPES.has(node.type))
        report([condition(node, `<${def.name}>`)]);
    });
    for (const opt of c.opts) {
      const def = cmd.optDefs.find((o) => o.name === opt.name);
      if (def?.type === "bool") report([condition(opt.value, `--${def.name}`)]);
    }
  }

  /** `assert [$a == $b]`, as it was written before the brackets. */
  #bareAssertion(
    left: Node,
    operator: Node,
    right: Node,
    delta: Node | undefined,
    message: Node | undefined,
  ): void {
    const near = wordOf(operator) === "~=";
    const found = diag(
      left,
      near
        ? "Write assert @near!($a $b <delta>)"
        : "Write the condition in brackets: assert [$a == $b]",
      "assertion-without-brackets",
      "warning",
    );
    const start = left.loc?.start;
    const end = right.loc?.end;
    if (start && end) {
      found.endLine = end.line;
      found.endCol = end.col;
      const put = (at: typeof start, text: string, endCol = at.col) => ({
        line: at.line,
        col: at.col,
        endCol,
        text,
      });
      const op = operator.loc;
      const by = delta?.loc;
      if (!near)
        found.fix = {
          title: "Put the condition in brackets",
          edits: [put(start, "["), put(end, "]")],
        };
      // The delta is right after the two values, on their line.
      else if (
        op?.start.line === end.line &&
        by?.start.line === end.line &&
        by.start.col === end.col + " --delta ".length
      )
        found.fix = {
          title: "Write it with @near!",
          edits: [
            put(start, "@near!("),
            put(op.start, "", op.end.col + 1),
            put(end, " ", by.start.col),
            put(by.end, ")"),
          ],
        };
    }
    if (found.fix && message?.loc)
      found.fix.edits = [...found.fix.edits, becauseEdit(message.loc.start)];
    this.#diagnostics.push(found);
  }

  /** `assert [$a == $b] "low assets"`, as it was written before `--because`. */
  #messageByPlace(message: Node): void {
    const found = diag(
      message,
      'Write why it must hold: assert [$a == $b] --because "..."',
      "assertion-message",
      "warning",
    );
    if (message.loc)
      found.fix = {
        title: "Put --because before it",
        edits: [becauseEdit(message.loc.start)],
      };
    this.#diagnostics.push(found);
  }

  /** Array literals passed where a `record` is declared must be records
   *  (`[a:1 b:2]`) or entries arrays (`[[a 1] [b 2]]`). Only clearly-wrong
   *  literal elements are flagged; dynamic values are left to runtime. */
  #checkRecordShapes(c: CommandExpressionNode, cmd: ICommand): void {
    const wantsRecord = (t: string | string[]): boolean =>
      Array.isArray(t) ? t.includes("record") : t === "record";
    const check = (node: Node | undefined, label: string): void => {
      if (node?.type !== NodeType.ArrayExpression) return;
      const elements = (node as any).elements as Node[];
      if (elements.some((el) => el.type === NodeType.NamedArg)) return; // mixed-array check covers the rest
      for (const el of elements) {
        // A valid entries-array element is a [name value] pair; dynamic
        // nodes (variables, helpers, calls) can't be judged statically.
        if (
          el.type === NodeType.VariableIdentifier ||
          el.type === NodeType.HelperFunctionExpression ||
          el.type === NodeType.CallExpression
        ) {
          continue;
        }
        const isPair =
          el.type === NodeType.ArrayExpression &&
          ((el as any).elements as Node[]).length === 2;
        if (!isPair) {
          this.#diagnostics.push(
            diag(
              el,
              `${label} takes a record — write [a:1 b:2] (or [name value] pairs).`,
              "record-shape",
            ),
          );
          return;
        }
      }
    };
    for (let i = 0; i < cmd.argDefs.length; i++) {
      if (wantsRecord(cmd.argDefs[i].type)) {
        check(c.args[i], `<${cmd.argDefs[i].name}>`);
      }
    }
    for (const opt of c.opts) {
      const def = cmd.optDefs.find((o) => o.name === opt.name);
      if (def && wantsRecord(def.type)) check(opt.value, `--${def.name}`);
    }
  }

  /** An arrow with nothing to capture is a word like any other to the
   *  grammar. Inside a helper it may be one: `@reverts(... -!> Error(string))`. */
  #checkEmptyCaptures(c: CommandExpressionNode): void {
    for (const node of c.args)
      if (node.type === NodeType.Bareword && FORMER_ARROWS[String(node.value)])
        this.#diagnostics.push(
          diag(
            node,
            `\`${node.value}\` is written ${FORMER_ARROWS[String(node.value)]}`,
            "former-arrow",
          ),
        );
      else if (
        node.type === NodeType.Bareword &&
        ERROR_ARROW_RE.test(String(node.value))
      )
        this.#diagnostics.push(
          diag(
            node,
            `Nothing follows ${node.value}: write the name of an error, [$values] or a $variable after it, or quote it if it is a text.`,
            "empty-capture",
          ),
        );
      else if (
        node.type === NodeType.Bareword &&
        NAME_ARROW_RE.test(String(node.value))
      )
        this.#diagnostics.push(
          diag(
            node,
            `Nothing follows ${node.value}: write a $variable after it, or quote it if it is a text.`,
            "empty-capture",
          ),
        );
  }

  /** `1e-3` and `1_000` are text today and will be numbers. */
  #checkNumberForms(c: CommandExpressionNode): void {
    const barewords: Node[] = [];
    for (const arg of c.args) collectBarewords(arg, barewords);
    for (const opt of c.opts) collectBarewords(opt.value, barewords);
    for (const node of barewords)
      if (NEW_NUMBER_RE.test(String(node.value)))
        this.#diagnostics.push(
          diag(
            node,
            `${node.value} is text for now, and will be a number in the next version. Quote it if it is a text.`,
            "number-form",
            "warning",
          ),
        );
  }

  /** A bareword that starts with `0x` can never be a valid value: a real
   *  address parses as an AddressLiteral and valid hex as a BytesLiteral, so
   *  a surviving `0x…` bareword is a malformed literal (often a doc/example
   *  placeholder like `0x1234...abcd`). */
  #checkMalformedHexLiterals(c: CommandExpressionNode): void {
    const barewords: Node[] = [];
    for (const arg of c.args) collectBarewords(arg, barewords);
    for (const opt of c.opts) collectBarewords(opt.value, barewords);
    for (const bw of barewords) {
      const value = bw.value as string;
      if (!/^0x/.test(value)) continue;
      this.#diagnostics.push(
        diag(
          bw,
          `"${value}" is not a valid address or hex value. An address is 0x followed by 40 hex characters; a hex value is 0x followed by hex characters (e.g. 0xdeadbeef).`,
          "malformed-hex-literal",
        ),
      );
    }
  }

  /** Mixed record arrays (`[1 a:2]`) and named args inside inline call
   *  expressions — structural misuse the parser accepts but nothing can
   *  bind. */
  #checkNamedArgStructures(c: CommandExpressionNode): void {
    const visit = (node: Node): void => {
      switch (node.type) {
        case NodeType.ArrayExpression: {
          const elements = (node as any).elements as Node[];
          const namedCount = elements.filter(
            (el) => el.type === NodeType.NamedArg,
          ).length;
          if (namedCount > 0 && namedCount < elements.length) {
            this.#diagnostics.push(
              diag(
                node,
                "Arrays cannot mix record entries (name:value) with positional elements.",
                "mixed-array-elements",
              ),
            );
          }
          for (const el of elements) visit(el);
          break;
        }
        case NodeType.NamedArg:
          visit((node as any).value as Node);
          break;
        case NodeType.HelperFunctionExpression:
          for (const a of (node as HelperFunctionNode).args) visit(a);
          break;
        case NodeType.CallExpression: {
          const call = node as CallExpressionNode;
          visit(call.target);
          for (const a of call.args) {
            if (a.type === NodeType.NamedArg) {
              this.#diagnostics.push(
                diag(
                  a,
                  "Named arguments are not supported in inline call expressions.",
                  "named-arg-in-call",
                ),
              );
            }
            visit(a);
          }
          break;
        }
        default:
          break;
      }
    };
    for (const arg of c.args) visit(arg);
    for (const opt of c.opts) visit(opt.value);
  }

  #checkBatchable(
    c: CommandExpressionNode,
    cmd: ICommand,
    batchStack: BatchFrame[],
  ): void {
    const verdict =
      typeof cmd.batchable === "function"
        ? batchableAsWritten(c, cmd.batchable)
        : cmd.batchable;
    if (verdict === false || typeof verdict === "string") {
      const why = verdict ? `: ${verdict}` : ".";
      this.#diagnostics.push(
        diag(
          c,
          `"${c.name}" cannot be used inside ${batchStack[batchStack.length - 1].name}${why}`,
          "not-batchable",
        ),
      );
    }
  }

  #checkVariableUses(c: CommandExpressionNode, cmd: ICommand): void {
    const defPositions = new Set<number>();
    for (let i = 0; i < cmd.argDefs.length; i++) {
      if (isVariableDef(cmd.argDefs[i].type)) defPositions.add(i);
    }
    const uses: string[] = [];
    for (let i = 0; i < c.args.length; i++) {
      if (defPositions.has(i)) continue;
      const node = c.args[i];
      if (node.type === NodeType.BlockExpression) continue;
      collectVariableUses(node, uses);
    }
    for (const opt of c.opts) {
      if (cmd.optDefs.some((d) => d.name === opt.name && isVariableDef(d.type)))
        continue;
      collectVariableUses(opt.value, uses);
    }
    for (const name of uses) this.#checkVariableName(name, c);
  }

  /** A plain `::` call reads at build time. Inside an on-chain expression
   *  — an `assert` side, a `::!` hop's arguments, or the body of a
   *  `def @name!` — every hop must be a `::!` read, because the value is
   *  fetched when the assertion is judged, not when the script builds.
   *  Arguments of `!` helpers outside those contexts are left to the
   *  compiler: some helpers evaluate an argument at build time. */
  #checkOnchainReadHops(c: CommandExpressionNode, _cmd: ICommand): void {
    const std = !c.module || c.module === "std";
    const isAssert = std && c.name === "assert";
    const first = c.args[0] as HelperFunctionNode | undefined;
    const isBangDef =
      std &&
      c.name === "def" &&
      first?.type === NodeType.HelperFunctionExpression &&
      first.name.endsWith("!");
    const walk = (node: Node, onchain: boolean): void => {
      switch (node.type) {
        case NodeType.CallExpression: {
          const call = node as CallExpressionNode;
          if (onchain && !call.bang) {
            this.#diagnostics.push(
              diag(
                call,
                `${call.method}() is a build-time \`::\` call; an on-chain expression reads with \`::!\` — write ::!{${call.method}(argTypes)(returnTypes) args…}`,
                "build-time-call-onchain",
              ),
            );
          }
          walk(call.target, onchain);
          for (const a of call.args) walk(a, onchain || call.bang === true);
          break;
        }
        case NodeType.HelperFunctionExpression:
          for (const a of (node as HelperFunctionNode).args) walk(a, onchain);
          break;
        case NodeType.ArrayExpression:
          for (const el of (node as any).elements as Node[]) walk(el, onchain);
          break;
        case NodeType.NamedArg:
          walk((node as any).value as Node, onchain);
          break;
        default:
          break;
      }
    };
    for (let i = 0; i < c.args.length; i++) {
      const node = c.args[i];
      if (node.type === NodeType.BlockExpression) continue;
      walk(node, isAssert || (isBangDef && i === 2));
    }
  }

  #checkVariableName(name: string, at: Node): void {
    if (!name.startsWith("$")) return;

    // Config variables ($mod:key): declared-key validation.
    if (name.includes(":")) {
      this.#checkConfigVarUse(name, at);
      return;
    }

    if (this.#definedSoFar.has(name)) return;
    if (this.#meta.everDefined.has(name)) {
      // Defined later or in a sibling/inner scope — likely a use-before-set,
      // but scope subtleties make it uncertain, so warn rather than error.
      this.#diagnostics.push(
        diag(
          at,
          `Variable ${name} is used before it is defined.`,
          "undefined-variable",
          "warning",
        ),
      );
      return;
    }
    this.#diagnostics.push(
      diag(
        at,
        `Variable ${name} is not defined.${this.#configNearMiss(name)}`,
        "undefined-variable",
      ),
    );
  }

  /** Validate a `$mod:key` config-variable read. */
  #checkConfigVarUse(name: string, at: Node): void {
    const cfg = parseConfigVarName(name);
    if (!cfg) {
      this.#diagnostics.push(
        diag(
          at,
          `${name} is not a valid config variable name — expected $<module>:<key> with a letters-and-digits key.${this.#configNearMiss(name)}`,
          "invalid-config-var",
        ),
      );
      return;
    }
    if (!this.#schemas.isLoaded(cfg.module)) {
      this.#diagnostics.push(
        this.#schemas.isRegistered(cfg.module)
          ? diag(
              at,
              `Module "${cfg.module}" is registered but not loaded. Add "load ${cfg.module}" before this line.`,
              "module-not-loaded",
            )
          : this.#schemas.isExperimentalModule(cfg.module)
            ? experimentalModuleDiag(cfg.module, at)
            : diag(
                at,
                `Module "${cfg.module}" is not registered.${didYouMean(
                  cfg.module,
                  this.#schemas.registeredNames(),
                )}`,
                "unknown-module",
              ),
      );
      return;
    }
    if (this.#schemas.isOpaque(cfg.module)) return;
    const def = this.#schemas
      .configDefs(cfg.module)
      .find((d) => d.name === cfg.key);
    if (!def) {
      this.#diagnostics.push(
        diag(
          at,
          `Unknown config variable ${name}.${didYouMean(
            cfg.key,
            this.#schemas.configDefs(cfg.module).map((d) => d.name),
          )}`,
          "unknown-config",
        ),
      );
      return;
    }
    if (
      def.default === undefined &&
      !this.#definedSoFar.has(name) &&
      !this.#meta.everDefined.has(name)
    ) {
      this.#diagnostics.push(
        diag(
          at,
          `${name} is never set and has no default.`,
          "unset-config",
          "warning",
        ),
      );
    }
  }

  /** Suggestion when a plain/legacy variable name matches a declared config
   *  key of a loaded module (e.g. `$token.tokenlist` → `$std:tokenlist`). */
  #configNearMiss(name: string): string {
    const bare = name.slice(1); // strip $
    const key = bare.includes(".")
      ? bare.slice(bare.lastIndexOf(".") + 1)
      : bare.includes(":")
        ? bare.slice(bare.lastIndexOf(":") + 1)
        : bare;
    for (const [mod, defs] of this.#schemas.allDeclaredConfigs()) {
      for (const d of defs) {
        if (d.name === key || d.name.toLowerCase() === key.toLowerCase()) {
          return ` Did you mean $${mod}:${d.name}?`;
        }
      }
    }
    return "";
  }

  /** Colon-named variables in binding (definition) positions: only `set`
   *  (allowConfig) may bind config vars; there they get declared-key and
   *  literal type validation. Plain names that match a declared config key
   *  get a near-miss hint (silent no-op otherwise). */
  #checkConfigDefPositions(c: CommandExpressionNode, cmd: ICommand): void {
    for (let i = 0; i < cmd.argDefs.length; i++) {
      const def = cmd.argDefs[i];
      if (!isVariableDef(def.type)) continue;
      const node = c.args[i];
      if (node?.type === NodeType.DestructurePattern) {
        const check = (slots: DestructureSlot[], value?: Node) => {
          const elements =
            value?.type === NodeType.ArrayExpression
              ? (value as ArrayExpressionNode).elements
              : [];
          slots.forEach((slot, index) => {
            if (Array.isArray(slot)) check(slot, elements[index]);
            else if (slot?.includes(":"))
              this.#checkConfigTarget(slot, node, def, elements[index]);
          });
        };
        check((node as DestructurePatternNode).slots, c.args[i + 1]);
      } else if (node?.type === NodeType.VariableIdentifier) {
        this.#checkConfigTarget(node.value, node, def, c.args[i + 1]);
      }
    }
  }

  #checkConfigTarget(
    name: string,
    node: Node,
    def: ArgDef,
    valueNode?: Node,
  ): void {
    if (!name.includes(":")) {
      // `set $tokenlist …` while a loaded module declares `tokenlist` —
      // almost certainly meant the config var.
      if (def.allowConfig) {
        const hint = this.#configNearMiss(name);
        if (hint) {
          this.#diagnostics.push(
            diag(
              node,
              `${name} is a plain variable.${hint}`,
              "config-near-miss",
              "warning",
            ),
          );
        }
      }
      return;
    }

    if (!def.allowConfig) {
      this.#diagnostics.push(
        diag(
          node,
          `Config variables can only be assigned with set.`,
          "config-set-only",
        ),
      );
      return;
    }

    // set's config-write position: declared-key checks…
    this.#checkConfigVarUse(name, node);

    // …and literal type validation of the assigned value.
    const cfg = parseConfigVarName(name);
    if (!cfg) return;
    const configDef = this.#schemas
      .configDefs(cfg.module)
      .find((d) => d.name === cfg.key);
    if (
      configDef &&
      valueNode &&
      LITERAL_NODE_TYPES.has(valueNode.type) &&
      !Array.isArray(configDef.type) &&
      (CHECKABLE_LITERAL_TYPES.has(configDef.type) ||
        configDef.type === "bytes32" ||
        (configDef.type === "string" &&
          valueNode.type === NodeType.BoolLiteral))
    ) {
      try {
        validateArgType(name, valueNode.value, configDef.type);
      } catch (e: any) {
        this.#diagnostics.push(
          diag(valueNode, e.message, "literal-type-mismatch"),
        );
      }
    }
  }

  /** Add a command's variable + capture definitions to `definedSoFar`. */
  #recordDefs(c: CommandExpressionNode, cmd: ICommand | undefined): void {
    this.#collectCaptureDefs(c, this.#definedSoFar);
    if (cmd) this.#collectVariableDefs(c, cmd, this.#definedSoFar);
  }

  async #checkHelpers(
    c: CommandExpressionNode,
    cmd: ICommand | undefined,
    batchStack: BatchFrame[],
  ): Promise<void> {
    // A helper given as an argument gets the rest of its own where it is
    // called: `@map($list @str.upper)`.
    const callbacks = new Set<Node>();
    const given = (args: readonly Node[], defs: readonly ArgDef[]) => {
      const { positional, named } = partitionHelperArgs(args, defs);
      defs.forEach((def, i) => {
        const node = named.get(def.name)?.value ?? positional[i];
        if (node && [def.type].flat().includes("helper")) callbacks.add(node);
      });
    };
    given(c.args, cmd?.argDefs ?? []);
    for (const h of lineHelpers(c)) {
      if (h.rename) {
        this.#diagnostics.push(
          diag(
            h,
            `The >@${h.rename} rename suffix is only valid inside a load import list.`,
            "invalid-rename",
          ),
        );
      }

      if (!h.module && this.#meta.defHelpers.has(h.name)) {
        await this.#checkDefReads(h, `@${h.name}`, batchStack);
        continue;
      }

      // Resolve the helper to its owning module + local name.
      let owningModule: string;
      let localName = h.name;
      const imported = h.module
        ? undefined
        : this.#meta.importedHelpers.get(h.name);

      if (h.module) {
        owningModule = h.module;
        if (!this.#schemas.isLoaded(owningModule)) {
          this.#diagnostics.push(
            this.#schemas.isRegistered(owningModule)
              ? diag(
                  h,
                  `Module "${owningModule}" is registered but not loaded. Add "load ${owningModule}" before this line.`,
                  "module-not-loaded",
                )
              : this.#schemas.isExperimentalModule(owningModule)
                ? experimentalModuleDiag(owningModule, h)
                : diag(
                    h,
                    `Module "${owningModule}" is not registered.${didYouMean(
                      owningModule,
                      this.#schemas.registeredNames(),
                    )}`,
                    "unknown-module",
                  ),
          );
          continue;
        }
      } else if (imported) {
        owningModule = imported.module;
        localName = imported.sourceName;
        if (!this.#schemas.isLoaded(owningModule)) continue; // load line already flagged
      } else if (h.name.endsWith("!")) {
        // On-chain `!` helpers are dispatched by local name inside
        // expression-taking commands (e.g. assert), so an
        // unqualified reference resolves against any loaded module that
        // declares it.
        const owner = this.#schemas
          .loadedModuleNames()
          .find((m) => m !== "std" && this.#schemas.hasHelper(m, h.name));
        if (owner) {
          this.#diagnostics.push(
            diag(
              h,
              `@${h.name} is of the module ${owner}: write @${owner}:${h.name}. In the next version a helper of a module needs its name, as @${h.name.slice(0, -1)} does.`,
              "unqualified-helper",
              "warning",
            ),
          );
          continue;
        }
        owningModule = "std";
      } else {
        owningModule = "std";
      }

      if (this.#schemas.isOpaque(owningModule)) continue;

      const exists =
        this.#schemas.hasHelper(owningModule, localName) ||
        this.#schemas.hasConstant(owningModule, localName);
      if (!exists && !h.module && this.#meta.onchainBodies.has(`${h.name}!`)) {
        const why = await this.#noPlainForm(`${h.name}!`);
        if (why) this.#diagnostics.push(diag(h, why, "no-plain-form"));
        continue;
      }
      if (!exists) {
        const known = [
          ...this.#schemas.helperNames(h.module ?? "std"),
          ...(h.module ? [] : this.#meta.importedHelpers.keys()),
        ];
        this.#diagnostics.push(
          this.#schemas.isExperimentalHelper(owningModule, localName)
            ? diag(
                h,
                experimentalDisabledMessage("helper", localName),
                "experimental-disabled",
              )
            : diag(
                h,
                `Helper @${this.#displayHelperName(h)} does not exist${
                  h.module ? ` on module "${h.module}"` : ""
                }.${didYouMean(h.name, known)}${
                  h.module
                    ? ""
                    : " Qualify it as @<module>:name or add it to the module's load import list."
                }`,
                "unknown-helper",
              ),
        );
        continue;
      }

      // Helper arity, from statically-stored arg defs.
      const argDefs = this.#schemas.getHelperArgDefs(owningModule, localName);
      if (argDefs) {
        // Named args (`name:value`) validate against the arg defs; each
        // partition issue maps to its own diagnostic on the offending node.
        const { issues } = partitionHelperArgs(h.args, argDefs as ArgDef[]);
        for (const issue of issues) {
          let message = `@${this.#displayHelperName(h)}: ${issue.message}`;
          if (issue.code === "unknown-named-arg") {
            message += didYouMean(
              issue.node.name,
              (argDefs as ArgDef[]).filter((d) => !d.rest).map((d) => d.name),
            );
          }
          this.#diagnostics.push(diag(issue.node, message, issue.code));
        }
        given(h.args, argDefs as ArgDef[]);
        const arity = computeCommandArity(argDefs as ArgDef[], h.args);
        if (
          arity.isError &&
          !callbacks.has(h) &&
          !this.#schemas.countsOwnArgs(owningModule, localName)
        ) {
          this.#diagnostics.push(
            diag(
              h,
              `@${this.#displayHelperName(h)}: ${buildArgsLengthErrorMsg(
                arity.effectiveArgCount,
                arity.comparison,
              )}`,
              "arg-count",
            ),
          );
        }
      } else if (h.args.some((a) => a.type === NodeType.NamedArg)) {
        // No static arg defs (e.g. proxied helper params) — named args
        // can't be validated, but flag them so they aren't silently odd.
        for (const a of h.args) {
          if (a.type !== NodeType.NamedArg) continue;
          this.#diagnostics.push(
            diag(
              a,
              `@${this.#displayHelperName(h)} does not declare named arguments.`,
              "unknown-named-arg",
              "warning",
            ),
          );
        }
      }
      // Non-batchable helper inside a batch context. An on-chain face
      // (`name!`) is exempt: it compiles into the batch's transaction and
      // reads state when that executes, never at batch-build time — even
      // though its file declares `batchable: false` for the run face. An
      // ordinary batch takes a plain one in the `set` commands it opens with.
      if (
        batchStack.some((frame) => frame.smart || frame.openingOver) &&
        !localName.endsWith("!")
      ) {
        const frame = batchStack[batchStack.length - 1];
        const batchable = await this.#schemas.getHelperBatchable(
          owningModule,
          localName,
        );
        if (batchable === false) {
          this.#diagnostics.push(
            diag(
              h,
              `Helper @${this.#displayHelperName(h)} reads on-chain state and cannot be used inside ${
                frame.name
              } here; read it into a variable with \`set\` before it, or in the first lines of an ordinary one.`,
              "not-batchable",
            ),
          );
        }
      }
    }
  }

  /** A definition of the script used past the opening of an ordinary batch:
   *  what it reads plainly is refused there as if it was written there. */
  async #checkDefReads(
    node: Node,
    name: string,
    batchStack: BatchFrame[],
  ): Promise<void> {
    if (name.endsWith("!")) return;
    if (!batchStack.some((frame) => frame.openingOver && !frame.smart)) return;
    const read = await this.#plainReadOf(name);
    if (read)
      this.#diagnostics.push(
        diag(
          node,
          `${name} reads on-chain state with @${read} and cannot be used inside ${
            batchStack[batchStack.length - 1].name
          } here; read it into a variable with \`set\` first, and give it that.`,
          "not-batchable",
        ),
      );
  }

  /** The first plain read of the chain in a definition or in those it uses. */
  async #plainReadOf(
    name: string,
    seen = new Set<string>(),
  ): Promise<string | undefined> {
    const nodes = this.#meta.defNodes.get(name);
    if (!nodes || seen.has(name)) return undefined;
    seen.add(name);
    const params = String(nodes[0]?.value ?? "");
    const helpers: HelperFunctionNode[] = [];
    const commands: string[] = [];
    const walk = (value: unknown): void => {
      if (typeof value !== "object" || value === null) return;
      const node = value as Node;
      if (node.type === NodeType.HelperFunctionExpression)
        helpers.push(node as HelperFunctionNode);
      else if (node.type === NodeType.CommandExpression) {
        const c = node as CommandExpressionNode;
        // Defining something reads nothing.
        if (isDefCommand(c)) return;
        if (!c.module) commands.push(c.name);
      }
      Object.values(node).forEach(walk);
    };
    walk(nodes);
    for (const h of helpers) {
      // A helper it is given is looked at where it is given.
      if (h.name.endsWith("!") || params.includes(`@${h.name}`)) continue;
      if (!h.module && this.#meta.defHelpers.has(h.name)) {
        const read = await this.#plainReadOf(`@${h.name}`, seen);
        if (read) return read;
        continue;
      }
      const imported = h.module
        ? undefined
        : this.#meta.importedHelpers.get(h.name);
      const owner = h.module ?? imported?.module ?? "std";
      if (!this.#schemas.isLoaded(owner) || this.#schemas.isOpaque(owner))
        continue;
      const batchable = await this.#schemas.getHelperBatchable(
        owner,
        imported?.sourceName ?? h.name,
      );
      if (batchable === false) return this.#displayHelperName(h);
    }
    for (const command of commands) {
      const read = await this.#plainReadOf(command, seen);
      if (read) return read;
    }
  }

  /** Why `@x` cannot be had from `def @x!`, if it cannot. */
  async #noPlainForm(
    name: string,
    seen = new Set<string>(),
  ): Promise<string | undefined> {
    const body = this.#meta.onchainBodies.get(name);
    if (!body || seen.has(name)) return undefined;
    seen.add(name);
    const called: HelperFunctionNode[] = [];
    mapNodes(body, (node) => {
      if (
        node.type === NodeType.HelperFunctionExpression &&
        (node as HelperFunctionNode).name.endsWith("!")
      )
        called.push(node as HelperFunctionNode);
      return node;
    });
    for (const h of called) {
      const plain = { ...h, name: h.name.slice(0, -1) };
      if (!h.module && this.#meta.defHelpers.has(plain.name)) continue;
      const owner = this.#helperOwner(plain);
      if (owner) {
        if (
          this.#schemas.isOpaque(owner.module) ||
          !this.#schemas.isLoaded(owner.module)
        )
          continue;
        if (this.#schemas.hasHelper(owner.module, owner.name)) {
          const how = await this.#schemas.getFacesDiffer(
            owner.module,
            owner.name,
          );
          if (how) return facesDifferMessage(plain, how);
          continue;
        }
      } else if (this.#meta.onchainBodies.has(h.name)) {
        const why = await this.#noPlainForm(h.name, seen);
        if (why) return why;
        continue;
      }
      return noPlainFormMessage(plain);
    }
    return undefined;
  }

  #displayHelperName(h: HelperFunctionNode): string {
    return h.module ? `${h.module}:${h.name}` : h.name;
  }

  #checkReturnCaptures(c: CommandExpressionNode): void {
    const calls: CallExpressionNode[] = [];
    for (const arg of c.args) collectCalls(arg, calls);
    for (const opt of c.opts) collectCalls(opt.value, calls);
    for (const call of calls) {
      if (!call.returnDestructure) continue;
      const markers = captureMarkers(call.returnDestructure);
      const issue =
        markers === 0
          ? "Return destructure has no $ capture marker (use $ to mark which value to keep)."
          : markers > 1
            ? "Return destructure has more than one $: it gives one value, so mark only one."
            : hasTwoRests(call.returnDestructure)
              ? "Return destructure has more than one ... in the same list, so the place of the value is not known."
              : undefined;
      if (issue)
        this.#diagnostics.push(diag(call, issue, "return-capture-marker"));
    }
  }

  // --- Pass 3: control-flow placement --------------------------------------
  //
  // `loop break` / `loop continue` must sit inside a loop block and
  // `def return` inside a def command body. This is a dedicated walk (not
  // part of pass 2) because it must descend into def bodies, which pass 2
  // deliberately treats as opaque. It also owns the loop form checks that
  // the generic arity check lost when <value>/<block> became optional.

  async #checkControlFlow(
    body: CommandExpressionNode[],
    state: {
      loopDepth: number;
      inDefBody: boolean;
      /** Batch-context name crossed since the nearest enclosing loop. */
      boundary?: string;
    },
  ): Promise<void> {
    for (const c of body) {
      if (isDefCommand(c)) {
        if (isReturnDef(c)) {
          if (!state.inDefBody) {
            this.#diagnostics.push(
              diag(
                c,
                `"def return" can only be used inside a def command body.`,
                "control-flow-placement",
              ),
            );
          }
          if (c.args.length > 1) {
            this.#diagnostics.push(
              diag(c, `"def return" takes no arguments.`, "arg-count"),
            );
          }
          continue;
        }
        // Descend into command-def bodies (directly or inside a `def
        // module` block): each is a fresh def-body context — loop signals
        // never cross a def boundary.
        const defs = isModuleDef(c)
          ? ((this.#blocks(c)[0]?.body ?? []).filter(
              isDefCommand,
            ) as CommandExpressionNode[])
          : [c];
        for (const d of defs) {
          if (isReturnDef(d)) {
            this.#diagnostics.push(
              diag(
                d,
                `"def return" can only be used inside a def command body.`,
                "control-flow-placement",
              ),
            );
            continue;
          }
          if (d.args[0]?.type !== NodeType.Bareword || isModuleDef(d)) continue;
          const blk = this.#blocks(d)[0];
          if (blk) {
            await this.#checkControlFlow(blk.body, {
              loopDepth: 0,
              inDefBody: true,
            });
          }
        }
        continue;
      }

      if (isLoopCommand(c)) {
        const kw = loopConnector(c);

        if (kw === "break" || kw === "continue") {
          if (state.loopDepth === 0) {
            this.#diagnostics.push(
              diag(
                c,
                state.boundary
                  ? `"loop ${kw}" cannot cross the ${state.boundary} boundary.`
                  : `"loop ${kw}" can only be used inside a loop block.`,
                "control-flow-placement",
              ),
            );
          }
          if (c.args.length > 1) {
            this.#diagnostics.push(
              diag(c, `"loop ${kw}" takes no arguments.`, "arg-count"),
            );
          }
          continue;
        }

        if (kw === "of" || kw === "until") {
          const nonBlockArgs = c.args.filter(
            (a) => a.type !== NodeType.BlockExpression,
          ).length;
          const expected = kw === "of" ? 3 : 2;
          if (nonBlockArgs !== expected) {
            this.#diagnostics.push(
              diag(
                c,
                kw === "of"
                  ? `"loop of" expects a loop variable and an array: loop $x of <array> ( ... ).`
                  : `"loop until" expects a condition: loop until <condition> ( ... ).`,
                "arg-count",
              ),
            );
          }
          if (this.#blocks(c).length === 0) {
            this.#diagnostics.push(
              diag(
                c,
                `"loop" requires a ( ... ) block for <block>.`,
                "missing-block",
              ),
            );
          }
        } else {
          this.#diagnostics.push(
            diag(
              c,
              `"loop" expects "of", "until", "break" or "continue".`,
              "unknown-loop-form",
            ),
          );
        }

        for (const blk of this.#blocks(c)) {
          await this.#checkControlFlow(blk.body, {
            ...state,
            loopDepth: state.loopDepth + 1,
            boundary: undefined,
          });
        }
        continue;
      }

      // Batch-context openers (batch / connect / ...) are a boundary loop
      // signals cannot cross: a break inside would silently drop the
      // partially-built batch.
      const cmd = await this.#resolveCommand(c);
      const opensBatch = !!cmd?.createsBatchContext;
      for (const blk of this.#blocks(c)) {
        await this.#checkControlFlow(
          blk.body,
          opensBatch
            ? {
                loopDepth: 0,
                inDefBody: state.inDefBody,
                boundary:
                  state.loopDepth > 0 ? this.#displayName(c) : state.boundary,
              }
            : state,
        );
      }
    }
  }

  // --- Pass 5: names of variables --------------------------------------------

  async #checkNames(
    body: CommandExpressionNode[],
    script?: string,
  ): Promise<LivePlace> {
    const fixes: [ParseDiagnostic, Site[]][] = [];
    const checker = new NameChecker({
      isStd: (c, name) => this.#isStd(c, name),
      resolve: (c) => this.#resolveCommand(c),
      outputAtEnd: (c, cmd) => this.#outputAtEnd(c, cmd),
      variables: (c, cmd) => {
        const names = new Set<string>();
        this.#collectVariableDefs(c, cmd, names);
        return names;
      },
      report: (at, message, code, severity, fix) => {
        const found = diag(at, message, code, severity);
        if (fix) fixes.push([found, fix]);
        // It says why the name is not there, which the general message of
        // its line does not.
        const { value } = at as { value?: unknown };
        if (severity !== "warning" && typeof value === "string")
          this.#diagnostics = this.#diagnostics.filter(
            (d) =>
              d.code !== "undefined-variable" ||
              d.line !== found.line ||
              !d.message.startsWith(`Variable ${value} `),
          );
        this.#diagnostics.push(found);
      },
      takes: (node, type) => this.#takes.set(node, type),
      customTypes: () => this.#schemas.customTypes(),
    });
    await checker.check(body);
    if (script !== undefined) await this.#checkTitles(body, script.split("\n"));
    if (script !== undefined)
      for (const [found, sites] of fixes) {
        const fix = markFix(script, sites);
        if (fix) found.fix = fix;
      }
    return checker.place;
  }

  /** The comment above a command that is defined is the title of its box, and
   *  a `$name` in it that is no parameter is shown as it is written. */
  async #checkTitles(
    body: CommandExpressionNode[],
    lines: string[],
  ): Promise<void> {
    for (const c of body) {
      for (const arg of c.args)
        if (arg.type === NodeType.BlockExpression)
          await this.#checkTitles((arg as BlockExpressionNode).body, lines);
      const [name, signature] = c.args;
      if (!this.#isStd(c, "def") || name?.type !== NodeType.Bareword) continue;
      let found: ReturnType<typeof signatureOf>;
      try {
        found = signatureOf(signature);
      } catch {
        // Said elsewhere.
      }
      if (!found) continue;
      const names = [...found.params, ...found.opts].map((p) =>
        plainName(p.name),
      );
      for (const { name, line, col, length } of strangersIn(lines, c, names))
        this.#diagnostics.push({
          line,
          col,
          endLine: line,
          endCol: col + length,
          message: `$${name} is not a parameter of this command, so the title of its box shows it as it is written`,
          severity: "warning",
          code: "unknown-name-in-title",
          source: "semantic",
        });
      await this.#checkTitleHelpers(c, lines);
    }
  }

  /** A helper in a title that cannot be evaluated there: the box shows the
   *  values of the parameters in it. */
  async #checkTitleHelpers(
    def: CommandExpressionNode,
    lines: string[],
  ): Promise<void> {
    const title = commentAbove(lines, def)?.split("\n")[0] ?? "";
    for (const part of helpersIn(title)) {
      if (typeof part === "string") continue;
      const problem = await this.#titleProblem(part);
      if (!problem) continue;
      let line = (def.loc?.start.line ?? 1) - 1;
      while (line > 1 && !lines[line - 1].includes(title)) line--;
      const col = Math.max(0, lines[line - 1].indexOf(title)) + part.at;
      this.#diagnostics.push({
        line,
        col,
        endLine: line,
        endCol: col + part.helper.length,
        message: `${problem}, so the title of the box shows the values given to it`,
        severity: "warning",
        code: "helper-in-title",
        source: "semantic",
      });
    }
  }

  async #titleProblem({ helper }: TitleHelper): Promise<string | undefined> {
    const node = titleHelper(helper);
    if (!node) return `${helper} cannot be read`;
    const helpers: HelperFunctionNode[] = [];
    collectHelpers(node, helpers);
    for (const h of helpers) {
      if (h.name.endsWith("!")) return `@${h.name} is only for on-chain values`;
      const owner = this.#helperOwner(h);
      if (!owner) continue;
      const allowed = await this.#schemas.inTitles(owner.module, owner.name);
      if (allowed === false)
        return `@${h.module ? `${h.module}:` : ""}${h.name} cannot be used in a title: it may ask the wallet or a web service`;
    }
    return undefined;
  }

  // --- Pass 4: numbers written with decimals -------------------------------
  //
  // Where a whole number is needed, `2.5` is most likely an amount without
  // its unit, and the call would cut it to 2 base units. A walk of its own
  // because it enters the bodies of definitions, with nothing known of the
  // values they are given.

  async #checkDecimals(
    body: CommandExpressionNode[],
    scope: WrittenScope,
  ): Promise<void> {
    for (const written of body) {
      let c = written;
      const definition = isDefCommand(c);
      const lineScope = definition ? new WrittenScope() : scope;
      const own = !c.module && this.#meta.defCommands.has(c.name);
      const synthetic = !!c.module && this.#schemas.isSynthetic(c.module);
      const cmd =
        definition || own || synthetic
          ? undefined
          : await this.#resolveCommand(written);
      c = this.#outputAtEnd(written, cmd);

      for (const h of lineHelpers(c)) {
        const owner = this.#helperOwner(h);
        if (!owner || this.#schemas.isSynthetic(owner.module)) continue;
        const defs = this.#schemas.getHelperArgDefs(owner.module, owner.name);
        if (defs) this.#checkWholeArgs(defs as ArgDef[], h.args, lineScope);
      }
      for (const value of [...c.args, ...c.opts.map((o) => o.value)])
        for (const node of parts(value)) {
          const type = this.#takes.get(node);
          if (type) this.#checkAbi(type, node, lineScope.written(node));
        }
      const calls: CallExpressionNode[] = [];
      for (const node of [...c.args, ...c.opts.map((o) => o.value)])
        collectCalls(node, calls);
      for (const call of calls)
        if (call.inputTypes)
          this.#checkAbiArgs(`f${call.inputTypes}`, call.args, lineScope);

      if (cmd) {
        this.#checkWholeArgs(cmd.argDefs, c.args, lineScope);
        for (const opt of c.opts) {
          const def = cmd.optDefs.find((o) => o.name === opt.name);
          if (def) this.#checkWhole(def, `--${def.name}`, opt.value, lineScope);
        }
        const types = c.opts.find((o) => o.name === "constructor")?.value;
        const values = c.opts.find((o) => o.name === "constructor-args")?.value;
        if (types && values) {
          const args = lineScope.written(values);
          const items =
            values.type === NodeType.ArrayExpression
              ? (values as ArrayExpressionNode).elements
              : undefined;
          if (Array.isArray(args))
            abiInputs(lineScope.text(types)).forEach((type, i) =>
              this.#checkAbi(type, items?.[i] ?? values, args[i]),
            );
        }

        if (this.#isStd(c, "set")) {
          const [target, value] = c.args;
          if (target?.type === NodeType.VariableIdentifier)
            scope.set(String(target.value), value);
          else if (target?.type === NodeType.DestructurePattern)
            scope.set((target as DestructurePatternNode).slots, value);
        } else {
          const assigned = new Set<string>();
          this.#collectVariableDefs(c, cmd, assigned);
          for (const variable of assigned) scope.set(variable);
        }
      }
      const captured = new Set<string>();
      this.#collectCaptureDefs(c, captured);
      for (const variable of captured) scope.set(variable);

      for (const block of this.#blocks(c))
        await this.#checkDecimals(
          block.body,
          definition ? new WrittenScope() : new WrittenScope(scope),
        );
    }
  }

  #checkWholeArgs(
    defs: readonly ArgDef[],
    args: readonly Node[],
    scope: WrittenScope,
  ): void {
    args.forEach((node, i) => {
      if (node.type === NodeType.NamedArg) {
        const { name, value } = node as NamedArgNode;
        const named = defs.find((d) => d.name === name);
        if (named) this.#checkWhole(named, `<${name}>`, value, scope);
        return;
      }
      const at = resolveArgDefIndex(defs, args, i);
      const def = defs[at];
      if (!def) return;
      const label = `<${def.name}>`;
      if (!def.rest) return this.#checkWhole(def, label, node, scope);
      // The values of a rest argument have the types written before it.
      if (i > at) return;
      const abi = findAbiArgForRest(defs, at);
      const typed = abi?.sigIndex ?? defs.findIndex((d) => d.name === "types");
      if (typed < 0) {
        for (const each of args.slice(i))
          this.#checkWhole(def, label, each, scope);
        return;
      }
      const text = args[typed] && scope.text(args[typed]);
      this.#checkAbiArgs(
        abi ? text : text && `f(${text})`,
        args.slice(i),
        scope,
      );
    });
  }

  #checkWhole(
    def: Pick<ArgDef, "type" | "fractional">,
    label: string,
    node: Node,
    scope: WrittenScope,
  ): void {
    const types = [def.type].flat();
    if (def.fractional || !types.includes("number")) return;
    const written = [scope.written(node)].flat();
    // A string alternative can consume the text itself (e.g. a role name).
    const numeric = types.every(
      (type) => type === "number" || type === "command",
    );
    this.#reportDecimals(
      node,
      label,
      numeric ? written.map(writtenFraction) : written,
    );
  }

  #checkAbiArgs(
    signature: string | undefined,
    args: readonly Node[],
    scope: WrittenScope,
  ): void {
    abiInputs(signature).forEach((type, i) => {
      if (args[i]) this.#checkAbi(type, args[i], scope.written(args[i]));
    });
  }

  #checkAbi(type: AbiParameter, node: Node, written: Written): void {
    this.#reportDecimals(node, type.type, [misplacedDecimals(type, written)]);
  }

  #reportDecimals(node: Node, taker: string, found: Written[]): void {
    const value = found.find((v) => v instanceof Num);
    if (value)
      this.#diagnostics.push(
        diag(node, decimalsMessage(value, taker), "decimals-without-unit"),
      );
  }

  // --- Shared helpers ------------------------------------------------------

  /** Structural validation shared by all capture kinds (`-> Event`, `-!>`, `-> $tx`, `-*>`). */
  #checkCaptures(
    c: CommandExpressionNode,
    owningModule: string,
    batchStack: BatchFrame[],
  ): void {
    // `if`/`loop` (and def commands) execute their inner transactions
    // while interpreting the block. Event and tx captures still work —
    // the interpreter reuses the recorded receipts — but error captures
    // observe the send itself, which already happened: an inner revert
    // propagates before the outer boundary is reached.
    const blockCommand =
      runsBlockInline(owningModule, c.name, c) ||
      (!c.module && this.#meta.defCommands.has(c.name));
    for (const tx of c.txCaptures ?? []) {
      if (!tx.older) continue;
      const found = diag(
        tx,
        `A transaction's hash is captured with \`${tx.all ? "-*>" : "->"} $${tx.variable}\` now`,
        "older-tx-capture",
        "warning",
      );
      const start = tx.loc?.start;
      if (start)
        found.fix = {
          title: `Write ${tx.all ? "-*>" : "->"}`,
          edits: [
            {
              line: start.line,
              col: start.col,
              endCol: start.col + 1,
              text: "-",
            },
          ],
        };
      this.#diagnostics.push(found);
    }
    for (const issue of captureStructureIssues(c, {
      blockCommand,
      context: batchStack.some((frame) => frame.smart)
        ? "smart"
        : batchStack.length > 0
          ? "collecting"
          : "execution",
      // The std commands that are known never to send a transaction: a
      // revert capture on one of them could never match.
      sendsNothing:
        owningModule === "std" &&
        ["set", "print", "load", "switch"].includes(c.name) &&
        this.#blocks(c).length === 0,
    })) {
      this.#diagnostics.push(diag(issue.node, issue.message, issue.code));
    }
  }

  /**
   * Error-capture checks by timing. A refusal clause (`!>`, `?!>`) names
   * an error the line itself declares: the command's declarations plus
   * those of every helper reachable in its arguments and options — the
   * same union the interpreter resolves against, gathered offline.
   *
   * That union is *not* an exhaustive account of how a line can refuse: a
   * command may refuse for a reason it never declared. So an unrecognized
   * refusal name is at most a warning, and only when a declaration is
   * close enough to look like the intended one. What the declarations do
   * decide is errors: a bare name the union declares twice cannot be
   * resolved at all, and a destructure wider than the signature a clause
   * resolves to can only fail.
   *
   * A revert clause (`-!>`, `-?!>`) resolves against the failing action's
   * contract ABI, which the analyzer never sees, so an unknown bare name
   * says nothing. Only what is legible offline is checked: an inline
   * signature must be valid ABI, and a destructure must fit that
   * signature or the builtin one a bare `Error` / `Panic` names.
   *
   * Finally, a bare name that clearly belongs to the other family is the
   * wrong arrow, not an unknown error, and is reported as such.
   */
  async #checkErrorCaptures(c: CommandExpressionNode): Promise<void> {
    const captures = c.errorCaptures ?? [];
    if (captures.length === 0) return;

    const declared = await collectLineDeclaredErrors(c, this.#declarations);
    const declaredNames = new Set(declared.map((entry) => entry.name));

    for (const capture of captures) {
      const { errorName } = capture;
      // A generic clause names no error: it matches whatever failed.
      if (!errorName) continue;
      const refusal = capture.timing === "refusal";

      // Cross-family hints. An inline signature never triggers one: it
      // carries its own decoding, and `!> Error(string)` is a legal
      // refusal clause — a read that reverted while the line's arguments
      // were evaluated fails before any send.
      if (capture.errorParams == null) {
        if (!refusal && declaredNames.has(errorName)) {
          this.#diagnostics.push(
            diag(
              capture,
              `"${errorName}" is a refusal declared by this line; capture it with !> or ?!>`,
              "refusal-under-revert-arrow",
            ),
          );
          continue;
        }
        // A module may not declare `Error` or `Panic` (the SDK reserves
        // them), so a refusal clause naming one is always the wrong arrow.
        if (refusal && (errorName === "Error" || errorName === "Panic")) {
          this.#diagnostics.push(
            diag(
              capture,
              `"${errorName}" is a revert; capture it with -!> or -?!>`,
              "revert-under-refusal-arrow",
            ),
          );
          continue;
        }
      }

      let abis: readonly CaptureAbi[];
      try {
        // One source per timing: the declared union for a refusal, the
        // builtins (and, at runtime, the target ABI) for a revert.
        abis = selectCaptureErrorAbis(capture, refusal ? { declared } : {});
      } catch (err) {
        // The resolver's own verdict, with its own message: an ambiguous
        // bare name, or an inline signature that is not valid ABI.
        this.#diagnostics.push(
          diag(
            capture,
            capitalize((err as Error).message),
            capture.errorParams != null
              ? "invalid-error-signature"
              : "ambiguous-declared-error",
          ),
        );
        continue;
      }

      if (abis.length === 0) {
        // A revert clause resolves against an ABI the analyzer never sees.
        if (!refusal) continue;
        // Nothing on this line declares the name. Offline that is not
        // proof of a mistake — unless a declared name is one typo away.
        const hint = didYouMean(
          errorName,
          declared.map((entry) => entry.name),
        );
        if (hint) {
          this.#diagnostics.push(
            diag(
              capture,
              `No error "${errorName}" is declared by this command or its helpers.${hint}`,
              "unknown-declared-error",
              "warning",
            ),
          );
        }
        continue;
      }

      const abi = abis[0];
      // Trailing holes bind nothing, and the runtime skips them before it
      // bounds-checks, so they cost no field. Width is the last bound slot.
      const slots = capture.captures.findLastIndex((s) => s !== null) + 1;
      if (slots > abi.inputs.length) {
        this.#diagnostics.push(
          diag(
            capture,
            `Error capture destructures ${slots} values, but ${errorSignature(
              abi,
            )} has ${abi.inputs.length} field${
              abi.inputs.length === 1 ? "" : "s"
            }.`,
            "error-capture-destructure",
          ),
        );
      }
    }
  }

  #blocks(c: CommandExpressionNode): BlockExpressionNode[] {
    return c.args.filter(
      (a) => a.type === NodeType.BlockExpression,
    ) as BlockExpressionNode[];
  }

  #batchName(c: CommandExpressionNode): string {
    return this.#displayName(c);
  }

  #displayName(c: CommandExpressionNode): string {
    return c.module ? `${c.module}:${c.name}` : c.name;
  }

  /** Resolve a command node to its schema: qualified module → import
   *  binding → std prelude. Strict — no fallbacks between modules. */
  #resolveCommand(c: CommandExpressionNode): Promise<ICommand | undefined> {
    if (c.module) return this.#schemas.getCommand(c.module, c.name);
    const imported = this.#meta.importedCommands.get(c.name);
    if (imported) {
      return this.#schemas.getCommand(imported.module, imported.sourceName);
    }
    return this.#schemas.getCommand("std", c.name);
  }
}

/**
 * Static semantic diagnostics for an EVML script: unknown modules / commands /
 * helpers, wrong argument counts, unknown options, undefined variables,
 * literal type mismatches, batch-context misuse and malformed return captures.
 *
 * Fully offline (module schemas come from `moduleCache`, resolved via local
 * dynamic imports) and never throws — parse errors are surfaced separately by
 * `getDiagnostics`.
 */
export async function getSemanticDiagnostics(
  script: string,
  moduleCache: BindingsManager,
  registeredModuleNames: string[],
  experimentalModuleNames: string[] = [],
): Promise<ParseDiagnostic[]> {
  let body: CommandExpressionNode[];
  try {
    body = parseScript(script).ast.body;
  } catch {
    return [];
  }
  try {
    const schemas = new ModuleSchemaProvider(
      moduleCache,
      registeredModuleNames,
      experimentalModuleNames,
    );
    return await new SemanticAnalyzer(schemas).analyze(body, script);
  } catch {
    return [];
  }
}

/** What may be live at the end of `text`, which is a script up to the cursor.
 *  Offline, and it never throws. */
export async function livePlaceAtCursor(
  text: string,
  moduleCache: BindingsManager,
): Promise<LivePlace> {
  const nowhere: LivePlace = { helpers: false, names: [], live: [] };
  try {
    const cursor = closeAtCursor(text);
    if (!cursor) return nowhere;
    const parsed = cursor.scripts.map((script) => parseScript(script));
    const fewest = Math.min(...parsed.map(({ errors }) => errors.length));
    const { ast } = parsed.find(({ errors }) => errors.length === fewest)!;
    const place = await new SemanticAnalyzer(
      new ModuleSchemaProvider(moduleCache, [], []),
    ).placeAtEnd(ast.body);
    return cursor.known ? { ...nowhere, live: place.live } : place;
  } catch {
    return nowhere;
  }
}
