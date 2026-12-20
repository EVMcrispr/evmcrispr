/** The test suites of the repo, read from the filesystem. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const ROOT = resolve(import.meta.dir, "..");

export interface Suite {
  /** "modules/ens/integration", or the workspace when it has one suite. */
  id: string;
  /** The workspace: "modules/ens". */
  pkg: string;
  /** Where its tests are, from the workspace: "./test/integration". */
  dir: string;
}

export function testSuites(root: string = ROOT): Suite[] {
  return ["packages", "modules", "apps"].flatMap((group) =>
    readdirSync(join(root, group))
      .sort()
      .flatMap((name): Suite[] => {
        const pkg = `${group}/${name}`;
        if (!existsSync(join(root, pkg, "test"))) return [];
        const kinds = ["unit", "integration"].filter((kind) =>
          existsSync(join(root, pkg, "test", kind)),
        );
        return kinds.length === 0
          ? [{ id: pkg, pkg, dir: "./test" }]
          : kinds.map((kind) => ({
              id: `${pkg}/${kind}`,
              pkg,
              dir: `./test/${kind}`,
            }));
      }),
  );
}

/** Whether a workspace's tests load the preload that looks for an anvil. */
const usesAnvil = (pkg: string, root: string): boolean => {
  const config = join(root, pkg, "bunfig.toml");
  return (
    existsSync(config) &&
    readFileSync(config, "utf8").includes("anvil-preload.ts")
  );
};

/** The command that runs a suite, on an anvil of its own if it uses one. */
export const suiteCommand = (
  suite: Suite,
  flags: readonly string[] = [],
  root: string = ROOT,
): string[] => [
  ...(usesAnvil(suite.pkg, root)
    ? ["bun", join(root, "scripts/with-anvil.ts")]
    : []),
  "bun",
  "test",
  "--timeout",
  "120000",
  ...flags,
  suite.dir,
];
