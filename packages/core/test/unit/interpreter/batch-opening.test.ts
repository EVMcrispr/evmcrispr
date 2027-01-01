import { describe, expect, it } from "bun:test";
import { defineHelper, defineModule, Num } from "@evmcrispr/sdk";
import { createEvml } from "../../../src/evml/tag";
import { Interpreter } from "../../../src/interpreter/Interpreter";

/**
 * A plain helper that reads the chain is a fixed snapshot in a batch. It is
 * allowed in the consecutive `set` commands a batch opens with, and nowhere
 * after them: checking, preparing and simulating a script agree on it.
 */

const TARGET = "0x000000000000000000000000000000000000dEaD";

function setUp() {
  let reads = 0;
  const Stub = defineModule({
    name: "stub",
    commands: {},
    helpers: {
      read: {
        load: async () => ({
          default: defineHelper({
            name: "read",
            returnType: "number",
            args: [],
            batchable: false,
            run: async () => {
              reads++;
              return Num.fromBigInt(7n);
            },
          }),
        }),
        returnType: "number",
        hasArgs: false,
        batchable: false,
      } as never,
    },
  });
  const evml = createEvml({ account: TARGET });
  evml.use(Stub);
  return { evml, reads: () => reads };
}

const script = (body: string, defs = "") =>
  `load stub\n${defs}batch (\n${body}\n)`;
const CALL = `exec ${TARGET} "f(uint256)"`;

const DEF_COMMAND = `def go "$x" (\nset $a @stub:read\n${CALL} $a\n)\n`;
const DEF_OUTER = `${DEF_COMMAND}def outer "$x" (\ngo $x\n)\n`;
const DEF_HELPER = `def @h "" @stub:read\n`;
const DEF_MODULE = `def module m (\ndef go "$x" (\n${CALL} $x\n)\ndef @h "$x" $x\ndef own "$x" (\nset $a @stub:read\n${CALL} $a\n)\n)\n`;

const cases: [name: string, body: string, allowed: boolean, defs?: string][] = [
  ["the first set", `set $a @stub:read\n${CALL} $a`, true],
  [
    "a second consecutive opening set",
    `set $a @stub:read\nset $b @stub:read\n${CALL} $b`,
    true,
  ],
  ["the arguments of a first print", `print @stub:read\n${CALL} 1`, false],
  ["a set after a print", `print 1\nset $a @stub:read\n${CALL} $a`, false],
  ["a set after a call", `${CALL} 1\nset $a @stub:read\n${CALL} $a`, false],
  [
    "a set in an opening if",
    `if true (\nset $a @stub:read\n)\n${CALL} 1`,
    false,
  ],
  [
    "a set after a line that made no call",
    `if false (\n${CALL} 1\n)\nset $a @stub:read\n${CALL} $a`,
    false,
  ],
  ["the arguments of a first call", `${CALL} @stub:read`, false],
  ["the body of a definition", "go 1", false, DEF_COMMAND],
  ["the body of a definition inside another", "outer 1", false, DEF_OUTER],
  [
    "a defined helper of an opening set",
    `set $a @h\n${CALL} $a`,
    true,
    DEF_HELPER,
  ],
  [
    "a defined helper after a print",
    `print 1\nset $a @h\n${CALL} $a`,
    false,
    DEF_HELPER,
  ],
  ["what is given to a module's command", "m:go @stub:read", false, DEF_MODULE],
  [
    "what is given to a module's helper after a print",
    `print 1\nset $a @m:h(@stub:read)\n${CALL} $a`,
    false,
    DEF_MODULE,
  ],
  ["the body of a module's command", "m:own 1", true, DEF_MODULE],
];

describe("plain reads at the opening of a batch", () => {
  for (const [name, body, allowed, defs] of cases) {
    it(`${allowed ? "allows" : "rejects"} one in ${name}`, async () => {
      const { evml, reads } = setUp();
      const source = script(body, defs);
      const found = (await evml.workspace().getFullDiagnostics(source)).filter(
        (d) => d.code === "not-batchable",
      );
      const run = (simulation: boolean) =>
        new Interpreter(evml.registry, evml.config)
          .interpret(source, undefined, { simulation })
          .then(
            () => "",
            (error: Error) => error.message,
          );
      const prepared = await run(false);
      const read = reads();
      const simulated = await run(true);
      const refused = /@read reads on-chain state/;
      if (allowed) {
        expect(found).toEqual([]);
        expect([prepared, simulated]).toEqual(["", ""]);
        expect(read).toBeGreaterThan(0);
      } else {
        expect(found).toHaveLength(1);
        expect(prepared).toMatch(refused);
        expect(simulated).toMatch(refused);
        expect(reads()).toBe(0);
      }
    });
  }

  it("is the same in the block of a nested command, which cannot open it again", async () => {
    const { evml } = setUp();
    const nested = script(`batch (\nset $a @stub:read\n${CALL} $a\n)`);
    const codes = (await evml.workspace().getFullDiagnostics(nested)).map(
      (d) => d.code,
    );
    expect(codes.filter((c) => c === "not-batchable")).toHaveLength(2);
  });
});
