import { expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseScript, scriptParser } from "../../../src";
import { readable } from "../../../src/parsers/characters";
import { referenceReader } from "../../../src/parsers/reference";

/** The parser of the reference implementation and the one written here read
 *  every script the same: what differs is a mistake in one of them. */

const root = join(import.meta.dir, "../../../../..");

function* evmlFiles(folder: string): Generator<string> {
  for (const entry of readdirSync(join(root, folder), { withFileTypes: true }))
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    else if (entry.isDirectory()) yield* evmlFiles(`${folder}/${entry.name}`);
    else if (/\.mdx?$/.test(entry.name)) yield `${folder}/${entry.name}`;
}

const conformance = JSON.parse(
  readFileSync(join(root, "docs/evml/conformance.json"), "utf8"),
);
const scripts = new Set<string>(
  [...conformance.runs, ...conformance.parse, ...conformance.syntaxErrors].map(
    (c: string | { source: string }) => (typeof c === "string" ? c : c.source),
  ),
);
for (const folder of ["modules", "apps/evmcrispr-website/src/content", "docs"])
  for (const file of evmlFiles(folder))
    for (const [, script] of readFileSync(join(root, file), "utf8").matchAll(
      /```evml[^\n]*\n([\s\S]*?)```/g,
    ))
      scripts.add(script);
for (const script of [
  'print "\né" 1',
  "print <<<A\n\né\nA 1",
  "print 1_000 1e-3",
  "é\nprint 1\nprint (\nprint 2",
  "if true (\n  print )\n)\nprint 3",
  'print "\\u{110000}"',
])
  scripts.add(script);

const PIECES =
  "( ) [ ] { } :: ::! ! $ @ # \" ' -- -> -!> ?!> !> -?!> -*> $> $*> > > $x _ ... \\ , : e18 0x 1.5 é / mo else if $x! a:1"
    .split(" ")
    .concat([
      " ",
      "\n",
      "\r\n",
      "\t",
      "<<<A\n",
      "\nA",
      "!(\n",
      "\n)",
      "[$a _]",
      "def @f [",
      "def f [\n",
      "] number ",
      "x: number",
      "y!:uint256[2]",
      " = ",
      "--o: (address,bool)[] = ",
      "...r: any",
      "f: helper",
    ]);

function same(script: string): boolean {
  const { text, errors } = readable(script);
  let expected: ReturnType<typeof scriptParser.run>;
  try {
    expected = scriptParser.run(text);
  } catch {
    // An escape that is no character throws, here as there.
    expect(() => parseScript(script)).toThrow();
    return false;
  }
  if (expected.isError) throw new Error(expected.error);
  const read = parseScript(script);
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  const position = (error: string) => error.split(" — ")[0];
  expect({
    script,
    errors: read.errors.map(position),
    body: plain(read.ast.body),
  }).toEqual({
    script,
    errors: [...errors, ...expected.data.errors].map(position),
    body: plain(expected.result.body),
  });
  return !read.errors.length;
}

it("is in use", () => {
  const read = referenceReader(new TextEncoder().encode("print 1\nprint ("));
  expect(read?.([0, 1, 0])).toMatchObject({
    body: [{ name: "print" }],
    stop: [8, 2, 8],
  });
});

it("reads every example of the documentation, and every case, the same", () => {
  let valid = 0;
  for (const script of scripts) if (same(script)) valid++;
  expect(scripts.size).toBeGreaterThan(500);
  expect(valid).toBeGreaterThan(500);
}, 60_000);

it("reads scripts with random mistakes the same", () => {
  const all = [...scripts].filter((s) => s.length < 600);
  let seed = Number(process.env.EVML_FUZZ_SEED ?? 1);
  const random = (below: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return seed % below;
  };
  const end = Date.now() + Number(process.env.EVML_FUZZ_MS ?? 1500);
  while (Date.now() < end) {
    let script = all[random(all.length)];
    for (let n = 1 + random(3); n > 0; n--) {
      const at = random(script.length + 1);
      const piece = random(3) ? PIECES[random(PIECES.length)] : "";
      script =
        script.slice(0, at) +
        piece +
        script.slice(at + (piece ? random(2) : 1));
    }
    same(script);
  }
}, 120_000);

it("a script nested too deeply is an error, not a crash", () => {
  const nested = `print ${"[".repeat(50_000)}1${"]".repeat(50_000)}`;
  expect(() => parseScript(nested)).toThrow(/nested too deeply/);
});
