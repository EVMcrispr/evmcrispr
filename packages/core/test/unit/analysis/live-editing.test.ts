import { describe, expect, it } from "bun:test";
import type { ParseDiagnostic } from "../../../src";
import { EvmlWorkspace, ModuleRegistry } from "../../../src";

const C = "0x2222222222222222222222222222222222222222";
const N = `${C}::!{n()(uint256)}`;

const workspace = () => new EvmlWorkspace(new ModuleRegistry());

/** The suggestions at `|`: those with a `!`, and the variables. */
async function offered(marked: string) {
  const at = marked.indexOf("|");
  const before = marked.slice(0, at).split("\n");
  const items = await workspace().getCompletions(marked.replace("|", ""), {
    line: before.length,
    col: before[before.length - 1].length,
  });
  const labels = items.map(({ label }) => label);
  return {
    variables: labels.filter((l) => l.startsWith("$")).sort(),
    helpers: labels.some((l) => l.startsWith("@") && l.endsWith("!")),
  };
}

const smart = (line: string) =>
  `set $known 1\nbatch !(\n  set $x! ${N}\n  ${line}\n)`;

describe("what is live is suggested only where it can be read", () => {
  for (const line of [
    `exec ${C} "f(uint256)" |`,
    `exec ${C} "f(uint256)" $|`,
    `exec ${C} "f(uint256)" @calc!($x! + |`,
    `exec ${C} "f(uint256)" @ifElse!($x! > 1 ? |`,
    `exec ${C} "f(uint256)" ${C}::!{g(uint256)(uint256) |`,
    `exec ${C} "f(uint256)" $x!::{g(uint256)(uint256) |`,
    `exec ${C} "f()" --value |`,
    `set $y! |`,
    `assert |`,
    `if @bool!(|) (\n    exec ${C} "f()"\n  )`,
    `if @bool!($x! > 1) (\n    exec ${C} "f(uint256)" |\n  )`,
  ])
    it(`offers $x! and @calc! in a smart batch: ${line.split("\n").join(" ")}`, async () => {
      const { variables, helpers } = await offered(smart(line));
      expect(variables).toContain("$x!");
      expect(variables).not.toContain("$x");
      expect(helpers).toBe(true);
    });

  for (const [why, script] of [
    ["a helper that runs before", smart(`exec ${C} "f(uint256)" @num(|)`)],
    ["one inside an on-chain one", smart(`set $y! @calc!(@num(|) + 1)`)],
    [
      "a call that runs before",
      smart(`exec ${C} "f(uint256)" ${C}::{g(uint256)(uint256) |}`),
    ],
    ["a field that is fixed", smart(`print |`)],
    ["the name of what is assigned", smart(`set |`)],
    ["after the smart batch", `${smart(`exec ${C} "f()"`)}\nprint |`],
    ["an ordinary batch", `batch (\n  exec ${C} "f(uint256)" |\n)`],
    ["the script itself", `exec ${C} "f(uint256)" |`],
    ["a variable of the script", `set $y |`],
    [
      "an ordinary definition",
      `def f "$n: number" (\n  exec ${C} "f(uint256)" |\n)`,
    ],
    ["an ordinary helper", `def @f "$n: number -> number" @num(|)`],
  ])
    it(`offers neither in ${why}`, async () => {
      const { variables, helpers } = await offered(script);
      expect(variables.filter((v) => v.endsWith("!"))).toEqual([]);
      expect(variables).not.toContain("$x");
      expect(helpers).toBe(false);
    });

  it("offers the marked parameters of a definition", async () => {
    for (const script of [
      `def @share! "$n!: number $rate: number -> number" @calc!(|`,
      `def @share! "$n!: number $rate: number -> number" |`,
      `def pay "$n!: number $rate: number" (\n  exec ${C} "f(uint256)" |\n)`,
    ]) {
      const { variables, helpers } = await offered(script);
      expect(variables.filter((v) => v.endsWith("!"))).toEqual(["$n!"]);
      expect(helpers).toBe(true);
    }
  });

  it("offers a live value for a marked parameter only", async () => {
    const pay = `def pay "$n!: number $rate: number" (\n  exec ${C} "f(uint256)" $n!\n)\n`;
    expect((await offered(pay + smart("pay |"))).variables).toContain("$x!");
    expect((await offered(pay + smart("pay 1 |"))).variables).not.toContain(
      "$x!",
    );
  });

  it("offers on-chain helpers in an assertion, wherever it is", async () => {
    expect(await offered("assert |")).toEqual({ variables: [], helpers: true });
    expect(
      (await offered("batch (\n  assert [@calc!(|) == 1]\n)")).helpers,
    ).toBe(true);
    expect((await offered("assert [@num(|) == 1]")).helpers).toBe(false);
  });
});

const fixed = (script: string, { fix }: ParseDiagnostic) => {
  const lines = script.split("\n");
  for (const { line, col, endCol, text } of [...(fix?.edits ?? [])].sort(
    (a, b) => b.col - a.col,
  ))
    lines[line - 1] =
      lines[line - 1].slice(0, col) + text + lines[line - 1].slice(endCol);
  return lines.join("\n");
};

/** Applies the first fix, and gives what is left to say. */
async function apply(script: string) {
  const ws = workspace();
  const found = (await ws.getFullDiagnostics(script)).filter((d) => d.fix);
  const text = found.length ? fixed(script, found[0]) : script;
  const left = (await ws.getFullDiagnostics(text)).map((d) => d.code);
  return { titles: found.map((d) => d.fix?.title), text, left };
}

describe("a missing ! can be added", () => {
  it("to a live variable and wherever it is used", async () => {
    const { titles, text, left } = await apply(
      `batch !(\n  set $x ${N}\n  exec ${C} "f(uint256,uint256)" $x @calc!($x + 1)\n)`,
    );
    expect(titles[0]).toBe("Write $x! in its 3 places");
    expect(text).toBe(
      `batch !(\n  set $x! ${N}\n  exec ${C} "f(uint256,uint256)" $x! @calc!($x! + 1)\n)`,
    );
    expect(left).toEqual([]);
  });

  it("to a use that lacks it", async () => {
    const { titles, left } = await apply(smart(`exec ${C} "f(uint256)" $x`));
    expect(titles).toEqual(["Write $x!"]);
    expect(left).toEqual([]);
  });

  it("to the address of a call, where it is the only one", async () => {
    for (const call of ["$x::!{n()(uint256)}", "$x::{n()(uint256)}"]) {
      const { titles, text, left } = await apply(
        smart(`exec ${C} "f(uint256)" ${call}`),
      );
      expect(titles).toEqual(["Write $x!"]);
      expect(text).toContain('"f(uint256)" $x!::{n()(uint256)}');
      expect(left).toEqual([]);
    }
    const owner = await apply(
      `def @next! "$t: address -> address" $t::!{next(address)(address) $t}\n${smart(`exec ${C} "f(address)" @next!($x!)`)}`,
    );
    expect(owner.text).toStartWith(
      `def @next! "$t!: address -> address" $t!::{next(address)(address) $t!}\n`,
    );
    expect(owner.left).toEqual([]);
  });

  it("to the parameter of a definition and its body", async () => {
    const { text, left } = await apply(
      `def @twice! "$x: number -> number" @calc!($x * 2)\n${smart(`exec ${C} "f(uint256)" @twice!($x!)`)}`,
    );
    expect(text).toStartWith(
      `def @twice! "$x!: number -> number" @calc!($x! * 2)\n`,
    );
    expect(left).toEqual([]);
    const pay = await apply(
      `def pay "$n: number" (\n  exec ${C} "f(uint256)" $n\n)\n${smart("pay $x!")}`,
    );
    expect(pay.text).toStartWith(
      `def pay "$n!: number" (\n  exec ${C} "f(uint256)" $n!\n)`,
    );
    expect(pay.left).toEqual([]);
  });

  it("to the item of a loop and to what a call returns", async () => {
    const loop = await apply(
      smart(`loop $i of [$x! 2] (\n    exec ${C} "f(uint256)" $i\n  )`),
    );
    expect(loop.left).toEqual([]);
    const returned = await apply(
      `batch !(\n  exec ${C} "f()(uint256)" -> [$r]\n  exec ${C} "g(uint256)" $r\n)`,
    );
    expect(returned.text).toContain("-> [$r!]\n");
    expect(returned.text).toContain('"g(uint256)" $r!');
    expect(returned.left).toEqual([]);
  });

  it("but not where a live value cannot be read", async () => {
    for (const script of [
      `exec ${C} "f(uint256)" $x!`,
      smart(`exec ${C} "f(uint256)" @num($x)`),
      `set $x 1\nbatch !(\n  set $x ${N}\n  exec ${C} "f(uint256)" $x\n)`,
    ])
      expect((await apply(script)).titles).toEqual([]);
  });
});
