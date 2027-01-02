import { describe, expect, it } from "bun:test";
import Contracts from "@evmcrispr/module-contracts";
import { type Action, encodeSignatureCall } from "@evmcrispr/sdk";
import { encodeEventTopics, parseAbiItem, toHex } from "viem";
import {
  createEvml,
  Interpreter,
  ModuleRegistry,
  parseScript,
  scriptParser,
} from "../../../src";

/** The rules of EVML version 1 that today's language did not have, each named
 *  after the rule of docs/superpowers/specs/2026-12-30-evml-spec-design.md. */

const ME = "0x1111111111111111111111111111111111111111";
const C = "0x2222222222222222222222222222222222222222";

async function run(source: string, receipts?: unknown[]) {
  const printed: string[] = [];
  const sent: Action[] = [];
  const interpreter = new Interpreter(new ModuleRegistry(), {
    account: ME,
    onOutput: (text) => printed.push(text),
  });
  const planned = await interpreter.interpret(
    source,
    receipts
      ? async (action) => {
          sent.push(action);
          return receipts[sent.length - 1];
        }
      : undefined,
  );
  return { printed, planned, sent };
}
const refuses = (source: string, message: RegExp, receipts?: unknown[]) =>
  expect(run(source, receipts)).rejects.toThrow(message);

const amount = parseAbiItem("event Amount(uint256)");
const receipt = {
  status: "success",
  transactionHash: toHex(1, { size: 32 }),
  logs: [
    {
      address: C,
      topics: encodeEventTopics({ abi: [amount] }),
      data: toHex(42, { size: 32 }),
    },
  ],
};

/** Both scripts prepare the same transaction. */
const same = async (left: string, right: string) => {
  const [a, b] = [await run(left), await run(right)];
  expect(a.planned.length).toBeGreaterThan(0);
  // A smart batch has a random salt, and its steps say their line.
  const plan = ({ planned }: typeof a) =>
    JSON.stringify(planned, (key, value) =>
      key === "line" || key === "salt" || key === "batchId"
        ? undefined
        : typeof value === "bigint"
          ? `${value}n`
          : value,
    );
  expect(plan(a)).toBe(plan(b));
};

describe("what is sent is what was written", () => {
  it("V18a: a call takes as many arguments as its signature", () => {
    expect(() => encodeSignatureCall("f(uint256)", [1n, 2n])).toThrow(
      /expects 1 argument, got 2/,
    );
    expect(() => encodeSignatureCall("f(uint256,uint256)", [1n])).toThrow(
      /expects 2 arguments, got 1/,
    );
    return refuses(`exec ${C} "f(uint256)" 1 2`, /expects 1 argument, got 2/);
  });

  it("V18a: a tuple takes as many values as it has members", () => {
    for (const tuple of [[ME], [ME, 1n, 2n]])
      expect(() =>
        encodeSignatureCall("f((address,uint256))", [tuple]),
      ).toThrow(/tuple of 2 values, got/);
  });

  it("V18a: a tuple with a live value too", () =>
    refuses(
      `batch !(\n  exec ${C} "f() returns (uint256)" -> [$a]\n  exec ${C} "g((address,uint256))" [@me $a 3]\n)`,
      /tuple of 2 values, got 3/,
    ));

  it("V18b: arguments are checked the same in lists and tuples", () => {
    expect(() =>
      encodeSignatureCall("f((uint256,address))", [[ME, ME]]),
    ).toThrow(/must be a number/);
    expect(() => encodeSignatureCall("f(uint256[])", [["0x10"]])).toThrow(
      /must be a number/,
    );
    expect(() => encodeSignatureCall("f(bytes[])", [["abc"]])).toThrow(
      /must be bytes/,
    );
    expect(() => encodeSignatureCall("f(string[])", [[["a"]]])).toThrow(
      /string/,
    );
    expect(() => encodeSignatureCall("f(string[])", [["a", false]])).toThrow(
      /must be a string/,
    );
    expect(encodeSignatureCall("f(uint256[])", [["5", 6n]])).toEndWith("06");
  });

  it("G8: an option is written once", () =>
    refuses("send @me --value 1 --value 2", /--value is given twice/));

  it("V18, V19: the value of a call is cut like its arguments, and is not negative", async () => {
    const { planned } = await run(
      `exec ${C} "f()" --value @num(5 / 2)\nsend ${C} --value @num(7 / 2)`,
    );
    expect(planned.map((a) => (a as { value: bigint }).value)).toEqual([
      2n,
      3n,
    ]);
    await refuses(`exec ${C} "f()" --value -1`, /does not fit uint256/);
    await refuses(`send ${C} --value -1`, /does not fit uint256/);
  });

  it("S6: a definition may assign its own variable more than once", async () => {
    const { printed } = await run(
      'def f "$n: number" (\n  set $a $n\n  set $a @num($a + 1)\n)\nf 1\nprint $a',
    );
    expect(printed).toEqual(["2"]);
  });

  it("X5: a wrong number of arguments is refused before the first line runs", async () => {
    const bump = 'def bump "$n: number" (\n  print $n\n)\nprint first\n';
    for (const line of ["bump", "bump 1 2", "if false (\n  bump\n)"]) {
      const printed: string[] = [];
      const interpreter = new Interpreter(new ModuleRegistry(), {
        account: ME,
        onOutput: (text) => printed.push(text),
      });
      await expect(interpreter.interpret(bump + line)).rejects.toThrow(
        /expects 1 argument/,
      );
      expect(printed).toEqual([]);
    }
  });

  it("S29: a helper given as an argument gets the rest of its own later", async () => {
    const { printed } = await run(
      'def @less "$a: number $b: number -> number" @num($a - $b)\ndef @apply "@f $x: number -> number" @f($x)\nprint @apply(@less(3) 10)',
    );
    expect(printed).toEqual(["7"]);
  });

  it("L1: a number out of limits is refused at once", async () => {
    await refuses("set $x 1e99999999", /out of limits/);
    expect(await codes("set $x 1e99999999")).toEqual([]);
  });

  it("X5: an unknown option is refused by every command", async () => {
    await refuses("set $x 1 --bogus 2", /Unknown option --bogus/);
    await refuses(
      'def go "" (\n  print 1\n)\ngo --bogus 1',
      /not defined: bogus/,
    );
  });

  it("C11: an event capture does not go with a required failure", async () => {
    const line = "send @me --value 1 -> Amount(uint256) [$a]";
    await refuses(`${line} -!> $failed`, /event capture/, [receipt]);
    await refuses(`${line} =!> $failed`, /event capture/, [receipt]);
  });

  it("V12a: a text is never an operator", async () => {
    await refuses(
      'set $o "-"\nprint @num(5 $o 2)',
      /"-" is text, not a number|Invalid arithmetic/,
    );
    await refuses(
      'print @num(5 "+" 2)',
      /"\+" is text, not a number|Invalid arithmetic/,
    );
    await refuses('set $o "=="\nprint @bool(5 $o 5)', /Invalid @bool/);
    expect((await run("print @num(5 - 2)")).printed).toEqual(["3"]);
    expect((await run('print @bool("+" == "+")')).printed).toEqual(["true"]);
  });
});

/** What the only integer a planned call carries is. */
async function sentAmount(value: string, before = ""): Promise<bigint> {
  const { planned } = await run(`${before}\nexec ${C} "f(uint256)" ${value}`);
  return BigInt(`0x${(planned[0] as { data: string }).data.slice(10)}`);
}

describe("whole numbers", () => {
  it("V19: a contract call cuts the decimals of a calculation", async () => {
    expect(await sentAmount("@num($b * 2 / 3)", "set $b 1000")).toBe(666n);
    expect(await sentAmount("@num($b * 2 / 3)", "set $b 1000e6")).toBe(
      666666666n,
    );
    expect(await sentAmount("@num(5 / 2)")).toBe(2n);
    expect(
      await sentAmount("$x", "set $x @num($b * 0.97)\n".replace("$b", "10")),
    ).toBe(9n);
  });

  const written: [string, string?][] = [
    ["2.5"],
    ["123456.78"],
    ["1000000.1"],
    ["@num(2.5)"],
    ['@num("2.5")'],
    ["$x", "set $x 2.5"],
    ["$y", "set $x 2.5\nset $y $x"],
  ];
  for (const [value, before = ""] of written)
    it(`V20: ${before} ${value} needs its unit`, async () => {
      await refuses(
        `${before}\nexec ${C} "f(uint256)" ${value}`,
        /written with decimals.*@token:amount\(<token>/,
      );
    });

  it("V20: also in lists, tuples, options, blocks and definitions", async () => {
    for (const source of [
      `exec ${C} "f(uint256[])" [1 2.5]`,
      `exec ${C} "f((address,uint256))" [@me 2.5]`,
      "send @me --value 2.5",
      `set $x 2.5\nif true (\n  exec ${C} "f(uint256)" $x\n)`,
      `def pay "" (\n  exec ${C} "f(uint256)" 2.5\n)`,
      `set $sig "f(uint256)"\nexec ${C} $sig 2.5`,
      'print @abi.encode("uint256" 2.5)',
    ])
      await refuses(source, /written with decimals/);
  });

  it("V21: destructuring follows the written value at each position", async () => {
    await refuses(
      "set [$x $y] [2.5 4]\nsend @me --value $x",
      /2\.5 is written with decimals/,
    );
    await refuses(
      'set $items [1 ["f(uint256)" @num("2.5")]]\nset [_ [$sig $x]] $items\nexec @me $sig $x',
      /2\.5 is written with decimals/,
    );
    await refuses("set [$x] 2.5\nsend @me --value $x", /written with decimals/);
  });

  it("V21: a list of variables keeps the written decimals of its items", async () => {
    const before = "set $x 2.5\nset $y 4\n";
    await refuses(
      `${before}exec @me "f(uint256[])" [$x $y]`,
      /2\.5 is written with decimals/,
    );
    await refuses(
      `${before}set $items [[$y $x]]\nexec @me "f(uint256[][])" $items`,
      /2\.5 is written with decimals/,
    );
  });

  it("V21: set reads the entire list before reassigning its variables", async () => {
    const swap = "set [$x $y] [2.5 @num(5 / 2)]\nset [$x $y] [$y $x]";
    await refuses(
      `${swap}\nsend @me --value $y`,
      /2\.5 is written with decimals/,
    );
    await same(
      `${swap}\nset $y 4\nexec @me "f(uint256[])" [$x $y]`,
      'exec @me "f(uint256[])" [2 4]',
    );
  });

  it("V21: constructor arguments check decimals in lists of variables", async () => {
    const workspace = createEvml().use(Contracts).workspace();
    for (const args of ["[$x $y]", "$items"]) {
      const diagnostics = await workspace.getFullDiagnostics(
        `load contracts
set $x 2.5
set $y 4
set $items [$x $y]
contracts:deploy 0x6000 --constructor "constructor(uint256,uint256)" --constructor-args ${args} => [$c]`,
      );
      expect(diagnostics).toMatchObject([
        { code: "decimals-without-unit", line: 5, severity: "error" },
      ]);
    }
  });

  it("V21: whole after its unit, a rate, and the last `set` count", async () => {
    expect(await sentAmount("1.5e18")).toBe(1500000000000000000n);
    expect(await sentAmount("0.5h")).toBe(1800n);
    expect(await sentAmount("1000e18/mo")).toBe(385802469135802n);
    expect(await sentAmount("$x", "set $x 2.5\nset $x 3")).toBe(3n);
    expect((await run("print 2.5")).printed).toEqual(["2.5"]);
  });

  it("V18: a text that is not a whole number is refused", () =>
    refuses(`exec ${C} "f(uint256)" "2.5"`, /uint256 takes a whole number/));

  it("X9: a script that breaks a rule sends nothing", async () => {
    const sent: Action[] = [];
    const interpreter = new Interpreter(new ModuleRegistry(), { account: ME });
    for (const second of [
      "send @me --value 2.5",
      'send @me --value "2.5"',
      `exec ${C} "f(uint256)" "2.5"`,
    ]) {
      await expect(
        interpreter.interpret(`send @me --value 1\n${second}`, async (a) => {
          sent.push(a);
        }),
      ).rejects.toThrow(/^Line 2: /);
    }
    expect(sent).toEqual([]);
  });
});

const tree = (source: string) => {
  const { ast, errors } = parseScript(source);
  expect(errors).toEqual([]);
  return JSON.parse(
    JSON.stringify(ast.body, (k, v) => (k === "loc" ? undefined : v)),
  );
};
const syntaxError = (source: string) => parseScript(source).errors.join("\n");

describe("characters and literals", () => {
  it("G4: a comment ends any line", async () => {
    const source = `if true ( # why
  print @num(1 # one
    + 2) # sum
  set [$a $b] [ # list
    "#1" # not a comment inside
    2
  ]
  print $a $b
  # alone
)`;
    expect((await run(source)).printed).toEqual(["3", "#12"]);
    expect(syntaxError("print a#b")).not.toBe("");
    expect((await run("print <<<TXT\n# text\nTXT")).printed).toEqual([
      "# text",
    ]);
  });

  it("G4: a comment leaves the lines after it where they were", () => {
    const { ast } = parseScript("print 1 # é\nprint\u00a0$x");
    expect(ast.body[1].loc).toEqual({
      start: { line: 2, col: 0 },
      end: { line: 2, col: 9 },
    });
  });

  it("G2: a tab and a non-breaking space are blanks", async () => {
    expect((await run("\tprint\t1\u00a0\u00a02")).printed).toEqual(["12"]);
    expect((await run('print "a\tb"')).printed).toEqual(["a\tb"]);
  });

  it("G2a: hidden characters are refused anywhere", () => {
    expect(syntaxError("set $x\u200b 5")).toContain("(1:6): U+200B");
    expect(syntaxError("print 1 # \u202e")).toContain("U+202E");
    expect(syntaxError('print "\u2066"')).toContain("U+2066");
    expect(syntaxError("print 1\rprint 2")).toContain("U+000D");
    expect(syntaxError('print "👩\u200d🚀" # ❤\ufe0f')).toBe("");
    expect(syntaxError("print 👩\u200d🚀")).toContain("U+200D");
    expect(syntaxError("\ufeffprint 1")).toBe("");
    expect(syntaxError('print "\\u{200B}"')).toBe("");
  });

  it("G1: a heredoc opens on a line that ends with \\r\\n", async () => {
    expect((await run("print <<<T\r\na\r\nT")).printed).toEqual(["a"]);
  });

  it("G21, G14: half bytes, and `_` in a value", async () => {
    expect(syntaxError("print 0x123")).toContain("odd number of digits");
    expect(syntaxError("set $x [1 _]")).toContain('"_" skips');
    await refuses("set $a 1\nset $x [$a _]", /"_" skips/);
    expect((await run("set [_ $a] [1 2]\nprint $a")).printed).toEqual(["2"]);
  });

  it("G18: the new numbers are announced before they change", async () => {
    const warned = async (source: string) =>
      (await createEvml().workspace().getFullDiagnostics(source))
        .filter((d) => d.code === "number-form")
        .map((d) => d.severity);
    for (const n of ["1e-3", "1_000", "-1_0.5e18", "1_000e18/mo"])
      expect(await warned(`print ${n}`)).toEqual(["warning"]);
    for (const n of ["0.8.28", "2025-01-01", "1INCH", "1e18", "_"])
      expect(await warned(`print ${n}`)).toEqual([]);
  });
});

describe("else", () => {
  it("X6a: gives the tree of the two-block form", () => {
    expect(tree("if $a (\n  print 1\n) else (\n  print 2\n)")).toEqual(
      tree("if $a (\n  print 1\n) (\n  print 2\n)"),
    );
    expect(
      tree(
        "if $a (\n print 1\n) else if $b (\n print 2\n) else if $c (\n print 3\n) else (\n print 4\n)",
      ),
    ).toEqual(
      tree(
        "if $a (\n print 1\n) (\n if $b (\n print 2\n) (\n if $c (\n print 3\n) (\n print 4\n)\n)\n)",
      ),
    );
  });

  it("X6a: runs the branch that holds", async () => {
    const source = (n: number) =>
      `set $n ${n}\nif @bool($n == 1) (\n  print one\n) else if @bool($n == 2) (\n  print two\n) else (\n  print other\n)`;
    for (const [n, said] of [
      [1, "one"],
      [2, "two"],
      [3, "other"],
    ] as const)
      expect((await run(source(n))).printed).toEqual([said]);
  });

  it("X6a: says where a misplaced `else` goes", () => {
    const A = "(\n  print 1\n)";
    expect(syntaxError(`if true ${A}\nelse ${A}`)).toContain(
      "closes the block",
    );
    expect(syntaxError(`batch ${A} else ${A}`)).toContain("belongs to an `if`");
    expect(syntaxError(`if true ${A} else ${A} else ${A}`)).toContain(
      "after `else`",
    );
    expect(syntaxError(`if true ${A} else 1`)).toContain("after `else`");
    expect(tree("print else")).toHaveLength(1);
  });
});

const codes = async (source: string) =>
  (await createEvml().workspace().getFullDiagnostics(source))
    .filter((d) => d.source === "semantic")
    .map((d) => `${d.severity} ${d.code}`);
const smart = (body: string) => `batch !(\n${body}\n)`;
const CALL = `exec ${C} "f() returns (uint256)"`;

describe("live names", () => {
  it("T9, T10: `$x!` is captured, used, and readable until the smart block ends", async () => {
    const source = smart(
      `  if true (\n    ${CALL} -> [$a!]\n    set $b! @calc!($a! * 2)\n  )\n  exec ${C} "g(uint256,uint256)" $a! $b!`,
    );
    expect(await codes(source)).toEqual([]);
    const { planned } = await run(source);
    expect((planned[0] as any).plan.steps).toHaveLength(3); // the call, the snapshot of $b!, the call
    expect(await codes(`${source}\nprint $a!`)).toEqual(["error live-context"]);
  });

  it("T5, T9: the form without `!` still works, and warns", async () => {
    const source = smart(
      `  ${CALL} -> [$a]\n  set $b @calc!($a * 2)\n  exec ${C} "g(uint256)" $b`,
    );
    expect(await codes(source)).toEqual([
      "warning live-name",
      "warning live-name",
    ]);
    expect((await run(source)).planned).toHaveLength(1);
  });

  it("T4: `$x` and `$x!` are one name", async () => {
    await refuses(
      smart(`  ${CALL} -> [$a!]\n  exec ${C} "g(uint256)" $a`),
      /\$a was assigned as \$a!/,
    );
    await refuses(
      `set $a 1\n${smart(`  ${CALL} -> [$a!]`)}`,
      /\$a and \$a! are one variable/,
    );
  });

  it("T5, T7: `$x!` takes a known value, and needs a smart block", async () => {
    expect(
      await codes(smart(`  set $a! 5\n  exec ${C} "g(uint256)" $a!`)),
    ).toEqual([]);
    await refuses("set $a! 5", /only in a smart block/);
    await refuses(`batch (\n  set $a! 5\n)`, /only in a smart block/);
    await refuses(smart(`  exec ${C} "g(uint256)" $a!`), /is not assigned/);
  });

  it("T9: other captures bind known variables", () => {
    expect(syntaxError(`exec ${C} "f()" -> Amount(uint256) [$a!]`)).toContain(
      "$a! is not live here",
    );
    expect(syntaxError(`exec ${C} "f()" -!> $a!`)).toContain("not live here");
  });

  it("T13: a live branch does not assign outer variables", async () => {
    const branch = (line: string) =>
      smart(`  if @bool!(${C}::!{ok()(bool)} == true) (\n    ${line}\n  )`);
    await refuses(`set $a 1\n${branch("set $a 2")}`, /assigned outside this/);
    expect(await codes(`set $a 1\n${branch("set $b 2")}`)).toEqual([]);
  });
});

it("X3: two definitions of a name in one block are refused before anything runs", async () => {
  const two = `def f "" (\n  print 1\n)\ndef f "" (\n  print 2\n)`;
  for (const source of [
    `send @me\n${two}`,
    `send @me\ndef g "" (\n${two}\n)`,
    `send @me\ndef @h "$a: number" $a\ndef @h "$a: number" 2`,
  ]) {
    let sent = 0;
    const interpreter = new Interpreter(new ModuleRegistry(), { account: ME });
    const running = interpreter.interpret(source, async () => {
      sent++;
      return undefined as never;
    });
    await expect(running).rejects.toThrow(/is already defined in this block/);
    expect(sent).toBe(0);
  }
  const inner = `def g "" (\n  def f "" (\n    print 2\n  )\n  f\n)`;
  expect(
    (await run(`def f "" (\n  print 1\n)\n${inner}\ng\nf`)).printed,
  ).toEqual(["2", "1"]);
});

describe("definitions and choices in a smart block", () => {
  const OK = `${C}::!{ok()(bool)}`;
  const f = (body: string, call: string) =>
    `def f "" (\n${body}\n  exec ${C} "z()"\n)\n${smart(call)}`;

  it("M9a: `def return` does not depend on a live condition of its definition", async () => {
    await refuses(
      f(`  if ${OK} (\n    def return\n  )`, "  f"),
      /def return cannot depend on a condition decided on-chain/,
    );
    // A live condition around the call is not of the definition.
    const { planned } = await run(
      f("  def return", `  if ${OK} (\n    f\n  )\n  exec ${C} "y()"`),
    );
    expect(planned).toHaveLength(1);
  });

  it("S24: a parameter of `def @name!` is live only if it is marked", async () => {
    const share = `def @share! "$n!: number $rate: number -> number" @calc!($n! * $rate // 100)`;
    const N = `${C}::!{n()(uint256)}`;
    const use = (args: string) =>
      `${share}\n${smart(`  exec ${C} "g(uint256)" @share!(${args})`)}`;
    expect((await run(use(`${N} 5`))).planned).toHaveLength(1);
    expect((await run(use("7 5"))).planned).toHaveLength(1);
    await refuses(use(`${N} ${N}`), /gets a live value as \$rate/);
    await refuses(
      `${share}\n${smart(`  set $r! ${N}\n  exec ${C} "g(uint256)" @share!(1 $r!)`)}`,
      /gets a live value as \$rate/,
    );
    // An item of a live list, too.
    expect(
      await codes(
        `def @big! "$x: number -> bool" @bool!($x > 3)\nassert @any!(${C}::!{l()(uint256[])} @big!)`,
      ),
    ).toContain("error live-parameter");
  });

  it("M11: a known side of a choice takes the sign of the other", async () => {
    const call = (value: string) => smart(`  exec ${C} "g(int256)" ${value}`);
    const N = `${C}::!{pnl()(int256)}`;
    for (const value of [
      `@ifElse!(${OK} ? ${N} : 0)`,
      `@ifElse!(${OK} ? 3 : ${N})`,
      `@orElse!(${N} 0)`,
    ])
      expect((await run(call(value))).planned).toHaveLength(1);
    await refuses(
      call(`@ifElse!(${OK} ? ${N} : ${C}::!{n()(uint256)})`),
      /cannot mix signed and unsigned/,
    );
  });
});

describe("scopes", () => {
  it("S6: a `set` that would be hidden is refused", async () => {
    await refuses(`loop $i of [1 2] (\n  set $i 5\n)`, /variable of this loop/);
    await refuses(`def f "$n: number" (\n  set $n 5\n)\nf 1`, /a parameter of/);
    expect(
      (await run(`loop $i of [1 2] (\n  set $j $i\n)\nprint $j`)).printed,
    ).toEqual(["2"]);
  });

  it("S5: a definition of a module keeps what it sets, in any block", async () => {
    const source = `def module m (
  def f "$n: number" (
    if true (
      set $n @num($n + 1)
      set $kept $n
    )
    print $kept
  )
)
set $kept 1
m:f 5
print $kept`;
    expect((await run(source)).printed).toEqual(["6", "1"]);
  });
});

describe("definitions", () => {
  it("S25: an option is `$o` in the body", async () => {
    const source = `def f "[--o: number]" (\n  print $o\n)\nf --o 5`;
    expect((await run(source)).printed).toEqual(["5"]);
    expect(await codes(source)).toEqual([]);
  });

  it("S28: a signature is read whole", async () => {
    for (const signature of ["$a: number junk", "$a $a", "$a, $b"])
      expect(await codes(`def f "${signature}" (\n  print 1\n)`)).toEqual([
        "warning def-signature",
      ]);
    for (const signature of [
      "",
      "$a: number [$b: address] ...$c: any",
      "$a!: number [--o: bool]",
      "$a: (uint256,address)[] @f",
    ])
      expect(await codes(`def f "${signature}" (\n  print 1\n)`)).toEqual([]);
    for (const signature of ["$a: number @f -> bool", "bool"])
      expect(await codes(`def @f "${signature}" true`)).toEqual([]);
  });

  it("S27: the arguments have the types of the signature", async () => {
    const source = `def @id "$n: number -> number" $n\nprint @id(hello)`;
    expect(await codes(source)).toEqual(["warning def-argument-type"]);
  });

  const echo = (type: string, value: string, body = "$x") =>
    `def @f "$x: ${type} -> ${type}" ${body}\nprint @f(${value})`;

  it("S27a: an EVM type takes what a call to a contract takes", async () => {
    for (const [type, value] of [
      ["uint256", "-1"],
      ["uint8", "300"],
      ["int8", "-129"],
      ["uint256[]", "[1 -2]"],
      ["uint8[2]", "[1]"],
      ["(address,uint8)", "[@me 300]"],
      ["bytes4", "0x123456"],
      ["uint256", "@me"],
      ["uint256", "true"],
    ])
      await refuses(
        echo(type, value),
        new RegExp(
          `<x> is not a value for ${type.replace(/[()[\]]/g, "\\$&")}`,
        ),
      );
    await refuses(echo("uint8", "255", "@num($x + 1)"), /the result of @f/);
    await refuses(`def p "[--o: uint8]" (\n print $o\n)\np --o 300`, /--o is/);
    await refuses(`def p "...$x: uint8" (\n print $x\n)\np 1 300`, /<x> is/);
    for (const [type, value, printed] of [
      ["uint8", "255", "255"],
      ["int8", "-128", "-128"],
      ["uint256", "@num(5 / 2)", "2"],
      ["int256", "@num(0 - 5 / 2)", "-2"],
      ["uint256", '"5"', "5"],
    ])
      expect((await run(echo(type, value))).printed).toEqual([printed]);
  });

  it("S27a, V20: a number written with decimals is refused before it starts", async () => {
    const found = ["error decimals-without-unit"];
    expect(await codes('send @me --value "0.5"')).toEqual(found);
    expect(await codes('set $x "2.5"\nsend @me --value $x')).toEqual(found);
    expect(await codes(`exec ${C} "f(uint256[])" ["2.5"]`)).toEqual(found);
    expect(await codes(`exec ${C} "f(string)" "2.5"`)).toEqual([]);
    expect(await codes('send @me --value "25"')).toEqual([]);
    expect(await codes(echo("uint256", "2.5"))).toEqual(found);
    expect(await codes(echo("uint256", "1.5e18"))).toEqual([]);
    expect(await codes(echo("number", "2.5"))).toEqual([]);
    expect(await codes(`def @f "uint256" 2.5`)).toEqual(found);
    expect(
      await codes(`def p "[--o: uint8]" (\n print $o\n)\np --o 2.5`),
    ).toEqual(found);
    expect(
      await codes(
        `def module m (\n  def @f "$x: uint256 -> uint256" $x\n)\nset $a 2.5\nprint @m:f($a)`,
      ),
    ).toEqual(found);
  });

  it("S27a: a live value is checked when it runs, if it may not fit", async () => {
    const size = async (declared: string, given: string) =>
      JSON.stringify(
        (
          await run(
            `def p "$x!: ${declared}" (\n exec ${C} "f(${declared})" $x!\n)\nbatch !(\n p ${C}::!{g()(${given})}\n)`,
          )
        ).planned,
        (_, v) => (typeof v === "bigint" ? `${v}` : v),
      ).length;
    expect(await size("uint8", "uint256")).toBeGreaterThan(
      await size("uint256", "uint256"),
    );
    await expect(size("uint256", "address")).rejects.toThrow(
      /address, expected uint256/,
    );
    const onchain = (type: string, value: string) =>
      run(
        `def @f! "$x!: ${type} -> ${type}" $x!\nbatch !(\n  exec ${C} "f(uint256)" @f!(${value})\n)`,
      );
    await expect(onchain("uint8", "300")).rejects.toThrow(/<x> is not a value/);
    await expect(onchain("uint8", `${C}::!{g()(address)}`)).rejects.toThrow(
      /not a value for uint8: it is address/,
    );
    await onchain("uint8", `${C}::!{g()(uint256)}`);
  });

  it("S23: a definition does not see its caller's variables", async () => {
    const source = `def show "" (\n  print $n\n)\ndef pay "$n: number" (\n  show\n)\npay 5`;
    expect(await codes(source)).toEqual(["warning caller-variable"]);
    expect((await run(source)).printed).toEqual(["5"]);
    expect(await codes(`def show "" (\n  print $n\n)\nset $n 5\nshow`)).toEqual(
      [],
    );
  });

  it("S26: arguments are read in the caller's scope", async () => {
    const source = `set $x 10\ndef @second "$x: number $y: number -> number" $y\nprint @second(1 $x)`;
    expect(await codes(source)).toEqual(["warning caller-scope"]);
    expect(
      await codes(source.replace("@second(1 $x)", "@second($x $x)")),
    ).toEqual([]);
  });

  it("S26: and, for a signature written as a list, not with its parameters", async () => {
    const source = `set $x 10
def @second [x: number  y: number = $x] number $y
def @apply [f: helper  y: number] number @num(@f(1) + $y)
def @f [n: number] number @num($n * 2)
def @g [n: number] number @num($n * 100)
def show [x: number  y: number  --o: number = 0] (
  print $y " " $o
)
print @second(1 $x) " " @second(1) " " @apply(@g @f(3))
show 1 $x --o $x`;
    expect(await codes(source)).toEqual([]);
    expect((await run(source)).printed).toEqual(["10 10 106", "10 10"]);
  });

  it("S25: an option that is not given does not exist", async () => {
    const source = `set $o 10\ndef f "[--o: number]" (\n  print $o\n)\nf`;
    expect(await codes(source)).toEqual(["warning caller-scope"]);
  });
});

describe("captured values, and limits", () => {
  it("C10: a captured number is a number", async () => {
    const source = `exec ${C} "f()" -> Amount(uint256) [$n]\nif @bool($n > 0) (\n  print @num($n + 1)\n)`;
    expect((await run(source, [receipt])).printed).toEqual(["43"]);
  });

  it("L3: `loop $x of` has a limit", () =>
    refuses("loop $i of @arr(0 10001) (\n  set $j $i\n)", /10,000/));
});

describe("on-chain definitions of a module", () => {
  const K = "0x3333333333333333333333333333333333333333";
  const live = `${K}::!{reg()(address)}`;
  const module = (...defs: string[]) =>
    `def module access (\n  ${defs.join("\n  ")}\n)\n`;
  const send = (value: string) =>
    `batch !(\n  exec ${C} "a(uint256)" ${value}\n)`;
  const double = 'def @double! "$x!: number -> number" @calc!($x! * 2)';
  const read = `${K}::!{n()(uint256)}`;
  it("S24: compiles as the same definition of the script does", async () => {
    const owner =
      'def @owner! "$target!: address -> address" $target!::{owner()(address)}';
    const pair =
      'def @next! "$target!: address -> address" $target!::{pending()(address,uint48)}[$ _]';
    const use = (name: string, target: string) =>
      `batch !(\n  exec ${C} "a(address)" ${name}(${target})\n)`;
    for (const target of [K, live]) {
      await same(
        module(owner) + use("@access:owner!", target),
        `${owner}\n${use("@owner!", target)}`,
      );
      await same(
        module(pair) + use("@access:next!", target),
        `${pair}\n${use("@next!", target)}`,
      );
    }
    await refuses(
      module(owner.replaceAll("$target!", "$target")) +
        use("@access:owner!", live),
      /declare it as \$target!/,
    );
  });

  it("works in an assertion and in a command of the module", async () => {
    const owner =
      'def @owner! "$t!: address -> address" $t!::{owner()(address)}';
    const check = (name: string) =>
      `batch (\n  assert [${name}(${K}) == ${C}]\n  exec ${C} "a()"\n)`;
    await same(
      module(owner) + check("@access:owner!"),
      `${owner}\n${check("@owner!")}`,
    );
    await same(
      `${module(owner, `def go "" (\n${check("@owner!")}\n)`)}access:go`,
      `${owner}\n${check("@owner!")}`,
    );
  });

  it("calls its siblings, whatever the script calls its own", async () => {
    const quad = 'def @quad! "$x!: number -> number" @double!(@double!($x!))';
    const other = 'def @double! "$x!: number -> number" @calc!($x! + 7)';
    await same(
      `${other}\n${module(double, quad)}${send(`@access:quad!(${read})`)}`,
      send(`@calc!(${read} * 2 * 2)`),
    );
    // The argument is the caller's, so its names are too.
    await same(
      `${other}\n${module(double)}${send(`@access:double!(@double!(${read}))`)}`,
      send(`@calc!((${read} + 7) * 2)`),
    );
    // A sibling that is not on-chain gives a value known now.
    await same(
      module(
        'def @rate "number" 3',
        'def @rated! "$x!: number -> number" @calc!($x! * @rate())',
      ) + send(`@access:rated!(${read})`),
      send(`@calc!(${read} * 3)`),
    );
  });

  it("does not leak, recurse, or read a setting", async () => {
    await refuses(
      module(double) + send(`@double!(${read})`),
      /@double!|double/,
    );
    await refuses(
      module(
        'def @a! "$x!: number -> number" @b!($x!)',
        'def @b! "$x!: number -> number" @a!($x!)',
      ) + send(`@access:a!(${read})`),
      /in terms of itself/,
    );
    await refuses(
      module('def @a! "$x!: number -> number" @calc!($x! + $std:tokenlist)') +
        send(`@access:a!(${read})`),
      /cannot be read from module "access"/,
    );
  });
});

describe("a script that is wrong", () => {
  it("is not read twice at every level", () => {
    for (const piece of ["[a: ", "@f(a: ", "[a ", "[a:$x::f(", "$x::f(a:"])
      for (const parser of [parseScript, (s: string) => scriptParser.run(s)]) {
        const start = performance.now();
        parser(`print ${piece.repeat(40)}`);
        parser(`def @f [a: number = ${piece.repeat(40)}`);
        expect(performance.now() - start).toBeLessThan(2000);
      }
  });
});

describe("a signature as a list", () => {
  const prints = async (source: string, ...lines: string[]) =>
    expect((await run(source)).printed).toEqual(lines);
  const wrong = (source: string, message: RegExp) =>
    expect(parseScript(source).errors.join("\n")).toMatch(message);

  it("G11: a name and its value may have a space between them", async () => {
    const [spaced, touching] = ["[a: 1  b: $x]", "[a:1 b:$x]"].map((list) =>
      JSON.stringify(
        parseScript(`set $l ${list}`).ast.body[0].args[1].elements,
        (key, value) => (key === "loc" ? undefined : value),
      ),
    );
    expect(spaced).toBe(touching);
    const words = parseScript("print a: 1").ast.body[0];
    expect((words as { args: unknown[] }).args).toHaveLength(2);
    await prints(
      'def @f "$a: number -> number" @num($a + 1)\nprint @f(a: 2)',
      "3",
    );
  });

  it("X4: takes and gives what is declared", async () => {
    await prints(
      `def @share [
  amount: number        # the total
  percent: number = 10  # from 0 to 100
] number @num($amount * $percent / 100)
print @share(200)
print @share(200 50)
print @share(200 percent: 5)`,
      "20",
      "100",
      "10",
    );
    await prints("def @fee [] number 30\nprint @fee()", "30");
    await prints("def @f [x: number] @num($x + 1)\nprint @f(1)", "2");
    await prints(
      `def @g [x: number] number @num($x * 3)
def @twice [f: helper  x: number] number @f(@f($x))
print @twice(@g 2)`,
      "18",
    );
    await prints(
      `def pay [to: address  --fee: uint256 = 7  ...notes: string] (
  print $fee " " @num(1)
)
pay @me a b
pay @me --fee 3`,
      "7 1",
      "3 1",
    );
  });

  it("S30: a default has the names of the definition", async () => {
    const f = "set $x 1\ndef @f [y: number = $x] number $y\n";
    await prints(`${f}set $x 2\nprint @f()`, "2");
    await prints(`${f}def @g [x: number] number @f()\nprint @g(5)`, "1");
    await refuses(
      "def @f [x: number  y: number = $x] number $y\nprint @f(1)",
      /\$x (is )?not defined/,
    );
    await prints(
      `def module m (
  def @a [x: number = @b()] number $x
  def @b [] number 9
)
print @m:a()`,
      "9",
    );
  });

  it("S30: a default is of the declared type", async () => {
    const f = (item: string) => `def @f [${item}] number 1\nprint @f()`;
    await refuses(f("x: uint8 = 300"), /<x> is not a value for uint8/);
    await refuses(f("x: address = 5"), /<x> is not a value for address/);
    await refuses(f("x: number = a"), /<x> must be a number/);
    await refuses(f("x: uint8 = 2.5"), /2.5 is written with decimals/);
  });

  it("S27: every type is checked", async () => {
    const f = "def @f [x: number  to: address = @me] number $x\n";
    await refuses(`${f}print @f(true)`, /<x> must be a number/);
    await refuses(`${f}print @f(1 2)`, /<to> is not a value for address/);
    await refuses(
      'def @f [] number "a"\nprint @f()',
      /the result of @f must be a number/,
    );
  });

  it("G30: says what is wrong with one", async () => {
    wrong("def f [--fee: number] (\n)", /an option has a value for when/);
    wrong("def f [x number] (\n)", /a parameter with its type/);
    wrong("def f [x: ] (\n)", /after the `:` comes a type/);
    wrong("def f [f: helper = 1] (\n)", /write f: helper/);
    wrong("def f [...x: number = 1] (\n)", /is an empty list/);
    wrong("def f [--fee!: number = 1] (\n)", /takes no live value/);
    await refuses("def @f [x: number  x: number] number 1", /declared twice/);
    await refuses(
      "def @f [x: number = 1  y: number] number 1",
      /required parameters must come before/,
    );
    await refuses(
      "def f [x: number] number (\n  print 1\n)",
      /gives no result/,
    );
  });

  it("is on-chain what it is in a text", async () => {
    const send = (value: string) =>
      `batch !(\n  exec ${C} "f(uint256)" ${value}\n)`;
    const read = `${C}::!{n()(uint256)}`;
    const f =
      "def @f! [x!: uint256  by: uint256 = 3] uint256 @calc!($x! * $by)\n";
    await same(f + send(`@f!(${read})`), send(`@calc!(${read} * 3)`));
    await same(f + send(`@f!(${read} by: 4)`), send(`@calc!(${read} * 4)`));
    await same(
      `def module m (
  def @rate [] number 3
  def @f! [x!: uint256  by: uint256 = @rate()] uint256 @calc!($x! * $by)
)
${send(`@m:f!(${read})`)}`,
      send(`@calc!(${read} * 3)`),
    );
  });
});

describe("what is written beside a definition", () => {
  it("S26: is not read with its parameters", async () => {
    const f = 'def @f "$x: number $y: number -> number" @num($x + $y)\n';
    const { printed } = await run(
      `${f}print @f(1 10) " " @f(1 2) " " @num(@f(1 5) + @f(2 5))
def module m (
  def @f "$x: number $y: number -> number" @num($x + $y)
)
print @m:f(1 10) " " @m:f(1 2)`,
    );
    expect(printed).toEqual(["11 3 13", "11 3"]);
  });
});
