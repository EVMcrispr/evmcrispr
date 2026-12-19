/** What the test runners share: their arguments, and running N at a time. */

export interface RunnerArgs {
  /** Workspaces whose path contains one of these; all when empty. */
  filters: string[];
  noCache: boolean;
  /** How many at once; undefined when not given. */
  jobs?: number;
  /** Run this one workspace in this very process (the runner's own use). */
  only?: string;
  /** With `only`: these test files of it, not all. */
  files: string[];
}

export function parseRunnerArgs(argv: readonly string[]): RunnerArgs {
  const args: RunnerArgs = { filters: [], noCache: false, files: [] };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split("=", 2);
    const value = () => inline ?? argv[++i];
    if (flag === "--no-cache") args.noCache = true;
    else if (flag === "--only") args.only = value();
    else if (flag === "--file") args.files.push(value());
    else if (flag === "--jobs") {
      const given = value();
      args.jobs = Number(given);
      if (!Number.isInteger(args.jobs) || args.jobs < 1)
        throw new Error(`--jobs takes a whole number from 1, got "${given}"`);
    } else if (flag.startsWith("--")) throw new Error(`unknown option ${flag}`);
    else args.filters.push(argv[i]);
  }
  return args;
}

export interface Weighed {
  name: string;
  weight: number;
}

/** Put `files` in `parts` groups of about the same weight; fewer when there
 *  are not that many files. */
export function splitFiles(
  files: readonly Weighed[],
  parts: number,
): Weighed[][] {
  const groups = Array.from(
    { length: Math.max(1, Math.min(parts, files.length)) },
    (): Weighed[] => [],
  );
  const total = (group: Weighed[]) =>
    group.reduce((sum, { weight }) => sum + weight, 0);
  for (const file of [...files].sort((a, b) => b.weight - a.weight))
    groups
      .reduce((least, group) => (total(group) < total(least) ? group : least))
      .push(file);
  return groups;
}

/** In how many parts to run each suite, so that none is much longer than a
 *  worker's share of the whole: that one would set the time of the run. */
export function partsOf(weights: readonly number[], jobs: number): number[] {
  const share = weights.reduce((sum, weight) => sum + weight, 0) / jobs;
  // Half a share: what is left to run last is then small.
  return weights.map((weight) =>
    jobs === 1 || share === 0
      ? 1
      : Math.max(1, Math.round(weight / (share / 2))),
  );
}

/** Run `task` on each item, in order, at most `jobs` at once; `worker`, from
 *  0, is that of no other task running meanwhile. */
export async function runPool<T>(
  items: readonly T[],
  jobs: number,
  task: (item: T, worker: number) => Promise<void>,
): Promise<void> {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.min(jobs, queue.length) }, async (_, worker) => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift())
        await task(item, worker);
    }),
  );
}
