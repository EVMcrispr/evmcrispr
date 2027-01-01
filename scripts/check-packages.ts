/** After build, try the actual public packages from outside the workspace.
 * Only third-party dependencies come from the local install. No registry,
 * credentials, wallet or network needed. */
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { $, Glob } from "bun";

const root = resolve(import.meta.dir, "..");
const tmp = mkdtempSync(join(tmpdir(), "evmcrispr-pack-"));
const entries: string[] = [];
const modules = join(tmp, "node_modules");

async function pack(dir: string) {
  const { name, private: internal } = await Bun.file(
    join(dir, "package.json"),
  ).json();
  if (internal) return;
  const installed = join(modules, name);
  mkdirSync(installed, { recursive: true });
  const archive = join(tmp, "package.tgz");
  await $`bun pm pack --ignore-scripts --filename ${archive}`.cwd(dir).quiet();
  await $`tar -xzf ${archive} --strip-components=1 -C ${installed}`;
  const pkg = await Bun.file(join(installed, "package.json")).json();
  for (const [dep, range] of Object.entries({
    ...pkg.dependencies,
    ...pkg.peerDependencies,
    ...pkg.optionalDependencies,
  })) {
    assert(
      !String(range).startsWith("workspace:"),
      `${name} depends on ${dep} via ${range}`,
    );
    if (dep.startsWith("@evmcrispr/") || dep === "evmcrispr") continue;
    const source = join(dir, "node_modules", dep);
    if (!existsSync(source)) continue;
    const link = join(installed, "node_modules", dep);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(realpathSync(source), link, "dir");
  }
  for (const [key, entry] of Object.entries(pkg.exports)) {
    const paths = (
      typeof entry === "string" ? { import: entry } : entry
    ) as Record<string, string>;
    // Expand wildcard exports against the sources, so a missing build
    // output cannot make the corresponding test disappear.
    const source = paths.bun ?? paths.import;
    const files = [...new Glob(source.slice(2)).scanSync(dir)];
    assert(files.length, `${name} has no sources for ${key}`);
    for (const file of files) {
      const match = key.includes("*") ? basename(file, extname(file)) : "";
      const specifier = name + key.slice(1).replace("*", match);
      for (const path of Object.values(paths)) {
        const target = path.replace("*", match);
        assert(
          existsSync(join(installed, target)),
          `${specifier} is missing ${target}`,
        );
      }
      // Monaco needs a browser and a CSS loader. The CLI runs separately.
      if (
        /\.[jt]sx?$/.test(paths.import) &&
        specifier !== "evmcrispr" &&
        specifier !== "@evmcrispr/editor/monaco"
      )
        entries.push(specifier);
    }
  }
}

try {
  for (const manifest of new Glob("{packages,modules}/*/package.json").scanSync(
    root,
  ))
    await pack(dirname(join(root, manifest)));
  await Bun.write(join(tmp, "entries.json"), JSON.stringify(entries));
  await Bun.write(
    join(tmp, "check.mjs"),
    Bun.file(join(import.meta.dir, "packed-imports.mjs")),
  );
  for (const enabled of ["false", "true"])
    await $`VITE_PUBLIC_EXPERIMENTAL=${enabled} node check.mjs`.cwd(tmp);
  const consumer = join(tmp, "consumer.mts");
  // The editor and AI additionally require host-specific React, Monaco
  // and provider typings. Check every other entry with strict library checks.
  const imports = entries
    .filter((name) => !/^@evmcrispr\/(editor|ai)(\/|$)/.test(name))
    .map((name, i) => `import * as entry${i} from ${JSON.stringify(name)};`);
  const cases = await Bun.file(
    join(import.meta.dir, "packed-consumer.ts"),
  ).text();
  await Bun.write(consumer, [cases, ...imports].join("\n"));
  for (const mode of ["nodenext", "preserve"])
    await $`tsc --ignoreConfig --noEmit --strict --module ${mode} --target esnext ${consumer}`;
  console.log(
    `Checked ${entries.length} Node imports, documentation, CLI validation and TypeScript consumers`,
  );
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
