/** What the test runners share: their arguments, and running N at a time. */

export interface RunnerArgs {
  /** Workspaces whose path contains one of these; all when empty. */
  filters: string[];
  noCache: boolean;
  /** How many at once; undefined when not given. */
  jobs?: number;
  /** Run this one workspace in this very process (the runner's own use). */
  only?: string;
}

export function parseRunnerArgs(argv: readonly string[]): RunnerArgs {
  const args: RunnerArgs = { filters: [], noCache: false };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split("=", 2);
    const value = () => inline ?? argv[++i];
    if (flag === "--no-cache") args.noCache = true;
    else if (flag === "--only") args.only = value();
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
