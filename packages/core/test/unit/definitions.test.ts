import { describe, expect, it } from "bun:test";
import {
  EvmlWorkspace,
  ModuleRegistry,
  parseScript,
  signatureRewrites,
  undescribedDefinitions,
} from "../../src";

const workspace = () => new EvmlWorkspace(new ModuleRegistry());

/** The cards over the first `word` of a line of the script. */
async function hover(script: string, line: number, word: string) {
  const col = script.split("\n")[line - 1].indexOf(word);
  expect(col).toBeGreaterThanOrEqual(0);
  const info = await workspace().getHoverInfo(script, { line, col: col + 1 });
  return info?.contents.join("\n") ?? "";
}

async function suggested(script: string) {
  const lines = script.split("\n");
  return workspace().getCompletions(script, {
    line: lines.length,
    col: lines[lines.length - 1].length,
  });
}

const MODULE = `# Ownership of a contract.
def module access (
  # Who owns it.
  def @owner! [
    target!: address  # the contract to ask
  ] address $target!::{owner()(address)}

  # Accept it.
  # It was offered to you first.
  def accept [
    target: address           # what you will own
    amount: uint256 = 10
    --to: address = @me       # who gets it
  ] (
    exec $target "acceptOwnership()"
  )

  # A note, and not a description.

  def other [] (
    print 1
  )
)
`;

describe("what the comments say of a definition", () => {
  it("is in its card, with its parameters and its module", async () => {
    const script = `${MODULE}access:accept @me`;
    const card = await hover(script, script.split("\n").length, "accept");
    expect(card).toContain(
      "access:accept target: address [amount: uint256 = 10] [--to: address = @me]",
    );
    expect(card).toContain("Accept it\\.  \nIt was offered to you first\\.");
    expect(card).toContain("- `target` what you will own");
    expect(card).toContain("- `--to` who gets it");
    expect(card).toContain("From the module `access`");
  });

  it("is not a comment that a blank line separates", async () => {
    const script = `${MODULE}access:other`;
    const card = await hover(script, script.split("\n").length, "other");
    expect(card).toContain("access:other");
    expect(card).not.toContain("note");
  });

  it("is shown where it is defined and by its bare name", async () => {
    const script =
      "# Twice.\ndef @double [x: uint256] uint256 @num($x * 2)\nprint @double(2)";
    for (const line of [2, 3]) {
      const card = await hover(script, line, "@double");
      expect(card).toContain("@double(x: uint256) → uint256");
      expect(card).toContain("Twice");
      expect(card).not.toContain("From the module");
    }
    expect(await hover("def go [] (\n  print 1\n)", 1, "go")).toContain("go");
  });

  it("is plain text: neither a link nor a format", async () => {
    const script =
      "# [x](http://a.com) www.a.com *b* `c` <d> e@f.com\ndef go [x: any # *y*\n] (\n)\ngo $x";
    for (const word of ["go", "$x"]) {
      const card = await hover(script, 5, word);
      const text = card
        .replace(/```[\s\S]*?```/, "")
        .replace(/(?<!\\)`[^`\\]*`/g, "");
      expect(text).not.toMatch(/https?:\/\/|www\.|e@f/);
      expect(text).not.toMatch(/(?<!\\)[[\]()<]/);
      expect(text).toContain("\\*");
    }
  });

  it("has a default that stays code, whatever is in it", async () => {
    const script =
      'def go [x: string = "a`` ![i](http://a.com) `[l](http://b.com)"] (\n)\ngo $x';
    const card = await hover(script, 3, "$x");
    expect(card).toContain(
      '``` x: string = "a`` ![i](http://a.com) `[l](http://b.com)" ``` of `go`',
    );
    // In the card of the command it is one line of a block of code.
    const [first, line, last] = (await hover(script, 3, "go")).split("\n");
    expect([first, last]).toEqual(["```", "```"]);
    expect(line).toContain("http://a.com");
  });

  it("is beside its suggestion, and only its first line", async () => {
    const items = await suggested(`${MODULE}\n# Go.\ndef go [] (\n)\n`);
    const of = (label: string) => items.find((i) => i.label === label);
    expect(of("access:accept")?.documentation).toBe("Accept it.");
    expect(of("go")?.documentation).toBe("Go.");
    const helpers = await suggested(
      "# Twice.\ndef @double [x: uint256] uint256 $x\nprint ",
    );
    expect(helpers.find((i) => i.label === "@double")?.detail).toBe(
      "→ uint256  Twice.",
    );
  });

  it("does not change what is read", () => {
    const bare = MODULE.replace(/ *#.*$/gm, "");
    const shape = (script: string) =>
      JSON.stringify(parseScript(script).ast.body, (key, value) =>
        key === "loc" ? undefined : value,
      );
    expect(shape(MODULE)).toBe(shape(bare));
  });

  it("is missed when a module is published", () => {
    expect(undescribedDefinitions(MODULE)).toEqual(["other"]);
    expect(
      undescribedDefinitions("def module a (\n  def @b [] number 1\n)"),
    ).toEqual(["a", "@b"]);
  });
});

describe("`@x` from `def @x!`", () => {
  const DEFINED = `# Twice as much.
def @double! [
  x!: number  # how much
] number @calc!($x! * 2)
`;

  it("has what the comments say", async () => {
    const card = await hover(`${DEFINED}print @double(1)`, 5, "@double");
    expect(card).toContain("Twice as much");
    expect(card).toContain("@double(x: number)");
  });

  it("is suggested, and only if it is what the name stands for", async () => {
    const labels = async (script: string) =>
      (await suggested(script)).map((item) => item.label);
    expect(await labels(`${DEFINED}print `)).toContain("@double");
    const calc = await labels("def @calc! [x!: number] number $x!\nprint ");
    expect(calc.filter((label) => label === "@calc")).toHaveLength(1);
  });
});

describe("the type of a parameter", () => {
  it("is suggested after its name", async () => {
    for (const script of [
      "def @f [x: ",
      "def @f [x!:",
      "def @f [\n  x: uint256[] # a [list\n  y: a",
      "def f [--to: ",
    ])
      expect((await suggested(script)).map((i) => i.label)).toContain(
        "uint256",
      );
    for (const script of [
      "print [x: ",
      "def @f [x: number] ",
      "def @f [x: number = ",
    ])
      expect((await suggested(script)).map((i) => i.label)).not.toContain(
        "uint256",
      );
  });
});

describe("a signature between quotes, written as a list", () => {
  const rewritten = (script: string) =>
    signatureRewrites(script).map(({ edits: [edit] }) => edit.text);

  it("has the same parameters", () => {
    for (const [quoted, list] of [
      [
        'def @f "$a!: number $b:uint256[] -> number" $a!',
        "[a!: number  b: uint256[]] number",
      ],
      ['def @f "address" @me', "[] address"],
      ['def @f "$a: number" $a', "[a: number]"],
      [
        'def f "$a ...$b: (address,uint8)" (\n)',
        "[a: any  ...b: (address,uint8)]",
      ],
      ['def f "" (\n)', "[]"],
      ['def @f "@g $x: number -> bool" @g($x)', "[g: helper  x: number] bool"],
    ]) {
      expect(rewritten(quoted)).toEqual([list]);
      const { errors } = parseScript(quoted.replace(/".*?"/, list));
      expect(errors).toEqual([]);
    }
  });

  it("leaves the defaults to be written", () => {
    const [rewrite] = signatureRewrites(
      'def module m (\n  def f "$a: number [$b: number] [--c: bool]" (\n  )\n)',
    );
    expect(rewrite.line).toBe(2);
    expect(rewrite.title).toContain("defaults");
    expect(rewrite.edits[0].text).toBe(
      "[a: number  b: number =   --c: bool = ]",
    );
  });

  it("is not offered when it would not be read", () => {
    expect(rewritten('def @f "$a_b: number -> number" $a_b')).toEqual([]);
    expect(rewritten("def @f [a: number] number $a")).toEqual([]);
    expect(rewritten('print "$a: number"')).toEqual([]);
  });
});

describe("the title of the box of a command", () => {
  const diagnose = async (script: string) =>
    (await workspace().getFullDiagnostics(script)).filter(
      (d) => d.code === "unknown-name-in-title",
    );

  it("names the parameters without their mark where there are no values", async () => {
    const card = await hover(
      "# Give $contract to $newOwner.\ndef give [contract: address newOwner!: address] (\n)\ngive",
      4,
      "give",
    );
    expect(card).toContain("Give contract to newOwner");
  });

  it("warns of a name that is no parameter, where it is written", async () => {
    const script =
      "#\n# Give $to to $oldOwner and $you.\n# See $other.\ndef give [to: address] (\n  print $to\n)";
    expect(await diagnose(script)).toMatchObject([
      { line: 2, col: 14, endCol: 23, severity: "warning" },
      { line: 2, col: 28, endCol: 32, severity: "warning" },
    ]);
    expect(
      await diagnose(
        "def module m (\n  # Pay $x.\n  def pay [n: number] (\n    print $n\n  )\n)",
      ),
    ).toMatchObject([{ line: 2, col: 8 }]);
  });

  it("reads a helper as what it is given, where there are no values", async () => {
    const card = await hover(
      "# @ifElse($on ? Approve : Revoke) $who by @str($n).\ndef give [who: address  on: bool  n: number] (\n)\ngive",
      4,
      "give",
    );
    expect(card).toContain("Approve or Revoke who by n");
  });

  it("warns of a helper that it cannot use, where it is written", async () => {
    const found = async (title: string) =>
      (
        await workspace().getFullDiagnostics(
          `def @own [x: number] number $x\n# ${title}\n# More @me().\ndef f [n: number] (\n  print $n\n)`,
        )
      ).filter((d) => d.code === "helper-in-title");
    expect(await found("Pay @ipfs($n) now")).toMatchObject([
      { line: 2, col: 6, endCol: 15, severity: "warning" },
    ]);
    for (const wrong of ["@num($n (2)", "@num!($n)", "@str(@me())"])
      expect(await found(`Pay ${wrong}`)).toHaveLength(
        wrong === "@num($n (2)" ? 0 : 1,
      );
    expect(await found("Pay @str($n) @own($n) @other:x($n) a@me.b")).toEqual(
      [],
    );
  });

  it("does not warn of a comment above anything else", async () => {
    expect(
      await diagnose(
        "# Uses $x\nset $y 1\n# Of $z\ndef @f [a: number] number $a",
      ),
    ).toEqual([]);
  });
});

describe("the token of an amount", () => {
  it("is suggested after a number, and only the addresses there are", async () => {
    const labels = async (script: string) =>
      (await suggested(script)).map((i) => i.label);
    expect(await labels("def pay [n: uint256 ")).toEqual(["of"]);
    expect(await labels("def pay [n: number o")).toEqual(["of"]);
    expect(await labels("def pay [who: address ")).not.toContain("of");
    expect(
      await labels("def pay [t!: address  m: number  n: uint256 of $"),
    ).toEqual(["$t!"]);
    const script =
      "def pay [\n  n: uint256 of \n  t: address\n  l: address[]\n] (\n)";
    const items = await workspace().getCompletions(script, {
      line: 2,
      col: 16,
    });
    expect(items.map((i) => i.label)).toEqual(["$t"]);
  });
});
