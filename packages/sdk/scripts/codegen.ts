#!/usr/bin/env bun
/**
 * Code-generation script for EVMcrispr modules.
 *
 * Scans `src/commands/` and `src/helpers/` in the current working directory
 * and generates `src/_generated.ts` with typed, static import maps.
 *
 * Usage: bun codegen.ts [srcDir]
 *   srcDir defaults to ./src
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type EvmlFile,
  type EvmlMeta,
  type Kind,
  namesIn,
  readEvmlFile,
} from "./evml-files";

const srcDir = process.argv[2] || "./src";
const commandsDir = join(srcDir, "commands");
const helpersDir = join(srcDir, "helpers");
const eventsDir = join(srcDir, "events");

function getNames(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".ts") && !f.startsWith("_"))
    .map((f) => f.replace(/\.ts$/, ""))
    .sort();
}

/** Reads what a module has written in EVML, by name. */
async function readEvml(kind: Kind): Promise<Map<string, EvmlFile>> {
  const files = new Map<string, EvmlFile>();
  for (const { name, evml } of namesIn(join(srcDir, kind)))
    if (evml) files.set(name, await readEvmlFile(srcDir, kind, name));
  return files;
}

interface ArgDefMeta {
  name: string;
  type: string | string[];
  optional?: boolean;
  rest?: boolean;
  namedOnly?: boolean;
  fractional?: boolean;
  description?: string;
}

interface HelperMeta {
  /** The declared `name:` — the base registration key. May differ from
   *  the filename. NEVER ends in `!`: the on-chain face of a helper is
   *  registered as `"name!"` automatically when a `compile` face is
   *  detected. */
  name: string | null;
  returnType: string | string[] | null;
  hasArgs: boolean;
  argDefs: ArgDefMeta[];
  description: string | null;
  /** Appended to `description` on the `"name!"` entry only. */
  compileDescription: string | null;
  experimental: boolean;
  /** Whether the config declares a `run` (off-chain) face. */
  hasRun: boolean;
  /** Whether the config declares a `compile` (on-chain) face. */
  hasCompile: boolean;
  /** Whether the config declares `batchable: false` (recorded as registry
   *  metadata so the analyzer needs no dynamic import). */
  batchableFalse: boolean;
  /** Whether the config declares `switchesChain: true`. */
  switchesChain: boolean;
  /** Whether the config declares `countsOwnArgs: true`. */
  countsOwnArgs: boolean;
  /** Whether its two forms give different answers (`facesDiffer`). */
  facesDiffer: boolean;
}

/**
 * Read a string-literal property out of source text, honouring the quote
 * style and escapes. A naive `["']([^"']+)["']` regex stops at the first
 * apostrophe or nested quote, which silently truncated descriptions in the
 * generated registry while the docs (which scan properly) showed them whole.
 * Template literals are read too, so a description may contain either quote.
 */
function extractStringProp(text: string, prop: string): string | null {
  const match = new RegExp(`\\b${prop}\\s*:\\s*`).exec(text);
  if (!match) return null;
  let i = match.index + match[0].length;
  while (i < text.length && /\s/.test(text[i])) i++;
  const quote = text[i];
  if (quote !== '"' && quote !== "'" && quote !== "`") return null;
  i++;
  let result = "";
  while (i < text.length && text[i] !== quote) {
    if (text[i] === "\\") {
      const escaped = text[i + 1];
      result +=
        escaped === "n" ? "\n" : escaped === "t" ? "\t" : (escaped ?? "");
      i += 2;
      continue;
    }
    result += text[i];
    i++;
  }
  if (i >= text.length) return null;
  // Prettier wraps long literals across lines; collapse to one line so the
  // registry carries the same single-paragraph string the docs render.
  return result.replace(/\s+/g, " ").trim();
}

/** Parse a type value from source: either `"string"` or `["string", "array"]`. */
function parseTypeValue(text: string, prop: string): string | string[] | null {
  const singleRe = new RegExp(`${prop}:\\s*["']([^"']+)["']`);
  const singleMatch = text.match(singleRe);
  if (singleMatch) return singleMatch[1];

  const arrayRe = new RegExp(`${prop}:\\s*\\[([^\\]]+)\\]`);
  const arrayMatch = text.match(arrayRe);
  if (arrayMatch) {
    return arrayMatch[1]
      .split(",")
      .map((s) => s.trim().replace(/^["']|["']$/g, ""))
      .filter(Boolean);
  }
  return null;
}

/** Extract the bracket-balanced content of `<prop>: [ ... ]` from source text. */
function extractArrayBlock(content: string, prop: string): string | null {
  const start = content.search(new RegExp(`${prop}:\\s*\\[`));
  if (start === -1) return null;
  const openIdx = content.indexOf("[", start);
  let depth = 1;
  let i = openIdx + 1;
  while (i < content.length && depth > 0) {
    if (content[i] === "[") depth++;
    else if (content[i] === "]") depth--;
    i++;
  }
  if (depth !== 0) return null;
  return content.slice(openIdx + 1, i - 1);
}

function extractArgsBlock(content: string): string | null {
  return extractArrayBlock(content, "args");
}

/** Whether the config object has a top-level `experimental: true`, ignoring
 *  occurrences inside the `args`/`opts` arrays (an experimental *option* must
 *  not mark the whole command experimental). */
function hasTopLevelExperimental(content: string): boolean {
  let stripped = content;
  for (const prop of ["args", "opts"]) {
    const block = extractArrayBlock(stripped, prop);
    if (block) stripped = stripped.replace(block, "");
  }
  return /\bexperimental:\s*true/.test(stripped);
}

function extractArgDefs(content: string): ArgDefMeta[] {
  const argsContent = extractArgsBlock(content);
  if (!argsContent?.trim()) return [];

  const result: ArgDefMeta[] = [];
  const objRegex = /\{([^}]+)\}/g;
  let m: RegExpExecArray | null;
  while ((m = objRegex.exec(argsContent)) !== null) {
    const obj = m[1];
    const nameMatch = obj.match(/name:\s*["']([^"']+)["']/);
    const typeVal = parseTypeValue(obj, "type");
    if (!nameMatch || !typeVal) continue;

    const arg: ArgDefMeta = { name: nameMatch[1], type: typeVal };
    if (/optional:\s*true/.test(obj)) arg.optional = true;
    if (/rest:\s*true/.test(obj)) arg.rest = true;
    if (/namedOnly:\s*true/.test(obj)) arg.namedOnly = true;
    if (/fractional:\s*true/.test(obj)) arg.fractional = true;
    const argDesc = extractStringProp(obj, "description");
    if (argDesc) arg.description = argDesc;
    result.push(arg);
  }

  return result;
}

/** Face detection reads the source text, so a commented-out face would
 *  register a helper that does not exist: `@abi.encodePacked` carries a
 *  `// compile: ...` design note and was published as having an on-chain
 *  face, appearing in completions and docs and then failing at dispatch.
 *  Only whole-line comments and block comments are removed, so a `//`
 *  inside a string literal is left alone. */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

function extractHelperMeta(dir: string, name: string): HelperMeta {
  const filePath = join(dir, `${name}.ts`);
  if (!existsSync(filePath))
    return {
      name: null,
      returnType: null,
      hasArgs: false,
      argDefs: [],
      description: null,
      compileDescription: null,
      experimental: false,
      hasRun: true,
      hasCompile: false,
      batchableFalse: false,
      switchesChain: false,
      countsOwnArgs: false,
      facesDiffer: false,
    };
  const raw = readFileSync(filePath, "utf-8");
  // Anchor extraction at the define call: `name:`/`description:` matches
  // above it belong to unrelated constants (e.g. a `{ name: "Ether" }`
  // native-currency fallback) and must not become the registration key.
  const defineIdx = raw.search(/\bdefine\w*Helper\s*[<(]/);
  const content = defineIdx === -1 ? raw : raw.slice(defineIdx);
  const returnType = parseTypeValue(content, "returnType");
  const description = extractStringProp(content, "description");
  const argDefs = extractArgDefs(content);
  const hasArgs = argDefs.length > 0;
  // The declared name and face detection, ignoring the args array (arg
  // names and descriptions must not shadow the config's own fields).
  const argsBlock = extractArgsBlock(content);
  const topLevel = argsBlock ? content.replace(argsBlock, "") : content;
  const nameMatch = topLevel.match(/name:\s*["']([^"']+)["']/);
  // `(?<!\.)` keeps method calls in face bodies (e.g. `client.run(...)`)
  // from registering as face declarations.
  const faces = stripComments(topLevel);
  // One declared read, or one value, is both faces.
  const isRead = /^define(Read|Value)Helper\b/.test(content);
  const hasRun = isRead || /(?<!\.)\brun\s*[:(]/.test(faces);
  const hasCompile = isRead || /(?<!\.)\bcompile\s*[:(]/.test(faces);
  return {
    name: nameMatch?.[1] ?? null,
    returnType,
    hasArgs,
    argDefs,
    description,
    compileDescription: extractStringProp(topLevel, "compileDescription"),
    experimental: hasTopLevelExperimental(content),
    hasRun,
    hasCompile,
    batchableFalse: /\bbatchable:\s*false/.test(topLevel),
    switchesChain: /\bswitchesChain:\s*true/.test(topLevel),
    countsOwnArgs: /\bcountsOwnArgs:\s*true/.test(topLevel),
    facesDiffer: /\bfacesDiffer:/.test(topLevel),
  };
}

function extractCommandMeta(
  dir: string,
  name: string,
): { description: string | null; experimental: boolean } {
  const filePath = join(dir, `${name}.ts`);
  if (!existsSync(filePath)) return { description: null, experimental: false };
  const raw = readFileSync(filePath, "utf-8");
  // Same anchoring as extractHelperMeta: skip constants above the define.
  const defineIdx = raw.search(/\bdefine\w*Command\s*[<(]/);
  const content = defineIdx === -1 ? raw : raw.slice(defineIdx);
  return {
    description: extractStringProp(content, "description"),
    experimental: hasTopLevelExperimental(content),
  };
}

let evmlCommands = new Map<string, EvmlFile>();
let evmlHelpers = new Map<string, EvmlFile>();
try {
  evmlCommands = await readEvml("commands");
  evmlHelpers = await readEvml("helpers");
} catch (error) {
  console.error(`codegen: ${(error as Error).message}`);
  process.exit(1);
}
const commandNames = [...getNames(commandsDir), ...evmlCommands.keys()].sort();
const helperNames = [...getNames(helpersDir), ...evmlHelpers.keys()].sort();
const eventNames = getNames(eventsDir);
const hasConfigs = existsSync(join(srcDir, "configs.ts"));
const hasChains = existsSync(join(srcDir, "chains.ts"));

const lines: string[] = [
  "// WARNING: this file is auto-generated by codegen. Do not edit.",
];

const imports: string[] = [];
if (commandNames.length > 0) imports.push("CommandImportMap");
if (helperNames.length > 0) imports.push("HelperImportMap");
if (eventNames.length > 0) imports.push("EventImportMap");

if (imports.length > 0) {
  lines.push(`import type { ${imports.join(", ")} } from "@evmcrispr/sdk";`);
}
const makers = [
  ...(evmlCommands.size > 0 ? ["evmlCommand"] : []),
  ...(evmlHelpers.size > 0 ? ["evmlHelper"] : []),
];
if (makers.length > 0)
  lines.push(`import { ${makers.join(", ")} } from "@evmcrispr/sdk";`);

/** What is written in EVML, before the maps that name it. */
let made = 0;
const make = (maker: string, fields: Record<string, unknown>): string => {
  const constant = `evml${made++}`;
  lines.push(`const ${constant} = ${maker}(${literal(fields)});`);
  return `load: async () => ({ default: ${constant} })`;
};

/** An object as it is written in the file, without what it does not say. */
const literal = (fields: Record<string, unknown>): string =>
  `{ ${Object.entries(fields)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}: ${JSON.stringify(value)}`)
    .join(", ")} }`;

lines.push("");

const evmlCommandEntries = new Map<string, string>();
for (const [name, { source, definitions }] of evmlCommands) {
  const [{ description, argDefs, optDefs }] = definitions;
  const load = make("evmlCommand", { source, description, argDefs, optDefs });
  evmlCommandEntries.set(
    name,
    `  ${JSON.stringify(name)}: { ${load}, description: ${JSON.stringify(description)} },`,
  );
}

const evmlHelperEntries = new Map<string, string[]>();
for (const [name, { source, definitions }] of evmlHelpers) {
  const live = definitions.find((d) => d.name === `${name}!`);
  // `def @x!` gives `@x` too.
  const plain = definitions.find((d) => d.name === name) ?? live;
  if (!plain) continue;
  const { description, argDefs, reads } = plain;
  const alone = reads ? { batchable: false } : {};
  const load = make("evmlHelper", {
    name,
    source,
    description,
    argDefs,
    ...alone,
  });
  const entry = (key: string, of: EvmlMeta, more: object) =>
    `  ${JSON.stringify(key)}: { ${load}, ${literal({
      returnType: of.returnType,
      hasArgs: of.argDefs.length > 0,
      argDefs: of.argDefs.map(({ runtime: _, ...def }) => def),
      description: of.description,
      evml: true,
      ...more,
    }).slice(2)},`;
  evmlHelperEntries.set(name, [
    entry(name, plain, alone),
    ...(live ? [entry(`${name}!`, live, { onchain: true })] : []),
  ]);
}
if (made) lines.push("");

if (commandNames.length > 0) {
  lines.push("export const commands: CommandImportMap = {");
  for (const name of commandNames) {
    const evml = evmlCommandEntries.get(name);
    if (evml) {
      lines.push(evml);
      continue;
    }
    const meta = extractCommandMeta(commandsDir, name);
    const parts: string[] = [`load: () => import("./commands/${name}")`];
    if (meta.description)
      parts.push(`description: ${JSON.stringify(meta.description)}`);
    if (meta.experimental) parts.push("experimental: true");
    lines.push(`  ${JSON.stringify(name)}: { ${parts.join(", ")} },`);
  }
  lines.push("};");
} else {
  lines.push("export const commands = {};");
}

lines.push("");

if (helperNames.length > 0) {
  lines.push("export const helpers: HelperImportMap = {");
  for (const name of helperNames) {
    const evml = evmlHelperEntries.get(name);
    if (evml) {
      lines.push(...evml);
      continue;
    }
    const meta = extractHelperMeta(helpersDir, name);
    const parts: string[] = [];
    if (meta.returnType)
      parts.push(`returnType: ${JSON.stringify(meta.returnType)}`);
    parts.push(`hasArgs: ${meta.hasArgs}`);
    if (meta.argDefs.length > 0) {
      const defsStr = meta.argDefs
        .map((a) => {
          const props: string[] = [
            `name: ${JSON.stringify(a.name)}`,
            `type: ${JSON.stringify(a.type)}`,
          ];
          if (a.optional) props.push("optional: true");
          if (a.rest) props.push("rest: true");
          if (a.namedOnly) props.push("namedOnly: true");
          if (a.fractional) props.push("fractional: true");
          if (a.description)
            props.push(`description: ${JSON.stringify(a.description)}`);
          return `{ ${props.join(", ")} }`;
        })
        .join(", ");
      parts.push(`argDefs: [${defsStr}]`);
    }
    if (meta.experimental) parts.push("experimental: true");
    // One helper file emits up to two registry keys sharing one loader:
    // `"name"` for the off-chain `run` face and `"name!"` for the
    // on-chain `compile` face. The declared name itself never carries
    // the `!` — that suffix is the on-chain-face addressing convention.
    //
    // The two keys share one `description` (what the helper means) and the
    // `!` key alone appends `compileDescription`, so hovering `@name` never
    // shows on-chain-only caveats and hovering `@name!` shows exactly the
    // ones that apply.
    const descProp = (extra?: string | null): string[] => {
      if (!meta.description) return [];
      const text = extra ? `${meta.description} ${extra}` : meta.description;
      return [`description: ${JSON.stringify(text)}`];
    };
    const key = meta.name ?? name;
    if (key.endsWith("!")) {
      console.error(
        `codegen: helper ${name}.ts declares name ${JSON.stringify(key)} — ` +
          "helper names never include the trailing `!`; declare the bare " +
          "name and put the on-chain body in the `compile` face instead",
      );
      process.exit(1);
    }
    const load = `load: () => import("./helpers/${name}")`;
    if (meta.hasRun || !meta.hasCompile) {
      const runParts = [...parts, ...descProp()];
      if (meta.batchableFalse) runParts.push("batchable: false");
      if (meta.switchesChain) runParts.push("switchesChain: true");
      lines.push(
        `  ${JSON.stringify(key)}: { ${load}, ${runParts.join(", ")} },`,
      );
    }
    if (meta.hasCompile) {
      const compileParts = [...parts, ...descProp(meta.compileDescription)];
      if (meta.switchesChain) compileParts.push("switchesChain: true");
      if (meta.countsOwnArgs) compileParts.push("countsOwnArgs: true");
      if (meta.facesDiffer) compileParts.push("facesDiffer: true");
      lines.push(
        `  ${JSON.stringify(`${key}!`)}: { ${load}, ${compileParts.join(", ")}, onchain: true },`,
      );
    }
  }
  lines.push("};");
} else {
  lines.push("export const helpers = {};");
}

lines.push("");

if (hasConfigs) {
  lines.push('export { configs } from "./configs";');
} else {
  // Untyped on purpose: packages without configs may not depend on the sdk.
  lines.push("export const configs = [];");
}

lines.push("");

if (hasChains) {
  lines.push('export { chains } from "./chains";');
} else {
  lines.push("export const chains = [];");
}

lines.push("");

if (eventNames.length > 0) {
  lines.push("export const events: EventImportMap = {");
  for (const name of eventNames) {
    const content = stripComments(
      readFileSync(join(eventsDir, `${name}.ts`), "utf-8"),
    );
    const event = extractStringProp(content, "event");
    if (!event) {
      console.error(
        `codegen: event ${name}.ts needs \`event: "event Name(...)"\` as one string literal`,
      );
      process.exit(1);
    }
    const parts = [
      `load: () => import("./events/${name}")`,
      `event: ${JSON.stringify(event)}`,
    ];
    const description = extractStringProp(content, "description");
    if (description) parts.push(`description: ${JSON.stringify(description)}`);
    lines.push(`  ${JSON.stringify(name)}: { ${parts.join(", ")} },`);
  }
  lines.push("};");
} else {
  lines.push("export const events = {};");
}

lines.push("");

// Module-level experimental flag, read from the module's package.json.
let moduleExperimental = false;
const pkgPath = join(srcDir, "..", "package.json");
if (existsSync(pkgPath)) {
  try {
    moduleExperimental =
      JSON.parse(readFileSync(pkgPath, "utf-8")).experimental === true;
  } catch {
    /* unreadable package.json — treat as stable */
  }
}
lines.push(`export const experimental = ${moduleExperimental};`);

lines.push(""); // trailing newline

const outPath = join(srcDir, "_generated.ts");
const content = lines.join("\n");

// Only write if content actually changed to avoid unnecessary filesystem events
// that trigger turbo watch / bun build --watch cascades.
if (!existsSync(outPath) || readFileSync(outPath, "utf-8") !== content) {
  writeFileSync(outPath, content);
  console.log(`codegen: wrote ${outPath}`);
} else {
  console.log(`codegen: ${outPath} up to date`);
}
