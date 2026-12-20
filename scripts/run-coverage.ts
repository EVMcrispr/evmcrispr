#!/usr/bin/env bun
/**
 * Which lines the tests run, over every workspace:
 *
 *   bun run test:coverage [--jobs N] [filter…]
 *
 * Each suite runs on an anvil of its own, several at once. Leaves one report
 * per suite in `coverage/suites/`, all of them merged in `coverage/lcov.info`,
 * and prints each workspace's share and the files with the most lines unrun.
 */
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { type LineHits, mergeHits, parseLcov, toLcov } from "./coverage";
import { parseRunnerArgs, runPool } from "./test-pool";
import { ROOT, type Suite, suiteCommand, testSuites } from "./test-suites";

const DIR = join(ROOT, "coverage");

export interface SuiteCoverage {
  suite: Suite;
  hits: LineHits;
  /** How long it took, in ms. */
  took: number;
  passed: boolean;
}

const suiteDir = (suite: Suite) =>
  join(DIR, "suites", suite.id.replaceAll("/", "_"));

/** Run `suites` under coverage; what each ran. */
export async function collectCoverage(
  suites: readonly Suite[],
  jobs: number,
): Promise<SuiteCoverage[]> {
  const all: SuiteCoverage[] = [];
  await runPool(suites, jobs, async (suite) => {
    const dir = suiteDir(suite);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const from = Date.now();
    const child = Bun.spawn(
      suiteCommand(suite, [
        "--coverage",
        "--coverage-reporter=lcov",
        `--coverage-dir=${dir}`,
      ]),
      { cwd: join(ROOT, suite.pkg), stdout: "pipe", stderr: "pipe" },
    );
    const [out, err] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    const passed = (await child.exited) === 0;
    const took = Date.now() - from;
    const meta = { took, passed };
    await Bun.write(join(dir, "run.json"), JSON.stringify(meta));
    console.log(
      `${passed ? "ok    " : "FAILED"} ${suite.id} (${(took / 1000).toFixed(0)} s)`,
    );
    if (!passed) console.log(`${out}${err}`.slice(-4000));
    const done = await readCoverage(suite);
    if (done) all.push(done);
  });
  return all;
}

/** What a suite ran the last time, if it ran. */
export async function readCoverage(
  suite: Suite,
): Promise<SuiteCoverage | undefined> {
  const dir = suiteDir(suite);
  if (!existsSync(join(dir, "lcov.info"))) return undefined;
  const { took, passed } = await Bun.file(join(dir, "run.json")).json();
  const text = await Bun.file(join(dir, "lcov.info")).text();
  return {
    suite,
    took,
    passed,
    hits: parseLcov(text, join(ROOT, suite.pkg), ROOT),
  };
}

/** The share of lines run per workspace, the least covered first. */
export function summary(hits: LineHits): string {
  const byPkg = new Map<string, [number, number]>();
  const files: [number, string][] = [];
  for (const [file, lines] of hits) {
    if (file.includes("_generated")) continue;
    const run = [...lines.values()].filter((count) => count > 0).length;
    const pkg = file.split("/").slice(0, 2).join("/");
    const [a, b] = byPkg.get(pkg) ?? [0, 0];
    byPkg.set(pkg, [a + run, b + lines.size]);
    files.push([lines.size - run, file]);
  }
  const share = ([a, b]: [number, number]) => (100 * a) / Math.max(b, 1);
  return [
    "Lines run, of those in files the tests load:",
    ...[...byPkg]
      .sort(([, a], [, b]) => share(a) - share(b))
      .map(([pkg, n]) => `  ${share(n).toFixed(1).padStart(5)}%  ${pkg}`),
    "Most lines never run:",
    ...files
      .sort(([a], [b]) => b - a)
      .slice(0, 20)
      .map(([n, file]) => `  ${String(n).padStart(4)}  ${file}`),
  ].join("\n");
}

if (import.meta.main) {
  const { filters, jobs } = parseRunnerArgs(process.argv.slice(2));
  const suites = testSuites().filter(
    ({ id }) => filters.length === 0 || filters.some((f) => id.includes(f)),
  );
  const done = await collectCoverage(
    suites,
    jobs ?? Math.max(2, Math.floor(availableParallelism() / 4)),
  );
  const hits = mergeHits(done.map((d) => d.hits));
  await Bun.write(join(DIR, "lcov.info"), toLcov(hits));
  console.log(`\n${summary(hits)}`);
  process.exit(
    done.length === suites.length && done.every((d) => d.passed) ? 0 : 1,
  );
}
