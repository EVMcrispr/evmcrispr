import type {
  ArgDef,
  BindingsManager,
  BlockExpressionNode,
  CommandExpressionNode,
  HelperArgDefEntry,
  HelperFunctionNode,
  ICommand,
  Node,
  OptDef,
  SignatureNode,
} from "@evmcrispr/sdk";
import {
  BindingsSpace,
  isSignature,
  NodeType,
  parseImportList,
  signatureItems,
  signatureOf,
} from "@evmcrispr/sdk";
import type { ModuleData } from "@evmcrispr/sdk/host";
import { resolveCommand, sliceNodeText } from "@evmcrispr/sdk/host";
import { isLoadCommand, loadedAs } from "./astWalk";
import { commentAbove, plainName, withoutMarks } from "./comments";
import type { DiagnosticFix } from "./diagnostics";
import { parseScript } from "./parsers/script";

/** What a script defines, for the editor: signatures, and what their comments
 *  say of them. */

const isDef = (c: CommandExpressionNode): boolean =>
  (c.module ?? "std") === "std" && c.name === "def";

const blockOf = (c: CommandExpressionNode): BlockExpressionNode | undefined =>
  c.args.find((a) => a.type === NodeType.BlockExpression) as
    | BlockExpressionNode
    | undefined;

const isModule = (c: CommandExpressionNode): boolean =>
  isDef(c) &&
  c.args[0]?.type === NodeType.Bareword &&
  c.args[0].value === "module";

// --- comments ----------------------------------------------------------------

/** What is beside each parameter of a signature written as a list. Of two in
 *  one line, the comment is beside the last. */
function commentsBeside(
  lines: readonly string[],
  c: CommandExpressionNode,
): Map<string, string> {
  const found = new Map<string, string>();
  const signature = c.args[1];
  if (signature?.type !== NodeType.Signature) return found;
  for (const { name, loc } of (signature as SignatureNode).params) {
    if (!loc) continue;
    const comment = /^\s*#+(.*)$/.exec(
      lines[loc.end.line - 1]?.slice(loc.end.col) ?? "",
    );
    if (comment?.[1].trim()) found.set(name, comment[1].trim());
  }
  return found;
}

/** The type of the result in the text of a signature. */
const resultOf = (signature: string): string | undefined =>
  /(?:^|->)\s*([^\s$@]+)\s*$/.exec(signature)?.[1];

// --- schemas -----------------------------------------------------------------

/**
 * The definitions of a block as the schema of a module, so they are looked up
 * as those of any other. One that is wrong is left out: the analysis says why.
 * With the lines of the script, it also has how each parameter is written and
 * what the comments say. A `def @x!` gives `@x` too, but where the name is
 * `taken`.
 */
export function synthesizeModuleData(
  body: readonly CommandExpressionNode[],
  lines?: readonly string[],
  taken: (name: string) => boolean = () => false,
): ModuleData {
  const data = {
    commands: Object.create(null) as ModuleData["commands"],
    helpers: Object.create(null) as ModuleData["helpers"],
    helperReturnTypes: Object.create(null) as Record<string, string>,
    helperResults: Object.create(null) as Record<string, string>,
    helperHasArgs: Object.create(null) as Record<string, boolean>,
    helperArgDefs: Object.create(null) as Record<string, HelperArgDefEntry[]>,
    helperDescriptions: Object.create(null) as Record<string, string>,
    commandDescriptions: Object.create(null) as Record<string, string>,
    synthetic: true,
  } satisfies ModuleData;
  for (const node of body) {
    if (!isDef(node) || isModule(node)) continue;
    const [nameNode, signatureNode] = node.args;
    let signature: ReturnType<typeof signatureOf>;
    try {
      signature = signatureOf(signatureNode);
    } catch {
      continue;
    }
    const { params, opts, returnType } = signature ?? { params: [], opts: [] };
    const beside = lines && commentsBeside(lines, node);
    const written = new Map<string, string>();
    if (lines && isSignature(signatureNode)) {
      if (signatureNode.type === NodeType.Signature)
        for (const p of (signatureNode as SignatureNode).params)
          written.set(
            p.name,
            (
              sliceNodeText(lines as string[], p as unknown as Node) ?? ""
            ).replace(/\s+/g, " "),
          );
      else
        for (const item of signatureItems(String(signatureNode.value)))
          written.set(item.name, item.written);
    }
    const complete = <T extends ArgDef | OptDef>(def: T): T => ({
      ...def,
      ...(written.has(def.name) ? { written: written.get(def.name) } : {}),
      ...(beside?.has(def.name) ? { description: beside.get(def.name) } : {}),
    });
    const comment = lines && commentAbove(lines, node);
    const description =
      comment &&
      withoutMarks(
        comment,
        [...params, ...opts].map((p) => plainName(p.name)),
      );

    if (nameNode?.type === NodeType.Bareword) {
      const name = nameNode.value as string;
      if (name === "return") continue; // `def return` is control flow
      data.commands[name] = {
        run: async () => [],
        argDefs: params.map(complete),
        optDefs: opts.map(complete),
        ...(description ? { description } : {}),
      } as unknown as ICommand;
      if (description) data.commandDescriptions[name] = description;
    } else if (nameNode?.type === NodeType.HelperFunctionExpression) {
      const { name } = nameNode as HelperFunctionNode;
      data.helpers[name] = (async () => undefined) as any;
      if (returnType) {
        data.helperReturnTypes[name] = returnType;
        const result = resultOf(String(signatureNode.value));
        if (result) data.helperResults[name] = result;
      }
      data.helperHasArgs[name] = params.length > 0;
      data.helperArgDefs[name] = params.map((p) => {
        const { type, optional, rest, written, description } = complete(p);
        return {
          name: p.name,
          type,
          ...(optional ? { optional } : {}),
          ...(rest ? { rest } : {}),
          ...(written ? { written } : {}),
          ...(description ? { description } : {}),
        };
      });
      if (description) data.helperDescriptions[name] = description;
    }
  }
  for (const name of Object.keys(data.helpers)) {
    const plain = name.slice(0, -1);
    if (!name.endsWith("!") || data.helpers[plain] || taken(plain)) continue;
    for (const of of [
      data.helpers,
      data.helperReturnTypes,
      data.helperResults,
      data.helperHasArgs,
      data.helperArgDefs,
      data.helperDescriptions,
    ] as Record<string, unknown>[])
      if (name in of) of[plain] = of[name];
    data.helperArgDefs[plain] = data.helperArgDefs[name].map((def) =>
      def.written
        ? { ...def, written: def.written.replace(`${def.name}!`, def.name) }
        : def,
    );
  }
  return data;
}

/** The definitions that take precedence over script imports inside an
 * inline module, including in its commands' nested blocks. */
export function inlineScopes(commands: readonly CommandExpressionNode[]) {
  const scopes = new Map<CommandExpressionNode, ModuleData>();
  const mark = (block: BlockExpressionNode, scope: ModuleData) => {
    for (const command of block.body) {
      scopes.set(command, scope);
      for (const arg of command.args)
        if (arg.type === NodeType.BlockExpression)
          mark(arg as BlockExpressionNode, scope);
    }
  };
  for (const command of commands) {
    if (!isModule(command)) continue;
    const block = blockOf(command);
    if (block) mark(block, synthesizeModuleData(block.body));
  }
  return scopes;
}

/** What the script defines by itself that can be called by its bare name on a
 *  line: the definitions of the script and of each block the line is in. */
export function definitionsAt(
  script: string,
  line: number,
  moduleCache: BindingsManager,
): ModuleData {
  const reached: CommandExpressionNode[] = [];
  let body: CommandExpressionNode[] | undefined;
  try {
    body = parseScript(script).ast.body;
  } catch {
    // No definitions.
  }
  while (body) {
    reached.push(...body);
    body = body
      .map(blockOf)
      .find(
        (block) =>
          block?.loc &&
          block.loc.start.line <= line &&
          line <= block.loc.end.line,
      )?.body;
  }
  const std = moduleCache.getBindingValue("std", BindingsSpace.MODULE);
  const imports = collectScriptImports(script);
  return synthesizeModuleData(
    reached,
    script.split("\n"),
    (name) => !!std?.helpers[name] || imports.has(`@${name}`),
  );
}

/** Parse a script's `load` lines and return its import map: bound name
 *  (`@name` for helpers/constants, bare `name` for commands) → the module
 *  export it is frozen to. Shape errors are skipped (the analyzer reports
 *  them). Used by hover/signature, which don't run a full walk. */
function collectScriptImports(
  script: string,
): Map<string, { module: string; name: string }> {
  const imports = new Map<string, { module: string; name: string }>();
  let commands: CommandExpressionNode[];
  try {
    const { ast } = parseScript(script);
    commands = ast.getAllCommandsUntilLine(Number.POSITIVE_INFINITY);
  } catch {
    return imports;
  }
  for (const c of commands) {
    if (!isLoadCommand(c)) continue;
    const moduleName = loadedAs(c.args[0]?.value);
    const listNode = c.args[1];
    if (!moduleName || listNode?.type !== NodeType.ArrayExpression) continue;
    const { entries } = parseImportList(listNode as any);
    for (const entry of entries) {
      const key =
        entry.kind === "command" ? entry.boundName : `@${entry.boundName}`;
      imports.set(key, { module: moduleName, name: entry.sourceName });
    }
  }
  return imports;
}

// --- lookup ------------------------------------------------------------------

export interface FoundHelper {
  /** Undefined for one that the script defines. */
  moduleName?: string;
  localName: string;
  /** It is written in EVML: its texts are its author's, shown as they are. */
  synthetic: boolean;
  argDefs?: HelperArgDefEntry[];
  returnType?: string | string[];
  /** The type of the result as it is written in a definition. */
  result?: string;
  description?: string;
}

export interface FoundCommand {
  moduleName?: string;
  synthetic: boolean;
  command: ICommand;
}

/** Finds what a name stands for on a line, as when the script runs: the module
 *  it is written with, or else the script's definitions, its imports and std. */
export function lookupAt(
  script: string,
  line: number,
  moduleCache: BindingsManager,
) {
  const own = definitionsAt(script, line, moduleCache);
  const imports = collectScriptImports(script);
  const schemaOf = (module: string): ModuleData | undefined =>
    moduleCache.getBindingValue(module, BindingsSpace.MODULE) ?? undefined;

  return {
    async command(
      name: string,
      module: string | undefined,
    ): Promise<FoundCommand | null> {
      if (!module && own.commands[name])
        return { command: own.commands[name] as ICommand, synthetic: true };
      const imported = module ? undefined : imports.get(name);
      const owner = module ?? imported?.module ?? "std";
      const data = schemaOf(owner);
      const entry = data?.commands[imported?.name ?? name];
      if (!entry) return null;
      return {
        command: await resolveCommand(entry),
        moduleName: owner,
        synthetic: !!data?.synthetic,
      };
    },
    helper(name: string, module: string | undefined): FoundHelper | null {
      const isOwn = !module && !!own.helpers[name];
      const imported = module || isOwn ? undefined : imports.get(`@${name}`);
      const owner = module ?? imported?.module ?? "std";
      const localName = imported?.name ?? name;
      const data = isOwn ? own : schemaOf(owner);
      if (!data?.helpers[localName]) return null;
      return {
        ...(isOwn ? {} : { moduleName: owner }),
        localName,
        synthetic: !!data.synthetic,
        argDefs: data.helperArgDefs?.[localName],
        returnType: data.helperReturnTypes?.[localName] as string | undefined,
        result: data.helperResults?.[localName],
        description: data.helperDescriptions?.[localName],
      };
    },
  };
}

// --- a signature between quotes, as a list -----------------------------------

export interface SignatureRewrite extends DiagnosticFix {
  /** The line of the definition. */
  line: number;
}

function* definitionsIn(
  body: readonly CommandExpressionNode[],
): Generator<CommandExpressionNode> {
  for (const c of body) {
    if (isDef(c) && !isModule(c)) yield c;
    for (const a of c.args)
      if (a.type === NodeType.BlockExpression)
        yield* definitionsIn((a as BlockExpressionNode).body);
  }
}

/** For each signature between quotes, the change that writes it as a list. One
 *  whose parameters may be left out needs their defaults, which are left to
 *  be written. */
export function signatureRewrites(script: string): SignatureRewrite[] {
  const { ast, errors } = parseScript(script);
  const lines = script.split("\n");
  const found: SignatureRewrite[] = [];
  for (const c of definitionsIn(ast.body)) {
    const node = c.args[1];
    if (node?.type !== NodeType.StringLiteral || !node.loc) continue;
    const { start, end } = node.loc;
    if (start.line !== end.line) continue;
    const text = String(node.value);
    let parsed: ReturnType<typeof signatureOf>;
    try {
      parsed = signatureOf(node);
    } catch {
      continue;
    }
    const isHelper = c.args[0]?.type === NodeType.HelperFunctionExpression;
    const items = signatureItems(text);
    const result = resultOf(text);
    if (!parsed || (parsed.returnType && !(isHelper && result))) continue;
    const list = (value: string) =>
      `[${items
        .map((i) => (i.optional ? `${i.written} = ${value}` : i.written))
        .join("  ")}]${parsed.returnType ? ` ${result}` : ""}`;
    const line = lines[start.line - 1];
    const written = (value: string) =>
      line.slice(0, start.col) + list(value) + line.slice(end.col);
    // It has to be read, and as the same: a name may not be one in a list.
    const after = parseScript(
      lines.with(start.line - 1, written("0")).join("\n"),
    );
    const same = [...definitionsIn(after.ast.body)].some((d) => {
      const signature = d.args[1];
      if (
        d.loc?.start.line !== c.loc?.start.line ||
        signature?.type !== NodeType.Signature
      )
        return false;
      const names = (signature as SignatureNode).params.map((p) => p.name);
      return names.join() === items.map((i) => i.name).join();
    });
    if (!same || after.errors.length > errors.length) continue;
    const open = items.some((i) => i.optional);
    found.push({
      title: open
        ? "Write the signature as a list, to add its defaults"
        : "Write the signature as a list",
      line: start.line,
      edits: [
        {
          line: start.line,
          col: start.col,
          endCol: end.col,
          text: list(""),
        },
      ],
    });
  }
  return found;
}

/** The definitions of a module file that no comment describes, itself
 *  included. */
export function undescribedDefinitions(source: string): string[] {
  const lines = source.split("\n");
  const names: string[] = [];
  const visit = (body: readonly CommandExpressionNode[]) => {
    for (const c of body) {
      if (!isDef(c)) continue;
      const name = c.args[isModule(c) ? 1 : 0];
      if (!commentAbove(lines, c))
        names.push(
          name?.type === NodeType.HelperFunctionExpression
            ? `@${(name as HelperFunctionNode).name}`
            : String(name?.value),
        );
      if (isModule(c)) visit(blockOf(c)?.body ?? []);
    }
  };
  visit(parseScript(source).ast.body);
  return names;
}
