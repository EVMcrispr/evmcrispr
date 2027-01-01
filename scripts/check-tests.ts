#!/usr/bin/env bun
/**
 * Whether the tests notice when the code breaks. Breaks one line at a time
 * (see `mutants.ts`), runs the suites that run that line, and lists the
 * breakages none of them noticed.
 *
 *   bun scripts/check-tests.ts --sample 40 [--seed 7]     anywhere
 *   bun scripts/check-tests.ts --changed origin/next      on changed lines
 *
 *   --jobs N        how many breakages at once, each in a copy of the repo
 *   --only <text>   only in files whose path contains it
 *   --reuse         take the coverage the last run left in `coverage/`
 *
 * A breakage nobody noticed is a place to look at, not an error: some change
 * nothing one can observe. So the exit code is 0 unless the check itself
 * could not run. The result is also written to `coverage/check-tests.json`
 * and, in CI, to the job's summary.
 */
import { appendFileSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { availableParallelism, homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { envFilePath } from "./anvil-config";
import { mergeHits } from "./coverage";
import {
  applyMutant,
  failedTest,
  type Mutant,
  mutantsOf,
  sample,
} from "./mutants";
import {
  collectCoverage,
  readCoverage,
  type SuiteCoverage,
} from "./run-coverage";
import { runPool } from "./test-pool";
import { ROOT, suiteCommand, testSuites } from "./test-suites";

const { values: options } = parseArgs({
  options: {
    sample: { type: "string", default: "40" },
    seed: { type: "string" },
    changed: { type: "string" },
    jobs: { type: "string" },
    only: { type: "string", default: "" },
    reuse: { type: "boolean", default: false },
  },
});
const whole = (name: string, value: string) => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1)
    throw new Error(`--${name} takes a whole number from 1, got "${value}"`);
  return n;
};
const jobs = whole(
  "jobs",
  options.jobs ?? String(Math.max(1, Math.floor(availableParallelism() / 4))),
);
const count = whole("sample", options.sample);
const seed = whole(
  "seed",
  options.seed ?? String(Math.floor(Date.now() / 1e3)),
);

const run = (cmd: string[], cwd = ROOT): string => {
  const { exitCode, stdout, stderr } = Bun.spawnSync(cmd, { cwd });
  if (exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${stderr}`);
  return stdout.toString();
};

/** The lines each file gained since it left `base`. */
function changedLines(base: string): Map<string, Set<number>> {
  const changed = new Map<string, Set<number>>();
  const diff = run([
    "git",
    "diff",
    "-U0",
    "--no-ext-diff",
    "--merge-base",
    base,
  ]);
  let lines = new Set<number>();
  for (const row of diff.split("\n")) {
    if (row.startsWith("+++ ")) {
      lines = new Set();
      if (row.startsWith("+++ b/")) changed.set(row.slice(6), lines);
    }
    const hunk = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(row);
    if (hunk)
      for (let i = 0; i < Number(hunk[2] ?? 1); i++)
        lines.add(Number(hunk[1]) + i);
  }
  return changed;
}

interface Breakage extends Mutant {
  file: string;
  source: string;
}

interface Verdict extends Breakage {
  /** What noticed it: a suite and the first test of it that failed. */
  by?: string;
  inconclusive?: string;
}

/** Copies of the repo to break: sources copied, dependencies hard-linked. */
function makeCopies(dir: string): string[] {
  const excluded = [
    ".git",
    ".turbo",
    ".claude",
    "target",
    ".env",
    ".tsconfig.build.tmp.json",
  ];
  const dependencies = run([
    "find",
    ".",
    ...excluded.flatMap((name) => ["-name", name, "-prune", "-o"]),
    "-path",
    "./coverage",
    "-prune",
    "-o",
    "-name",
    "node_modules",
    "-type",
    "d",
    "-prune",
    "-print",
  ])
    .split("\n")
    .filter(Boolean);
  const env = envFilePath(ROOT);
  return Array.from({ length: jobs }, (_, i) => {
    const copy = join(dir, String(i));
    mkdirSync(copy, { recursive: true });
    const out = ["node_modules", ...excluded, "/coverage"];
    run(["rsync", "-a", ...out.map((x) => `--exclude=${x}`), "./", `${copy}/`]);
    // Test copies must not share mutable caches or running devnet data.
    for (const path of dependencies)
      run([
        "rsync",
        "-a",
        "--exclude=/.cache",
        `--link-dest=${join(ROOT, path)}`,
        `${path}/`,
        `${join(copy, path)}/`,
      ]);
    if (env) symlinkSync(env, join(copy, ".env"));
    return copy;
  });
}

/** Stop a suite and whatever its tests started: one ended by `--bail`, or by
 *  its breakage, leaves its own nodes running. */
const groups = new Set<number>();
function stopGroup(pid: number): void {
  groups.delete(pid);
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // Nothing of it is left.
  }
}

/** Run the suites that run the broken line until one fails. */
async function judge(
  { file, line }: Breakage,
  suites: readonly SuiteCoverage[],
  copy: string,
): Promise<Pick<Verdict, "by" | "inconclusive">> {
  const own = (s: SuiteCoverage) =>
    file.startsWith(`${s.suite.pkg}/`) ? 0 : 1;
  const covering = suites
    .filter((s) => (s.hits.get(file)?.get(line) ?? 0) > 0)
    .sort((a, b) => own(a) - own(b) || a.took - b.took);
  for (const { suite, took } of covering) {
    const child = Bun.spawn(suiteCommand(suite, ["--bail"], copy), {
      cwd: join(copy, suite.pkg),
      stdout: "ignore",
      stderr: "pipe",
      detached: true, // a process group of its own, see `stopGroup`
    });
    groups.add(child.pid);
    let late = false;
    const timer = setTimeout(
      () => {
        late = true;
        stopGroup(child.pid);
      },
      Math.max(120_000, 4 * took),
    );
    const reading = new Response(child.stderr).text();
    const code = await child.exited;
    clearTimeout(timer);
    // Before reading to the end: what it left holds the other end open.
    stopGroup(child.pid);
    const output = await reading;
    if (late) return { inconclusive: `${suite.id}: timed out` };
    if (code !== 0) {
      const test = failedTest(output);
      if (test) return { by: `${suite.id}: ${test}` };
      const reason = output.includes("EADDRINUSE")
        ? "address in use"
        : "no failed test reported";
      return { inconclusive: `${suite.id}: ${reason} (exit ${code})` };
    }
  }
  return {};
}

const changed = options.changed ? changedLines(options.changed) : undefined;
const isSource = (file: string) =>
  /^(packages|modules|apps)\/[^/]+\/src\/.*\.tsx?$/.test(file);
if (changed && ![...changed.keys()].some(isSource)) {
  console.log("No source changed: nothing to break.");
  process.exit(0);
}

const suites = testSuites();
const known = options.reuse
  ? (await Promise.all(suites.map(readCoverage))).filter((c) => c !== undefined)
  : await collectCoverage(suites, jobs);
// A suite that fails on the code as it is would "notice" anything.
const broken = suites.filter(
  ({ id }) => !known.some((c) => c.passed && c.suite.id === id),
);
const judges = known.filter((c) => c.passed);
if (broken.length > 0)
  console.log(`Not asked, as they fail: ${broken.map((s) => s.id).join(", ")}`);
if (judges.length === 0) throw new Error("no suite passes");
const hits = mergeHits(judges.map((c) => c.hits));

const candidates: Breakage[] = [];
const unrun: string[] = [];
for (const [file, lines] of [...hits].sort(([a], [b]) => (a < b ? -1 : 1))) {
  if (file.endsWith("_generated.ts") || file.startsWith("packages/test-utils/"))
    continue;
  if (!file.includes(options.only)) continue;
  const gained = changed?.get(file);
  if (changed && !gained) continue;
  const never = [...(gained ?? [])].filter((line) => lines.get(line) === 0);
  if (never.length > 0) unrun.push(`${file}: ${never.join(", ")}`);
  const source = await Bun.file(join(ROOT, file)).text();
  for (const mutant of mutantsOf(source, file))
    if ((lines.get(mutant.line) ?? 0) > 0 && (gained?.has(mutant.line) ?? true))
      candidates.push({ ...mutant, file, source });
}
// What no test loads at all has no coverage to speak of.
if (changed)
  for (const file of changed.keys())
    if (isSource(file))
      if (!hits.has(file) && (await Bun.file(join(ROOT, file)).exists()))
        unrun.push(`${file}: loaded by no test (or holds only types)`);

const picked = sample(candidates, count, seed);
console.log(
  `\nBreaking ${picked.length} of ${candidates.length} places, ${jobs} at a time (--seed ${seed})`,
);

const verdicts: Verdict[] = [];
const dir = join(
  process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"),
  `evmcrispr-check-tests-${process.pid}`,
);
const cleanUp = () => rmSync(dir, { recursive: true, force: true });
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => {
    for (const pid of groups) stopGroup(pid);
    cleanUp();
    process.exit(130);
  });
const before = ({ source, start, end }: Breakage) => source.slice(start, end);
const describeBreakage = (b: Breakage) =>
  `${b.file}:${b.line}  ${before(b).replace(/\s+/g, " ").slice(0, 80)} → ${b.replacement || "(removed)"}`;
try {
  const copies = picked.length > 0 ? makeCopies(dir) : [];
  await runPool(picked, jobs, async (breakage, worker) => {
    const path = join(copies[worker], breakage.file);
    await Bun.write(path, applyMutant(breakage.source, breakage));
    const { by, inconclusive } = await judge(breakage, judges, copies[worker]);
    await Bun.write(path, breakage.source);
    verdicts.push({ ...breakage, by, inconclusive });
    const status = by ? "noticed" : inconclusive ? "UNKNOWN" : "MISSED ";
    const reason = by ?? inconclusive;
    console.log(
      `${status}  ${describeBreakage(breakage)}${reason ? `  [${reason}]` : ""}`,
    );
  });
} finally {
  cleanUp();
}

const inconclusive = verdicts.filter((v) => v.inconclusive);
const missed = verdicts
  .filter((v) => !v.by && !v.inconclusive)
  .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
const report = [
  `### Do the tests notice?`,
  `${verdicts.length - missed.length - inconclusive.length} of ${verdicts.length} breakages noticed (seed ${seed}, ${candidates.length} places to break).`,
  ...(missed.length > 0
    ? [
        "",
        "Not noticed by any test:",
        "```",
        ...missed.map(describeBreakage),
        "```",
      ]
    : []),
  ...(inconclusive.length
    ? [
        "",
        "Inconclusive (no test failure confirmed):",
        "```",
        ...inconclusive.map(
          (v) => `${describeBreakage(v)}  [${v.inconclusive}]`,
        ),
        "```",
      ]
    : []),
  ...(unrun.length > 0
    ? ["", "Changed lines that no test runs:", "```", ...unrun, "```"]
    : []),
  ...(broken.length > 0
    ? [
        "",
        `Suites not asked, as they fail: ${broken.map((s) => s.id).join(", ")}`,
      ]
    : []),
].join("\n");
console.log(`\n${report}`);
await Bun.write(
  join(ROOT, "coverage/check-tests.json"),
  JSON.stringify(
    {
      seed,
      verdicts: verdicts.map(({ source: _, ...v }) => v),
      unrun,
      broken: broken.map((s) => s.id),
    },
    null,
    2,
  ),
);
if (process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`);

if (inconclusive.length) process.exitCode = 1;
