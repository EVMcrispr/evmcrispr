import "../setup";
import { expect, test } from "bun:test";
import { getPublicClient } from "@evmcrispr/test-utils";
import { createInterpreter, evml } from "@evmcrispr/test-utils/evml";

/**
 * The editor says an expression cannot work only when running it fails. Both
 * are asked about every pair of values here, so the two cannot drift apart.
 */

const VALUES = [
  "1",
  "-1",
  "true",
  '"a"',
  '"2"',
  '"true"',
  '"0x02"',
  "0xd8da6bf26964af9d7eed9e03e53415d37aa96045",
  "0x02",
  `0x${"11".repeat(32)}`,
  "@me",
  "@num(1 + 1)",
  "@bool(1 == 1)",
];
const COMPARISONS = ["==", "!=", "<", "<=", ">", ">="];
const LIVE = ["uint256", "int256", "bool", "address", "string", "bytes32"].map(
  (type) => `0x00000000000000000000000000000000000d0601::!{v()(${type})}`,
);

const pairs = (
  left: string[],
  operators: string[],
  right: string[],
): [string, string, string][] =>
  left.flatMap((l) =>
    operators.flatMap((op) =>
      right.map((r): [string, string, string] => [l, op, r]),
    ),
  );

const client = getPublicClient();
const runs = async (script: string) => {
  try {
    await createInterpreter(script, client).interpret();
    return true;
  } catch {
    return false;
  }
};
const flagged = async (script: string) =>
  (await evml.script(script).validate()).diagnostics.some(
    (d) => d.code === "type-mismatch",
  );

/** Expressions the editor and a run disagree about. */
async function disagreements(scripts: string[], exact: boolean) {
  const wrong: string[] = [];
  let refused = 0;
  for (const script of scripts) {
    const [marked, ok] = [await flagged(script), await runs(script)];
    if (marked) refused++;
    if (marked && ok) wrong.push(`marked, but runs: ${script}`);
    // A helper that returns an address may give its name: nothing says so
    // before it runs.
    if (exact && !marked && !ok && !script.includes("@me"))
      wrong.push(`fails unmarked: ${script}`);
  }
  expect(refused).toBeGreaterThan(0);
  return wrong;
}

test("a marked expression fails, and a failing one is marked", async () => {
  const scripts = [
    ...pairs(VALUES, [...COMPARISONS, "and", "or"], VALUES).map(
      ([l, op, r]) => `set $r @bool(${l} ${op} ${r})`,
    ),
    ...pairs(VALUES, COMPARISONS, VALUES).map(
      ([l, op, r]) => `set $x ${l}\nset $y ${r}\nset $r @bool($x ${op} $y)`,
    ),
    ...VALUES.flatMap((value) => [
      `set $r @bool(${value})`,
      `set $r @bool(not ${value})`,
      `set $r @ifElse(${value} ? 1 : 2)`,
      `set $x ${value}\nif $x (\n  set $y 1\n)`,
      `set $x ${value}\nloop until $x (\n  loop break\n)`,
    ]),
  ];
  expect(await disagreements(scripts, true)).toEqual([]);
}, 120_000);

test("no arithmetic or on-chain expression is marked that would work", async () => {
  const scripts = [
    ...pairs(VALUES, ["+", "*"], VALUES).flatMap(([l, op, r]) => [
      `set $r @num(${l} ${op} ${r})`,
      `set $r @calc(${l} ${op} ${r})`,
    ]),
    ...pairs(LIVE, COMPARISONS, [...VALUES, ...LIVE]).flatMap(([l, op, r]) => [
      `assert [${l} ${op} ${r}]`,
      `assert [${r} ${op} ${l}]`,
      `assert @bool!(${l} ${op} ${r})`,
    ]),
    ...LIVE.flatMap((l) => [
      `assert @bool!(${l} and true)`,
      `assert @bool!(not ${l})`,
      `assert [@ifElse!(${l} ? 1 : 2) == 1]`,
      `assert [@calc!(${l} + 1) == 1]`,
    ]),
  ];
  expect(await disagreements(scripts, false)).toEqual([]);
}, 120_000);
