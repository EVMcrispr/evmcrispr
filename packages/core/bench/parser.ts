/** How long EVMcrispr takes to read, check and run a script, with the parser of
 *  the reference implementation (Rust, in WebAssembly) and without it:
 *  `bun packages/core/bench/parser.ts`. */
import { custom } from "viem";
import { Interpreter, ModuleRegistry, parseScript, scriptParser } from "../src";
import { readable } from "../src/parsers/characters";
import { referenceReader } from "../src/parsers/reference";

const ME = "0x1111111111111111111111111111111111111111";
const C = "0x2222222222222222222222222222222222222222";

const script = (steps: number) =>
  Array.from({ length: steps }, (_, i) => {
    const name = `$amount-${"abcdefghij"[i % 10]}`;
    return `# step ${i}
set ${name} @num(1000000e6 * ${i + 1} / 3 + 12)
exec ${C} "transfer(address,uint256)" @me @num(${name} * 2 / 3) --value 0
if @bool(${name} > 10 and not (3 == 4)) (
  exec ${C} "set(uint256[],(address,bytes),string)" [1 2 3e18] [${ME} 0x1234] "hello world"
)`;
  }).join("\n");

async function median(work: () => unknown, ms = 900): Promise<number> {
  for (let i = 0; i < 5; i++) await work();
  const times: number[] = [];
  const end = performance.now() + ms;
  while (performance.now() < end || times.length < 5) {
    const start = performance.now();
    await work();
    times.push(performance.now() - start);
  }
  return times.sort((a, b) => a - b)[times.length >> 1];
}

const row = (cells: (string | number)[]) =>
  console.log(
    cells
      .map((c) => (typeof c === "number" ? c.toFixed(3) : c).padStart(13))
      .join(""),
  );

const start = performance.now();
referenceReader(new Uint8Array(1));
console.log(
  `WebAssembly ready in ${(performance.now() - start).toFixed(1)} ms`,
);
console.log("\nReading a script (ms)");
row(["lines", "TypeScript", "Rust", "times", "with 1 error"]);
let n = 0;
for (const steps of [1, 10, 100, 1000]) {
  const source = script(steps);
  // `parseScript` remembers the last texts: each is a new one.
  const old = await median(() =>
    scriptParser.run(readable(`${source}\n# ${n++}`).text),
  );
  const now = await median(() => parseScript(`${source}\n# ${n++}`));
  const typing = await median(() => parseScript(`${source}\nset $x (${n++}`));
  row([String(source.split("\n").length), old, now, old / now, typing]);
}

const run = (source: string) =>
  new Interpreter(new ModuleRegistry(), {
    account: ME,
    onOutput() {},
    transports: { 1: custom({ request: async () => "0x1" }) },
  }).interpret(source);
console.log("\nReading, checking and running it (ms)");
row(["lines", "now", "of it, reading"]);
for (const steps of [1, 10, 100]) {
  const source = script(steps);
  const all = await median(() => run(`${source}\n# ${n++}`));
  const read = await median(() => parseScript(`${source}\n# ${n++}`));
  row([String(source.split("\n").length), all, read]);
}
