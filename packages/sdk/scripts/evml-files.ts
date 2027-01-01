/**
 * Reads the commands and helpers of a module that are written in EVML
 * (`src/commands/<name>.evml`, `src/helpers/<name>.evml`): what codegen and
 * the documentation say of them comes from here.
 *
 * It needs the parser, which is in `packages/core`.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type {
  ArgDef,
  CommandExpressionNode,
  HelperFunctionNode,
  Node,
  OptDef,
} from "../src";
import { NodeType, signatureOf, unknownType } from "../src";

const CORE = join(import.meta.dir, "../../core/src");

export type Kind = "commands" | "helpers";

export interface FieldMeta {
  name: string;
  type: string | string[];
  optional?: boolean;
  rest?: boolean;
  fractional?: boolean;
  runtime?: boolean;
  description?: string;
}

export interface EvmlMeta {
  /** As a script calls it: `owner`, `owner!`, `accept-ownership`. */
  name: string;
  description: string;
  argDefs: FieldMeta[];
  optDefs: FieldMeta[];
  returnType?: string | string[];
  /** It reads the chain while the script is read. */
  reads: boolean;
}

export interface EvmlFile {
  source: string;
  /** One, or the two faces of a helper: `owner` and `owner!`. */
  definitions: EvmlMeta[];
}

/** The names of the files of a folder, whatever they are written in. Two of
 *  one name are an error. */
export function namesIn(dir: string): { name: string; evml: boolean }[] {
  if (!existsSync(dir)) return [];
  const names = new Map<string, boolean>();
  for (const file of readdirSync(dir).sort()) {
    const [, name, ext] = /^([^_].*)\.(ts|evml)$/.exec(file) ?? [];
    if (!name) continue;
    if (names.has(name))
      throw new Error(`${join(dir, name)}: it is both .ts and .evml`);
    names.set(name, ext === "evml");
  }
  return [...names]
    .map(([name, evml]) => ({ name, evml }))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** The name scripts load a module by. */
function moduleOf(srcDir: string): string {
  const root = resolve(srcDir, "..");
  const { name } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  return String(name ?? basename(root)).replace(/^(.*\/)?(module-)?/, "");
}

function* nodesIn(value: unknown): Generator<Node & Record<string, any>> {
  if (!value || typeof value !== "object") return;
  if ("type" in value && typeof value.type === "string") yield value as Node;
  for (const inner of Object.values(value)) yield* nodesIn(inner);
}

const field = (def: ArgDef | OptDef, description?: string): FieldMeta => ({
  name: def.name,
  type: def.type,
  ...("optional" in def && def.optional ? { optional: true } : {}),
  ...("rest" in def && def.rest ? { rest: true } : {}),
  // A `number` may have decimals; an `uint256` may not.
  ...(def.type === "number" && !/int/.test(def.abiType?.type ?? "")
    ? { fractional: true }
    : {}),
  ...((def as ArgDef).live ? { runtime: true } : {}),
  ...(description ? { description } : {}),
});

export async function readEvmlFile(
  srcDir: string,
  kind: Kind,
  name: string,
): Promise<EvmlFile> {
  const path = join(srcDir, kind, `${name}.evml`);
  const fail = (line: number | undefined, message: string): never => {
    throw new Error(`${path}${line ? `:${line}` : ""}: ${message}`);
  };
  const { parseScript } = await import(join(CORE, "parsers/script.ts"));
  const { commentAbove, namedIn, strangersIn } = await import(
    join(CORE, "comments.ts")
  );
  const { synthesizeModuleData } = await import(join(CORE, "definitions.ts"));

  const source = readFileSync(path, "utf8");
  const lines = source.split("\n");
  const { ast, errors } = parseScript(source);
  if (errors.length) fail(undefined, errors.join("\n"));

  const [node, more] = ast.body as CommandExpressionNode[];
  const [word, moduleName, block] = node?.args ?? [];
  if (
    more ||
    node?.name !== "def" ||
    word?.type !== NodeType.Bareword ||
    word.value !== "module" ||
    block?.type !== NodeType.BlockExpression
  )
    fail(node?.loc?.start.line, "a file is one `def module <name> ( ... )`");
  const module = moduleOf(srcDir);
  if (moduleName.value !== module)
    fail(
      node.loc?.start.line,
      `it says module "${moduleName.value}" in the module "${module}"`,
    );

  const isHelper = kind === "helpers";
  const wanted = isHelper ? [name, `${name}!`] : [name];
  const body = (block as unknown as { body: CommandExpressionNode[] }).body;
  const data = synthesizeModuleData(body, lines, () => true);
  const definitions = body.map((def): EvmlMeta => {
    const line = def.loc?.start.line;
    const [nameNode, signatureNode, value] = def.args;
    const helper = nameNode?.type === NodeType.HelperFunctionExpression;
    const called = String(
      helper ? (nameNode as HelperFunctionNode).name : nameNode?.value,
    );
    if (def.name !== "def" || helper !== isHelper || !wanted.includes(called))
      fail(
        line,
        `it may define only ${wanted.map((n) => (isHelper ? `@${n}` : n)).join(" and ")}`,
      );
    if (signatureNode?.type !== NodeType.Signature || !value)
      fail(line, "write the signature as a list: `[x: number]`");
    const signature = signatureOf(signatureNode);
    const unknown = unknownType(signatureNode, () => false);
    if (unknown) fail(line, unknown);
    if (!signature || (isHelper && !signature.returnType))
      return fail(line, "a helper says the type of its result");
    const synthetic = isHelper
      ? {
          description: data.helperDescriptions[called],
          argDefs: data.helperArgDefs[called],
          optDefs: [],
        }
      : (data.commands[called] as any);
    if (!synthetic?.description)
      fail(line, "write above it a comment that describes it");
    const fields = [...signature.params, ...signature.opts];
    const [stranger] = strangersIn(
      lines,
      def,
      fields.map((p) => p.name),
    );
    if (stranger)
      fail(stranger.line, `$${stranger.name} is not a parameter of ${called}`);
    const described = (
      defs: (ArgDef | OptDef)[],
      texts: { name: string; description?: string }[],
    ) =>
      defs.map((p) => {
        const text =
          p.type === "keyword"
            ? `Keyword \`${p.name}\``
            : texts.find((t) => t.name === p.name)?.description;
        if (!text) fail(line, `write a comment beside ${p.name}`);
        return field(p, text);
      });
    for (const inner of nodesIn(value))
      if (inner.name === "def" && inner.args?.[0]?.value !== "return")
        fail(inner.loc?.start.line, "a definition goes in a file of its own");
    return {
      name: called,
      // The first line is the title of its box, where a parameter is its
      // value: here it is its name.
      description: namedIn(
        commentAbove(lines, def) as string,
        fields.map((p) => p.name),
      )
        .map((part: string | { name: string }) =>
          typeof part === "string" ? part : `\`${part.name}\``,
        )
        .join("")
        .replace(/\s*\n\s*/g, " "),
      argDefs: described(signature.params, synthetic.argDefs),
      optDefs: described(signature.opts, synthetic.optDefs),
      returnType: signature.returnType,
      reads:
        isHelper &&
        [...nodesIn(value)].some((n) => n.type === NodeType.CallExpression),
    };
  });
  if (new Set(definitions.map((d) => d.name)).size !== definitions.length)
    fail(undefined, "it defines the same name twice");
  if (!definitions.length) fail(undefined, `it does not define ${name}`);
  return { source, definitions };
}
