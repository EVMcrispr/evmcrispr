import type {
  ArgDef,
  CommandExpressionNode,
  HelperArgDefEntry,
  HelperFunctionNode,
  Node,
} from "@evmcrispr/sdk";
import {
  BindingsManager,
  BindingsSpace,
  isTagged,
  NodeType,
  parseConfigVarName,
} from "@evmcrispr/sdk";
import type { Position } from "@evmcrispr/sdk/host";
import { resolveArgDefIndex } from "@evmcrispr/sdk/host";
import type { Address, PublicClient } from "viem";
import { isAddress } from "viem";
import { type FoundCommand, lookupAt } from "../definitions";
import type { EvmlAST } from "../EvmlAST";
import { collectLineDeclaredErrors } from "../errors/declarations";
import {
  builtinCaptureError,
  declarationsNamed,
  editorErrorContext,
  editorSchemas,
  formatBuiltinErrorCard,
  formatDeclaredErrorCard,
  formatDeclaredErrorsSection,
} from "../errors/editor";
import { createInterpreter, type InterpretCtx } from "../interpreter";
import { parseScript } from "../parsers/script";
import type { VariableHistory } from "../scriptWalk";
import { getAddressHoverInfo } from "./address";
import { getTokenAtCol } from "./tokens";
import type { HoverInfo, HoverRef } from "./types";

const { MODULE, USER } = BindingsSpace;

export { clearAddressHoverCache, getAddressHoverInfo } from "./address";
export type { HoverInfo, HoverRef } from "./types";

// ---------------------------------------------------------------------------
// Context
// ---------------------------------------------------------------------------

export interface HoverContext {
  moduleCache: BindingsManager;
  helperCache?: BindingsManager;
  /** USER bindings produced by the latest `EvmlWorkspace.prewarm(script)` call.
   *  Holds the *final* value of each variable (after every `set` in the
   *  script). Used as a fallback when no `variableHistory` is supplied. */
  scriptBindings?: BindingsManager;
  /** Per-variable `(line, value)` history from the latest prewarm. When
   *  present, hover uses it to look up `$x` as it stood at the cursor's
   *  line, so a redefinition `set $x 1; set $x 2` shows `1` on line 1
   *  and `2` on line 2 instead of the final value everywhere. */
  variableHistory?: VariableHistory;
  /** Active viem PublicClient — required for address hover details. */
  client?: PublicClient;
  /** Current chain id — used to fetch verified-contract data per chain. */
  chainId?: number;
  /** Nothing may reach the network: no address card is made (it reads
   *  the chain and an explorer, and what it finds is kept for later
   *  hovers), so nothing made without them is kept either. */
  offline?: boolean;
}

/** The card of an address, or none where the hover is offline. */
function addressCard(
  address: Address,
  ctx: HoverContext,
): Promise<HoverInfo | null> | null {
  if (ctx.offline) return null;
  return getAddressHoverInfo(address, ctx.client, ctx.chainId);
}

/**
 * Keep module and import bindings for helper lookups, with each variable's
 * value as of the largest history entry with `line <= position.line`.
 *
 * Falls back to `scriptBindings` when no history is available so direct
 * callers (and pre-existing tests) keep working.
 */
function bindingsAsOf(
  history: VariableHistory | undefined,
  scriptBindings: BindingsManager | undefined,
  line: number,
): BindingsManager | undefined {
  if (!history) return scriptBindings;
  const snapshot = new BindingsManager(
    scriptBindings?.getAllBindings({
      spaceFilters: [MODULE, BindingsSpace.IMPORT],
    }),
  );
  for (const [name, entries] of history) {
    let chosen: { line: number; value: unknown } | undefined;
    for (const entry of entries) {
      if (entry.line <= line) chosen = entry;
      else break;
    }
    if (chosen !== undefined) {
      if (isAstNode(chosen.value))
        snapshot.setUnresolved(name, chosen.value as Node);
      else
        snapshot.setBinding(
          name,
          chosen.value as any,
          USER,
          false,
          undefined,
          true,
        );
    }
  }
  return snapshot;
}

/** Split a spelled helper token (`ens:addr` or `addr`) into module + name. */
function splitHelperToken(spelled: string): {
  module?: string;
  name: string;
} {
  const m = /^(?:([\w-]+):)?(.+)$/.exec(spelled);
  if (!m) return { name: spelled };
  return { module: m[1], name: m[2] };
}

// ---------------------------------------------------------------------------
// Markdown formatters
// ---------------------------------------------------------------------------

/** A text of the author of a definition, as it is: nothing in it is a link or
 *  a format. The joiner is what a viewer that looks for links in the finished
 *  text needs. */
const plain = (text: string): string =>
  text
    .replace(/:\/\/|www\.|@/gi, (found) => `${found[0]}\u2060${found.slice(1)}`)
    .replace(/[!-/:-@[-`{-~]/g, "\\$&")
    .replace(/\n/g, "  \n");

/** A piece of a script as code, which no backtick in it ends. */
const code = (text: string): string => {
  const runs = text.match(/`+/g) ?? [];
  if (!runs.length) return `\`${text}\``;
  const fence = "`".repeat(Math.max(...runs.map((run) => run.length)) + 1);
  return `${fence} ${text} ${fence}`;
};

/** What the script, or the module it names, says of a definition. */
function definitionTexts(
  description: string | undefined,
  params: readonly { written?: string; description?: string }[],
  moduleName: string | undefined,
): string {
  const parts = params
    .filter((p) => p.description)
    .map(
      (p) =>
        `- \`${p.written?.split(":")[0]}\` ${plain(p.description as string)}`,
    );
  const texts = [
    ...(description ? [plain(description)] : []),
    ...(parts.length ? [parts.join("\n")] : []),
  ];
  if (texts.length && moduleName)
    texts.push(`From the module \`${moduleName}\``);
  return texts.map((text) => `\n\n${text}`).join("");
}

function formatCommandHover(
  commandName: string,
  moduleName: string | undefined,
  { command, synthetic }: FoundCommand,
): string {
  const prefix = moduleName && moduleName !== "std" ? `${moduleName}:` : "";
  const parts: string[] = [];
  if (synthetic) {
    const params = [...command.argDefs, ...command.optDefs];
    for (const p of params)
      parts.push(
        ("optional" in p && p.optional) || p.written?.startsWith("--")
          ? `[${p.written}]`
          : `${p.written}`,
      );
    return `\`\`\`\n${[`${prefix}${commandName}`, ...parts].join(" ")}\n\`\`\`${definitionTexts(command.description, params, moduleName)}`;
  }

  for (const a of command.argDefs) {
    const typeLabel = Array.isArray(a.type) ? a.type.join(" | ") : a.type;
    const label = `${a.name}: ${typeLabel}${a.rest ? "..." : ""}`;
    parts.push(a.optional || a.rest ? `[${label}]` : `<${label}>`);
  }

  for (const o of command.optDefs) {
    const typeLabel = Array.isArray(o.type) ? o.type.join(" | ") : o.type;
    parts.push(`[--${o.name} ${typeLabel}]`);
  }

  let result = `\`\`\`\n${prefix}${commandName} ${parts.join(" ")}\n\`\`\``;
  if (command.description) {
    result += `\n${command.description}`;
  }
  const runtime = [...command.argDefs, ...command.optDefs]
    .filter((field) => field.runtime)
    .map((field) => `\`${field.name}\``);
  if (runtime.length)
    result += `\n\nRuntime fields in smart blocks: ${runtime.join(", ")}. Other fields are build-time values.`;
  if (command.argDefs.some((arg) => arg.supportsSmartBlock))
    result +=
      "\n\nAccepts (...) or !(...). Use explicit @helper! expressions and name what a call returns with `> $result!` inside smart blocks.";
  if (command.smartSupport?.reason)
    result += `\n\nSmart batches: ${command.smartSupport.reason}`;
  const errors = formatDeclaredErrorsSection(command.errors);
  if (errors) {
    result += `\n\n${errors}`;
  }
  return result;
}

function formatHelperHover(
  helperName: string,
  argDefs: HelperArgDefEntry[] | undefined,
  returnType: string | string[] | undefined,
  description: string | undefined,
  errorsSection?: string,
): string {
  const params = argDefs
    ? argDefs
        .map((a) => {
          if (a.written) return a.written;
          const suffix = a.rest ? "..." : "";
          const opt = a.optional ? "?" : "";
          const typeLabel = Array.isArray(a.type) ? a.type.join(" | ") : a.type;
          return `${a.name}${opt}: ${typeLabel}${suffix}`;
        })
        .join(", ")
    : "";
  const retLabel = Array.isArray(returnType)
    ? returnType.join(" | ")
    : returnType;
  const ret = retLabel ? ` → ${retLabel}` : "";
  let result = `\`\`\`\n@${helperName}(${params})${ret}\n\`\`\``;
  if (description) {
    result += `\n${description}`;
  }
  if (errorsSection) {
    result += `\n\n${errorsSection}`;
  }
  return result;
}

/** Shared panel shape for option/parameter cards: a bold kind label plus
 *  `name: type` and the owning command/helper as the title line,
 *  description as the body — mirrors the `**Variable**`/`**Config**`
 *  panel style. */
function formatDefHover(
  kind: "Option" | "Parameter",
  def: {
    name: string;
    type: string | string[];
    description?: string;
    written?: string;
  },
  ownerLabel: string,
): string {
  const type = Array.isArray(def.type) ? def.type.join(" | ") : def.type;
  const name = kind === "Option" ? `--${def.name}` : def.name;
  let result = `**${kind}** ${code(def.written ?? `${name}: ${type}`)} of \`${ownerLabel}\``;
  if (def.description) {
    result += `\n\n${def.written ? plain(def.description) : def.description}`;
  }
  return result;
}

function commandLabel(commandNode: CommandExpressionNode): string {
  return `${commandNode.module ? `${commandNode.module}:` : ""}${commandNode.name}`;
}

/**
 * When the hovered token is a positional argument of a command, resolve
 * which arg definition it fills so the hover can describe the parameter
 * (name, type, description) alongside the token's own card.
 */
async function findCommandArgDefAtPosition(
  script: string,
  position: Position,
  moduleCache: BindingsManager,
  matchesNode: (node: Node) => boolean,
): Promise<{ commandNode: CommandExpressionNode; argDef: ArgDef } | null> {
  let ast: EvmlAST;
  try {
    ast = parseScript(script).ast;
  } catch {
    return null;
  }

  const commandNode = ast.getCommandAtLine(position.line);
  if (!commandNode) return null;

  // Only direct positional args count: a variable nested inside a helper
  // call fills the helper's parameter, not the command's.
  const argIndex = commandNode.args.findIndex(
    (a) => matchesNode(a) && isInside(a, position.line, position.col),
  );
  if (argIndex === -1) return null;

  const resolved = await lookupAt(script, position.line, moduleCache).command(
    commandNode.name,
    commandNode.module,
  );
  if (!resolved?.command.argDefs) return null;

  const defIdx = resolveArgDefIndex(
    resolved.command.argDefs,
    commandNode.args,
    argIndex,
  );
  if (defIdx < 0) return null;

  return { commandNode, argDef: resolved.command.argDefs[defIdx] };
}

// ---------------------------------------------------------------------------
// Position helpers
// ---------------------------------------------------------------------------

function isOnCommandName(
  commandNode: CommandExpressionNode,
  col: number,
): boolean {
  const startCol = commandNode.loc?.start.col ?? 0;
  const moduleLen = (commandNode.module ?? "").length;
  const colonLen = commandNode.module ? 1 : 0;
  const endCol = startCol + moduleLen + colonLen + commandNode.name.length;
  return col >= startCol && col < endCol;
}

function isInside(node: Node, line: number, col: number): boolean {
  const loc = node.loc;
  if (!loc) return false;
  if (line < loc.start.line || line > loc.end.line) return false;
  if (line === loc.start.line && col < loc.start.col) return false;
  if (line === loc.end.line && col > loc.end.col) return false;
  return true;
}

/**
 * Walk the AST looking for the deepest helper-function node whose location
 * encloses the cursor. Used to identify helpers that we want to evaluate
 * for the address hover card.
 */
function findHelperAtPosition(
  ast: EvmlAST,
  line: number,
  col: number,
): HelperFunctionNode | null {
  let found: HelperFunctionNode | null = null;

  const visit = (node: Node): void => {
    if (!isInside(node, line, col)) return;

    if (node.type === NodeType.HelperFunctionExpression) {
      found = node as HelperFunctionNode;
    }

    const children: Node[] = [];
    if ("args" in node && Array.isArray((node as any).args)) {
      children.push(...(node as any).args);
    }
    if ("body" in node && Array.isArray((node as any).body)) {
      children.push(...(node as any).body);
    }
    if (node.type === NodeType.NamedArg) {
      children.push((node as any).value as Node);
    }

    for (const c of children) visit(c);
  };

  for (const cmd of ast.body) visit(cmd);
  return found;
}

// ---------------------------------------------------------------------------
// Main entry
// ---------------------------------------------------------------------------

export async function getHoverInfo(
  script: string,
  position: Position,
  ctx: HoverContext,
): Promise<HoverInfo | null> {
  const { moduleCache } = ctx;
  const scriptLines = script.split("\n");
  const lineText = scriptLines[position.line - 1];
  if (!lineText) return null;

  // Position-aware view of USER bindings: each variable resolves to its
  // value as of the most recent `set` at-or-before the hover line. This
  // also flows into the helper interpreter (via `tryRenderAddressFromCache`)
  // so cache lookups for `@helper($x)` use the right key for that line.
  const positionBindings = bindingsAsOf(
    ctx.variableHistory,
    ctx.scriptBindings,
    position.line,
  );

  const token = getTokenAtCol(lineText, position.col);
  if (!token) return null;

  // --- address: 0x… ---
  if (token.kind === "address") {
    return addressCard(token.value as Address, ctx);
  }

  // --- helper: @name / @module:name ---
  if (token.kind === "helper") {
    const spelled = token.value.slice(1);
    const { module: owner, name: ownName } = splitHelperToken(spelled);
    const info = lookupAt(script, position.line, moduleCache).helper(
      ownName,
      owner,
    );
    if (!info) return null;

    // An on-chain face (`@name!`) compiles into an assertion transaction:
    // its off-chain declaration table says nothing about what the compiled
    // code can raise, so it gets no Errors section.
    const helperErrors =
      spelled.endsWith("!") || info.synthetic || !info.moduleName
        ? undefined
        : await editorSchemas(moduleCache).getHelperErrors(
            info.moduleName,
            info.localName,
          );

    const card = formatHelperHover(
      spelled,
      info.argDefs,
      info.result ?? info.returnType,
      info.synthetic ? undefined : info.description,
      formatDeclaredErrorsSection(helperErrors),
    );
    const baseContents = info.synthetic
      ? card +
        definitionTexts(info.description, info.argDefs ?? [], info.moduleName)
      : card;

    const returnsAddress = Array.isArray(info.returnType)
      ? info.returnType.includes("address")
      : info.returnType === "address";

    const ref: HoverRef | undefined = info.synthetic
      ? undefined
      : { kind: "helper", name: ownName, module: info.moduleName };

    if (returnsAddress && ctx.chainId != null) {
      let ast: EvmlAST;
      try {
        ast = parseScript(script).ast;
      } catch {
        return { contents: [baseContents], ...(ref ? { ref } : {}) };
      }

      const { module, name } = splitHelperToken(spelled);
      const helperNode = findHelperAtPosition(ast, position.line, position.col);
      if (
        helperNode &&
        helperNode.name === name &&
        helperNode.module === module
      ) {
        const addressCard = await tryRenderAddressFromCache(
          helperNode,
          ctx,
          positionBindings,
        );
        if (addressCard && addressCard.length > 0) {
          return {
            contents: [baseContents, ...addressCard],
            ...(ref ? { ref } : {}),
          };
        }
      }
    }

    return { contents: [baseContents], ...(ref ? { ref } : {}) };
  }

  // --- variable: $name ---
  if (token.kind === "variable") {
    // Config variables ($mod:key): render the declaration card.
    const cfg = parseConfigVarName(token.value);
    if (cfg) {
      const moduleData = moduleCache.getBindingValue(cfg.module, MODULE);
      const def = moduleData?.configs?.find(
        (d: { name: string }) => d.name === cfg.key,
      );
      if (def) {
        const type = Array.isArray(def.type) ? def.type.join(" | ") : def.type;
        const current = (
          positionBindings ?? ctx.scriptBindings
        )?.getBindingValue(token.value, USER);
        const sections = [
          `**Config** \`${token.value}: ${type}\``,
          def.description,
        ];
        if (def.sensitive) return { contents: sections };
        if (current != null) {
          sections.push(
            `Current: ${formatVariableValue(current, scriptLines) ?? String(current)}`,
          );
        } else if (def.default !== undefined) {
          sections.push(`Default: \`${def.default}\``);
        }
        return { contents: sections };
      }
      // Unknown/undeclared config var — fall through to the plain-variable
      // rendering (diagnostics already flag it).
    }

    // Variable bindings are keyed with the `$` prefix in the BindingsManager
    // (matches what `set` writes and what the unified interpreter reads).
    // Use the position-aware snapshot when available so a redefinition like
    // `set $x 1; set $x 2` shows `1` on line 1 and `2` on line 2.
    const binding = (positionBindings ?? ctx.scriptBindings)?.getBinding(
      token.value,
      USER,
    );
    const value = binding?.value ?? binding?.syntax;
    const formatted = formatVariableValue(value, scriptLines);

    // Commands like `contracts:deploy`, `new-dao`, `new-token`, `install`, `sign`
    // and `for` produce a runtime value the prewarm walker can't
    // predict; it seeds the binding with the variable's own name as a
    // placeholder so subsequent hovers know the symbol is defined.
    // Treat that as "no resolvable value yet" rather than rendering
    // `**Variable** $voting = $voting`.
    const isPlaceholder = formatted === token.value;

    // Single-line card: `**Variable** $name = value`. The address
    // card, if any, is appended as a separate section so the renderer
    // draws the green divider between the two — no need for a verbose
    // "(variable)" tag or "(defined on line N)" hint.
    const labelCard =
      formatted != null && !isPlaceholder
        ? `**Variable** ${token.value} = ${formatted}`
        : `**Variable** ${token.value}`;
    const sections: string[] = [labelCard];

    // If the variable fills a command's positional argument (e.g.
    // `verify $contract`), describe that parameter too.
    const argCtx = await findCommandArgDefAtPosition(
      script,
      position,
      moduleCache,
      (n) => n.type === NodeType.VariableIdentifier,
    );
    if (argCtx) {
      sections.push(
        formatDefHover(
          "Parameter",
          argCtx.argDef,
          commandLabel(argCtx.commandNode),
        ),
      );
    }

    if (
      isTagged(value) &&
      value.kind === "Address" &&
      isAddress(value.value) &&
      ctx.chainId != null
    ) {
      const info = await addressCard(value.value, ctx);
      if (info && info.contents.length > 0) {
        sections.push(...info.contents);
      }
    }

    return { contents: sections };
  }

  // --- option: --name (needs command context) ---
  if (token.kind === "option") {
    let ast: EvmlAST;
    try {
      ast = parseScript(script).ast;
    } catch {
      return null;
    }

    const commandNode = ast.getCommandAtLine(position.line);
    if (!commandNode) return null;

    const resolved = await lookupAt(script, position.line, moduleCache).command(
      commandNode.name,
      commandNode.module,
    );
    if (!resolved) return null;

    const optName = token.value.slice(2);
    const optDef = resolved.command.optDefs.find((o) => o.name === optName);
    if (!optDef) return null;

    return {
      contents: [formatDefHover("Option", optDef, commandLabel(commandNode))],
    };
  }

  // --- named arg: `name:` inside a helper call ---
  // The tokenizer can't distinguish a named-arg name from a `mod:command`
  // head, so confirm via the AST: the enclosing helper must actually carry
  // a NamedArg with this name at the position. Unconfirmed tokens fall
  // through to the command-name handling below.
  if (token.kind === "named-arg") {
    let namedAst: EvmlAST | undefined;
    try {
      namedAst = parseScript(script).ast;
    } catch {
      /* fall through */
    }
    if (namedAst) {
      const helperNode = findHelperAtPosition(
        namedAst,
        position.line,
        position.col,
      );
      const namedNode = helperNode?.args.find(
        (a) =>
          a.type === NodeType.NamedArg &&
          (a as unknown as { name: string }).name === token.value &&
          isInside(a, position.line, position.col),
      );
      if (helperNode && namedNode) {
        const spelled = helperNode.module
          ? `${helperNode.module}:${helperNode.name}`
          : helperNode.name;
        const info = lookupAt(script, position.line, moduleCache).helper(
          helperNode.name,
          helperNode.module,
        );
        const def = info?.argDefs?.find((d) => d.name === token.value);
        if (def) {
          return {
            contents: [formatDefHover("Parameter", def, `@${spelled}`)],
          };
        }
        return null;
      }
    }
  }

  // --- identifier: might be a command name ---
  let ast: EvmlAST;
  try {
    ast = parseScript(script).ast;
  } catch {
    return null;
  }

  const commandNode = ast.getCommandAtLine(position.line);
  if (!commandNode) return null;

  // --- a name captured with one of the four capture arrows ---
  // The clause's timing picks the source, exactly as the resolver does. A
  // refusal (`!>`, `?!>`) names a declaration of the line: the command's
  // own, then those of every helper reachable in its arguments and options;
  // a name several of them declare with different signatures gets one card
  // per signature — the bare name is ambiguous and the script must spell one
  // out. A revert (`-!>`, `-?!>`) names a Solidity builtin; a contract's own
  // custom errors have no offline card yet, and a declared name under a
  // revert arrow is a mistake the analyzer already reports.
  const capture = commandNode.errorCaptures?.find(
    (e) =>
      e.errorName === token.value && isInside(e, position.line, position.col),
  );
  if (capture) {
    if (capture.timing === "revert") {
      const builtin = builtinCaptureError(token.value);
      return builtin
        ? {
            contents: [
              formatBuiltinErrorCard(builtin.abi, builtin.description),
            ],
          }
        : null;
    }
    const { lookup } = editorErrorContext(ast.body, moduleCache);
    const declared = await collectLineDeclaredErrors(commandNode, lookup);
    const cards = declarationsNamed(declared, token.value).map(
      formatDeclaredErrorCard,
    );
    return cards.length > 0 ? { contents: cards } : null;
  }

  if (isOnCommandName(commandNode, position.col)) {
    const resolved = await lookupAt(script, position.line, moduleCache).command(
      commandNode.name,
      commandNode.module,
    );
    if (!resolved) return null;
    return {
      contents: [
        formatCommandHover(commandNode.name, commandNode.module, resolved),
      ],
      ...(resolved.synthetic
        ? {}
        : {
            ref: {
              kind: "command" as const,
              name: commandNode.name,
              module: resolved.moduleName,
            },
          }),
    };
  }

  // --- the name of a command where it is defined ---
  const [defined] = commandNode.args;
  if (
    commandNode.name === "def" &&
    defined?.type === NodeType.Bareword &&
    defined.value === token.value &&
    isInside(defined, position.line, position.col)
  ) {
    const own = await lookupAt(script, position.line, moduleCache).command(
      token.value,
      undefined,
    );
    if (own && !own.moduleName)
      return { contents: [formatCommandHover(token.value, undefined, own)] };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Variable value formatting
// ---------------------------------------------------------------------------

const MAX_VALUE_LENGTH = 120;

/**
 * Render a USER-binding value for display in the variable hover card.
 * Returns `null` if there is nothing meaningful to show (undefined / null /
 * an unresolved AST node — those happen when the walker couldn't resolve
 * the right-hand side of a `set`).
 */
function formatVariableValue(
  value: unknown,
  scriptLines?: string[],
): string | null {
  if (value == null) return null;

  if (isAstNode(value)) {
    const rendered = renderAstNode(value, scriptLines);
    return rendered == null ? null : truncate(rendered);
  }

  if (isTagged(value)) return truncate(value.value);
  if (typeof value === "string") {
    return truncate(value);
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }

  if (typeof value === "bigint") {
    return value.toString();
  }

  // Num and other objects with a useful toString.
  if (typeof value === "object" && value !== null) {
    const proto = Object.getPrototypeOf(value);
    if (
      typeof (value as { toString?: () => string }).toString === "function" &&
      proto?.toString !== Object.prototype.toString
    ) {
      return truncate((value as { toString: () => string }).toString());
    }
    try {
      return truncate(JSON.stringify(value));
    } catch {
      return null;
    }
  }

  return null;
}

interface AstLike {
  type?: string;
  value?: unknown;
  power?: number;
  timeUnit?: string;
  perTime?: boolean;
  heredoc?: string;
  args?: unknown[];
  elements?: unknown[];
  module?: string;
  name?: string;
  loc?: {
    start: { line: number; col: number };
    end: { line: number; col: number };
  };
}

function isAstNode(value: unknown): value is AstLike {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in (value as object) &&
    typeof (value as { type?: unknown }).type === "string"
  );
}

/**
 * Render an AST literal/expression node as the user originally wrote it.
 * Used as a best-effort fallback when the walker stored the raw node
 * (e.g. for `set $x 1 ether`, or for any non-evaluatable RHS).
 *
 * When `scriptLines` is provided and the node has a single-line `loc`,
 * we slice the original source instead of reconstructing it. That
 * preserves the user's exact formatting — important for helpers like
 * `@num(1 + 4)` whose space-separated args would otherwise be rendered
 * as `@num(1, +, 4)`.
 */
function renderAstNode(node: AstLike, scriptLines?: string[]): string | null {
  const fromSource = sliceFromSource(node, scriptLines);
  if (fromSource != null) return fromSource;

  switch (node.type) {
    case NodeType.StringLiteral: {
      if (typeof node.value !== "string") return null;
      // Render heredoc blocks compactly instead of dumping the content.
      if (node.heredoc) {
        const lines = node.value === "" ? 0 : node.value.split("\n").length;
        return `<<<${node.heredoc} (${lines} line${lines === 1 ? "" : "s"})`;
      }
      // Preserve quoting so the displayed value is unambiguous.
      return JSON.stringify(node.value);
    }

    case NodeType.AddressLiteral:
    case NodeType.BytesLiteral:
    case NodeType.Bareword:
    case NodeType.BoolLiteral:
      return node.value == null ? null : String(node.value);

    case NodeType.NumberLiteral: {
      if (node.value == null) return null;
      const base = String(node.value);
      const power = node.power ? `e${node.power}` : "";
      const unit = node.timeUnit
        ? node.perTime
          ? `/${node.timeUnit}`
          : ` ${node.timeUnit}`
        : "";
      return `${base}${power}${unit}`;
    }

    case NodeType.ArrayExpression: {
      const elements = node.elements ?? [];
      const rendered = elements.map((c) => renderAstChild(c, scriptLines));
      return `[${rendered.join(", ")}]`;
    }

    case NodeType.HelperFunctionExpression: {
      const args = node.args ?? [];
      const rendered = args.map((c) => renderAstChild(c, scriptLines));
      const prefix = node.module ? `${node.module}:` : "";
      return `@${prefix}${node.name ?? ""}(${rendered.join(", ")})`;
    }

    case NodeType.VariableIdentifier:
      return typeof node.value === "string" ? node.value : null;

    case NodeType.NamedArg: {
      const child = renderAstChild(
        (node as AstLike & { value: unknown }).value,
        scriptLines,
      );
      return `${(node as unknown as { name: string }).name}:${child}`;
    }

    default:
      return null;
  }
}

function renderAstChild(child: unknown, scriptLines?: string[]): string {
  if (isAstNode(child)) {
    return renderAstNode(child, scriptLines) ?? "?";
  }
  if (typeof child === "string") return JSON.stringify(child);
  if (
    typeof child === "number" ||
    typeof child === "boolean" ||
    typeof child === "bigint"
  ) {
    return String(child);
  }
  return "?";
}

/**
 * Slice the original script text covered by `node.loc`. Returns `null`
 * when we don't have lines, the loc is missing, or the node spans
 * multiple lines (in which case the AST-based rendering is more
 * compact for the hover card).
 */
function sliceFromSource(
  node: AstLike,
  scriptLines: string[] | undefined,
): string | null {
  if (!scriptLines || !node.loc) return null;
  const { start, end } = node.loc;
  if (start.line !== end.line) return null;
  const line = scriptLines[start.line - 1];
  if (line == null) return null;
  if (start.col < 0 || end.col > line.length || end.col < start.col) {
    return null;
  }
  const slice = line.slice(start.col, end.col);
  return slice.length === 0 ? null : slice;
}

function truncate(s: string): string {
  return s.length > MAX_VALUE_LENGTH
    ? `${s.slice(0, MAX_VALUE_LENGTH - 1)}…`
    : s;
}

// ---------------------------------------------------------------------------
// Helper-result address card
// ---------------------------------------------------------------------------

/**
 * Look up the value previously computed for this helper call by the
 * autocompletion walk and, if it is an address, render the hover card.
 *
 * Uses the unified interpreter in `read-only cache` mode: the helper
 * resolver always returns `undefined` (no RPC), so the only way the
 * interpreter can produce a value is by hitting the prewarm-populated
 * CACHE space with the same key the writer uses. This guarantees
 * writer/reader cannot drift.
 */
async function tryRenderAddressFromCache(
  node: HelperFunctionNode,
  ctx: HoverContext,
  positionBindings: BindingsManager | undefined,
): Promise<string[] | null> {
  if (ctx.chainId == null) return null;

  // Interpret with USER bindings (so `@whatever($var)` resolves variables)
  // but route any cache miss to "no value" — never trigger an RPC from hover.
  // Prefer the position-aware snapshot so the cache key matches the value
  // the walker wrote when it visited the helper at this line.
  const bindings =
    positionBindings ?? ctx.scriptBindings ?? new BindingsManager();
  const interpretCtx: InterpretCtx = {
    bindings,
    chainId: ctx.chainId,
    client: undefined,
    helperCache: ctx.helperCache ?? ctx.moduleCache,
    onError: "undefined",
    resolveHelper: async () => undefined,
  };
  const { interpretNode } = createInterpreter(interpretCtx);
  const resolved = await interpretNode(node);
  const cached =
    isTagged(resolved) && resolved.kind === "Address"
      ? resolved.value
      : resolved;
  if (typeof cached !== "string" || !isAddress(cached)) return null;

  const info = await addressCard(cached as Address, ctx);
  return info?.contents ?? null;
}
