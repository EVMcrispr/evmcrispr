#!/usr/bin/env bun
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
/**
 * Integration test runner script
 *
 *   bun scripts/run-integration-tests.ts [--jobs N] [--no-cache] [filter…]
 *
 * Runs each workspace's integration tests against an anvil that nothing else
 * uses. With several jobs (the default), that many workspaces run at once,
 * each in a runner of its own with its own anvil and port, and each one's
 * output is printed whole when it ends. Files that share an anvil run one
 * after another, as they change its state; a workspace that takes much longer
 * than the others is run in parts, some files on an anvil each.
 */
import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";
import {
  ANVIL_PORT_ENV,
  acquireAnvilPort,
  ensureAnvil,
  getEndpoint,
  killStaleAnvil,
  loadEnv,
  resetAnvil,
  spawnAnvil,
  waitForAnvil,
} from "./anvil-config";
import { cacheChainReads } from "./rpc-cache";
import {
  parseRunnerArgs,
  partsOf,
  runPool,
  splitFiles,
  type Weighed,
} from "./test-pool";

// Every workspace with a test/integration directory — derived from the
// filesystem so new modules are picked up without touching this script.
// Positional args filter it: `bun scripts/run-integration-tests.ts std vault`
// runs only the workspaces whose path contains one of the args.
const ROOT = resolve(import.meta.dir, "..");
const allPackages = ["packages", "modules"].flatMap((group) =>
  readdirSync(resolve(ROOT, group), { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        existsSync(resolve(ROOT, group, entry.name, "test", "integration")),
    )
    .map((entry) => `${group}/${entry.name}`)
    .sort(),
);
const args = parseRunnerArgs(process.argv.slice(2));
const useCache = !args.noCache && process.env.FORCE_INTEGRATION !== "1";
const PACKAGES_WITH_INTEGRATION_TESTS = args.only
  ? [args.only]
  : args.filters.length === 0
    ? allPackages
    : allPackages.filter((pkg) => args.filters.some((f) => pkg.includes(f)));
// A suite mostly waits for its anvil and the RPC behind it: more than two
// cores each gains little, and past eight the longest suite sets the time.
const JOBS =
  args.jobs ?? Math.min(8, Math.max(2, Math.floor(availableParallelism() / 2)));

/**
 * Skip a suite whose inputs have not changed since it last passed.
 *
 * A full sweep costs minutes and most of it re-runs suites nothing touched.
 * The key is a hash of the suite's own `src` and `test` trees plus the shared
 * packages every module compiles against and the lockfile, so editing the
 * SDK or bumping a dependency re-runs everything and editing one module
 * re-runs one.
 *
 * Deliberately NOT turbo: turbo would run the suites in parallel against a
 * single shared anvil, and these tests mutate chain state. Here each job has
 * an anvil of its own.
 *
 * Only PASSES are recorded, so a failing suite always re-runs. Chain state is
 * not part of the key — the fork block moves on its own, so pass
 * `--no-cache` (or set FORCE_INTEGRATION=1) when that is what you are
 * testing, and CI should always use it.
 */
const CACHE_DIR = resolve(ROOT, "node_modules/.cache");
const CACHE_FILE = join(CACHE_DIR, "integration-tests.json");
/** Every module compiles against these, so a change invalidates all suites. */
const SHARED = ["packages/sdk", "packages/core", "packages/test-utils"];

function hashTree(dir: string, hasher: Bun.CryptoHasher): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      hashTree(full, hasher);
    } else if (/\.(ts|json|md|sol|gz)$/.test(entry.name)) {
      // Size plus mtime rather than contents: a full sweep would otherwise
      // read tens of megabytes to decide it has nothing to do.
      const st = statSync(full);
      hasher.update(`${full}:${st.size}:${st.mtimeMs}`);
    }
  }
}

function suiteKey(pkg: string): string {
  const hasher = new Bun.CryptoHasher("sha256");
  // A dependency bump changes no src/test file, yet can break any suite.
  const lock = statSync(resolve(ROOT, "bun.lock"));
  hasher.update(`bun.lock:${lock.size}:${lock.mtimeMs}`);
  for (const dir of [pkg, ...SHARED]) {
    hashTree(resolve(ROOT, dir, "src"), hasher);
    hashTree(resolve(ROOT, dir, "test"), hasher);
  }
  return hasher.digest("hex");
}

function readCache(): Record<string, string> {
  try {
    return JSON.parse(readFileSync(CACHE_FILE, "utf8"));
  } catch {
    return {};
  }
}

function writeCache(cache: Record<string, string>): void {
  mkdirSync(CACHE_DIR, { recursive: true });
  writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2));
}

/**
 * Cgroup memory cap for each suite. A runaway suite once ballooned to 28 GB
 * and the kernel OOM killer took it (and nearly the machine) down; the cap
 * makes it die alone with a clear signal instead. MemorySwapMax=0 is
 * required — with swap allowed the kernel swaps instead of killing.
 */
const SUITE_MEMORY_CAP = "8G";

function memoryCapPrefix(): string[] {
  const bin = Bun.which("systemd-run");
  if (!bin) return [];
  const probe = Bun.spawnSync([
    bin,
    "--user",
    "--scope",
    "--quiet",
    "--",
    "true",
  ]);
  if (probe.exitCode !== 0) return [];
  return [
    bin,
    "--user",
    "--scope",
    "--quiet",
    "-p",
    `MemoryMax=${SUITE_MEMORY_CAP}`,
    "-p",
    "MemorySwapMax=0",
    "--",
  ];
}

/** Time each suite took when it last ran, to start the longest first. */
const TIMES_FILE = join(CACHE_DIR, "integration-times.json");
function readTimes(): Record<string, number> {
  try {
    return JSON.parse(readFileSync(TIMES_FILE, "utf8"));
  } catch {
    return {};
  }
}

/** A suite's test files, weighed by their size: what stands for the time
 *  each takes. */
function testFiles(pkg: string): Weighed[] {
  const cwd = resolve(ROOT, pkg);
  return [
    ...new Bun.Glob("test/integration/**/*.test.{ts,tsx}").scanSync({ cwd }),
  ]
    .sort()
    .map((name) => ({ name, weight: statSync(join(cwd, name)).size }));
}

/** Run one workspace's tests, or some files of them, on this process's
 *  anvil; its exit code. */
async function runSuite(pkg: string, files: string[]): Promise<number> {
  // Claim a port before anything touches anvil, and export it so the child test
  // processes inherit it. Two runners in the same checkout otherwise share one
  // anvil, and whichever resets the fork first breaks the other's suite in ways
  // that reproduce nowhere.
  const anvilPortLock = acquireAnvilPort();
  process.env[ANVIL_PORT_ENV] = String(anvilPortLock.port);
  if (anvilPortLock.port !== 8545) {
    console.log(
      `anvil: port ${anvilPortLock.port} (8545 is in use by another runner)`,
    );
  }

  let anvil: Awaited<ReturnType<typeof ensureAnvil>>;
  let suite: ReturnType<typeof Bun.spawn> | undefined;
  const cleanUp = () => {
    suite?.kill();
    anvil?.kill();
    anvilPortLock.release();
  };
  const onSignal = (signal: NodeJS.Signals) => {
    cleanUp();
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  await loadEnv();

  const endpoint = getEndpoint();
  if (!endpoint) {
    console.error("ERROR: set EVMCRISPR_RPC_URL_100 or VITE_DRPC_API_KEY");
    return 1;
  }

  console.log("Starting Anvil...");
  anvil = await ensureAnvil();

  const capPrefix = memoryCapPrefix();
  if (capPrefix.length === 0)
    console.warn("systemd-run unavailable — suites run without a memory cap");

  try {
    // Start from the pristine pinned fork, whatever an anvil left on this
    // port has been through. It doubles as a health check — anvil 1.5.x
    // occasionally wedges (alive but unresponsive), so a failed reset
    // triggers a restart.
    if (!(await resetAnvil(endpoint))) {
      console.warn("anvil: reset failed — restarting…");
      anvil?.kill();
      killStaleAnvil();
      anvil = await spawnAnvil(endpoint);
      if (!(await waitForAnvil(30_000))) {
        console.error("ERROR: could not restart anvil, aborting");
        return 1;
      }
    }
    // A cold fork pulls every account and slot it touches from the upstream
    // RPC: a lifecycle test spends most of its time there, ~27s on anvil up
    // to 1.7 (too close to the old 30s) and ~52s from 1.8, which fetches more.
    suite = Bun.spawn(
      [
        ...capPrefix,
        "bun",
        "test",
        "--timeout",
        "120000",
        ...(files.length > 0
          ? files.map((file) => `./${file}`)
          : ["./test/integration"]),
      ],
      {
        cwd: resolve(ROOT, pkg),
        env: process.env,
        stdout: "inherit",
        stderr: "inherit",
      },
    );
    return await suite.exited;
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    cleanUp();
  }
}
if (args.only) process.exit(await runSuite(args.only, args.files));

const cache = useCache ? readCache() : {};
const times = readTimes();
const keys = new Map(
  PACKAGES_WITH_INTEGRATION_TESTS.map((pkg) => [pkg, suiteKey(pkg)]),
);
const todo = PACKAGES_WITH_INTEGRATION_TESTS.filter(
  (pkg) => !(useCache && cache[pkg] === keys.get(pkg)),
);
const skipped = PACKAGES_WITH_INTEGRATION_TESTS.length - todo.length;
/** What one runner runs: a workspace, or some of its files. */
interface Job {
  pkg: string;
  label: string;
  /** None for the whole workspace. */
  files: string[];
  weight: number;
}
const suites = todo.map((pkg) => ({ pkg, files: testFiles(pkg) }));
const bytes = (files: Weighed[]) =>
  files.reduce((sum, { weight }) => sum + weight, 0);
// Seconds for the suites that have been timed, and for the others what their
// size gives at the pace of those; all by size when none has been.
const timed = suites.filter(({ pkg }) => times[pkg] !== undefined);
const pace =
  timed.length > 0
    ? timed.reduce((sum, { pkg }) => sum + times[pkg], 0) /
      timed.reduce((sum, { files }) => sum + bytes(files), 0)
    : 1;
const weights = suites.map(
  ({ pkg, files }) => times[pkg] ?? bytes(files) * pace,
);
const parts = partsOf(weights, Math.min(JOBS, Math.max(1, todo.length)));
const jobs = suites
  .flatMap(({ pkg, files }, i): Job[] => {
    const groups = splitFiles(files, parts[i]);
    return groups.map((group, n) => ({
      pkg,
      label: groups.length > 1 ? `${pkg} ${n + 1}/${groups.length}` : pkg,
      files: groups.length > 1 ? group.map(({ name }) => name) : [],
      weight: (weights[i] * bytes(group)) / bytes(files),
    }));
  })
  // The longest first: one left for the end would be waited for alone.
  .sort((a, b) => b.weight - a.weight);

const started = Date.now();
const seconds = (ms: number) => `${(ms / 1000).toFixed(0)} s`;
const running = new Set<ReturnType<typeof Bun.spawn>>();
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, async () => {
    // Each runner stops its own suite and anvil.
    for (const child of running) child.kill("SIGTERM");
    await Promise.all([...running].map((child) => child.exited));
    process.exit(signal === "SIGINT" ? 130 : 143);
  });

// One cache for every suite: they fork the same block.
await loadEnv();
const chainReads = todo.length > 0 ? await cacheChainReads() : undefined;

const failed = new Set<string>();
/** The parts of each suite still to end, and the time the ended ones took. */
const left = new Map(suites.map(({ pkg }) => [pkg, { parts: 0, took: 0 }]));
for (const { pkg } of jobs) left.get(pkg)!.parts++;
const alone = Math.min(JOBS, jobs.length) <= 1;
await runPool(jobs, JOBS, async ({ pkg, label, files }) => {
  const from = Date.now();
  if (alone) console.log(`\n--- Running integration tests: ${label} ---`);
  const child = Bun.spawn(
    [
      "bun",
      import.meta.path,
      "--only",
      pkg,
      ...files.flatMap((file) => ["--file", file]),
    ],
    {
      // Not inherited by default: it names the cache.
      env: process.env,
      stdout: alone ? "inherit" : "pipe",
      stderr: alone ? "inherit" : "pipe",
    },
  );
  running.add(child);
  const output = alone
    ? []
    : await Promise.all(
        [child.stdout, child.stderr].map((stream) =>
          new Response(stream as ReadableStream).text(),
        ),
      );
  const code = await child.exited;
  running.delete(child);
  const took = Date.now() - from;
  if (!alone)
    console.log(
      `\n--- Integration tests: ${label} (${code === 0 ? "passed" : "FAILED"}, ${seconds(took)}) ---\n${output.join("")}`,
    );
  const suite = left.get(pkg)!;
  suite.parts--;
  suite.took += took;
  if (code !== 0) {
    failed.add(pkg);
    delete cache[pkg];
  }
  if (suite.parts > 0) return;
  if (!failed.has(pkg)) {
    cache[pkg] = keys.get(pkg)!;
    times[pkg] = suite.took;
  }
  mkdirSync(CACHE_DIR, { recursive: true });
  writeFileSync(TIMES_FILE, JSON.stringify(times, null, 2));
  if (useCache) writeCache(cache);
});

if (skipped > 0)
  console.log(
    `\n${skipped} suite(s) skipped as unchanged — \`--no-cache\` runs everything.`,
  );
console.log(
  `\n${todo.length - failed.size} of ${todo.length} suites passed in ${seconds(Date.now() - started)}, ${Math.min(JOBS, jobs.length)} at a time.${failed.size > 0 ? ` Failed: ${[...failed].join(", ")}` : ""}`,
);
if (chainReads) console.log(chainReads.stats());
process.exit(failed.size > 0 ? 1 : 0);
