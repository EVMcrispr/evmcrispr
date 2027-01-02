import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const CODEGEN = resolve(import.meta.dir, "../../scripts/codegen.ts");

function generate(files: Record<string, string>): {
  said: string;
  out?: string;
} {
  const dir = mkdtempSync(join(tmpdir(), "codegen-evml-"));
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "@evmcrispr/module-own" }),
  );
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  const run = Bun.spawnSync(["bun", CODEGEN], { cwd: dir });
  return run.exitCode === 0
    ? {
        said: "",
        out: readFileSync(join(dir, "src/_generated.ts"), "utf-8"),
      }
    : { said: run.stderr.toString() };
}

const GIVE = `def module own (
  # Give $what to $who.
  # Once.
  def give [
    what!: uint256        # how much
    to who: address       # who gets it
    --memo: string = hi   # said with it
  ] (
    exec $who "give(uint256)" $what!
  )
)
`;
const OWNER = `def module own (
  # The owner.
  def @owner! [c!: address  # the contract
  ] address $c!::{owner()(address)}
)
`;

describe("commands and helpers in EVML", () => {
  it("are said in the generated file as the others", () => {
    const { out, said } = generate({
      "src/commands/give.evml": GIVE,
      "src/commands/take.ts": 'defineCommand({ description: "Take." })',
      "src/helpers/owner.evml": OWNER,
    });
    expect(said).toBe("");
    expect(out).toContain(
      'description: "Give `what` to `who`. Once.", argDefs: [{"name":"what","type":"number","runtime":true,"description":"how much"},{"name":"to","type":"keyword","description":"Keyword `to`"},{"name":"who","type":"address","description":"who gets it"}], optDefs: [{"name":"memo","type":"string","description":"said with it"}]',
    );
    expect(out).toContain(
      '"take": { load: () => import("./commands/take"), description: "Take." }',
    );
    expect(out).toMatch(
      /"owner": \{ .*returnType: "address".*evml: true, batchable: false \}/,
    );
    expect(out).toMatch(/"owner!": \{ .*evml: true, onchain: true \}/);
  });

  const wrong: [string, Record<string, string>, string][] = [
    [
      "is written in both languages",
      { "src/commands/give.evml": GIVE, "src/commands/give.ts": "" },
      "it is both .ts and .evml",
    ],
    [
      "is of another module",
      { "src/commands/give.evml": GIVE.replace("module own", "module other") },
      'it says module "other" in the module "own"',
    ],
    [
      "has another name than its file",
      { "src/commands/gift.evml": GIVE },
      "it may define only gift",
    ],
    [
      "does not parse",
      { "src/commands/give.evml": GIVE.replace("] (", "] ((") },
      "give.evml",
    ],
    [
      "has no description",
      { "src/helpers/owner.evml": OWNER.replace("  # The owner.\n", "") },
      "write above it a comment",
    ],
    [
      "has a parameter without one",
      { "src/commands/give.evml": GIVE.replace("# how much", "") },
      "give.evml:4: write a comment beside what",
    ],
    [
      "names what is no parameter",
      { "src/commands/give.evml": GIVE.replace("$who.", "$whom.") },
      "give.evml:2: $whom is not a parameter of give",
    ],
    [
      "has a type that does not exist",
      { "src/commands/give.evml": GIVE.replace("uint256 ", "uint257 ") },
      'there is no type "uint257"',
    ],
    [
      "defines another inside",
      {
        "src/commands/give.evml": GIVE.replace(
          "    exec",
          "    def @f [] number 1\n    exec",
        ),
      },
      "a definition goes in a file of its own",
    ],
  ];
  for (const [title, files, message] of wrong)
    it(`stops when one ${title}`, () => {
      expect(generate(files).said).toContain(message);
    });
});
