import { describe, expect, it } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join, resolve } from "node:path";

// In the repo a package finds what another one brings in. Installed alone
// from npm it finds only what its own package.json names.
const ROOT = resolve(import.meta.dir, "../..");
const packages = ["packages", "modules"].flatMap((group) =>
  readdirSync(join(ROOT, group)).flatMap((name) => {
    const dir = join(ROOT, group, name);
    const file = join(dir, "package.json");
    if (!existsSync(file)) return [];
    const manifest = JSON.parse(readFileSync(file, "utf8"));
    return manifest.private ? [] : [{ dir, manifest }];
  }),
);

/** The packages a file needs when it runs; its type imports are dropped. */
function imported(file: string): string[] {
  const loader = file.endsWith("x") ? "tsx" : "ts";
  return new Bun.Transpiler({ loader })
    .scanImports(readFileSync(file, "utf8").replace(/^#!.*/, ""))
    .map(({ path }) => path)
    .filter((path) => /^(@[a-z]|[a-z])[^:]*$/i.test(path))
    .map((path) =>
      path
        .split("/")
        .slice(0, path.startsWith("@") ? 2 : 1)
        .join("/"),
    )
    .filter((name) => !builtinModules.includes(name) && name !== "bun");
}

describe("a published package names every package its code imports", () => {
  for (const { dir, manifest } of packages)
    it(manifest.name, () => {
      const named = new Set([
        manifest.name,
        ...Object.keys({
          ...manifest.dependencies,
          ...manifest.peerDependencies,
          ...manifest.optionalDependencies,
        }),
      ]);
      const missing = new Set<string>();
      for (const file of new Bun.Glob("src/**/*.{ts,tsx}").scanSync(dir)) {
        if (file.endsWith(".d.ts")) continue;
        for (const name of imported(join(dir, file)))
          if (!named.has(name)) missing.add(`${name} (${file})`);
      }
      expect([...missing].sort()).toEqual([]);
    });
});

it("builds the types of other modules imported by module tests first", () => {
  const { tasks } = JSON.parse(readFileSync(join(ROOT, "turbo.json"), "utf8"));
  const missing = new Set<string>();
  for (const { dir, manifest } of packages) {
    if (!manifest.name.startsWith("@evmcrispr/module-")) continue;
    // A package dependency on a downstream module would introduce a cycle.
    const buildFirst: string[] =
      tasks[`${manifest.name}#type-check`]?.dependsOn ?? [];
    const named = new Set([
      manifest.name,
      ...Object.keys({
        ...manifest.dependencies,
        ...manifest.devDependencies,
        ...manifest.peerDependencies,
      }),
    ]);
    for (const file of new Bun.Glob("test/**/*.{ts,tsx}").scanSync(dir))
      for (const name of imported(join(dir, file)))
        if (
          name.startsWith("@evmcrispr/module-") &&
          !named.has(name) &&
          !buildFirst.includes(`${name}#types`)
        )
          missing.add(`${manifest.name} imports ${name} in ${file}`);
  }
  expect([...missing].sort()).toEqual([]);
});
