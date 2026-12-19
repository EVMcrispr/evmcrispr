import { expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "../..");
const sdk = join(root, "packages/sdk");

it("a module is written with the author entries of the SDK, not with the hosts' one", () => {
  const wrong = [
    ...new Bun.Glob("modules/*/src/**/*.ts").scanSync(root),
  ].filter((file) =>
    readFileSync(join(root, file), "utf8").includes('"@evmcrispr/sdk/host"'),
  );
  expect(wrong).toEqual([]);
});

it("no name is exported by two entries of the SDK", async () => {
  const { exports } = await Bun.file(join(sdk, "package.json")).json();
  const seen = new Map<string, string>();
  const twice: string[] = [];
  for (const [entry, { bun }] of Object.entries<{ bun: string }>(exports))
    for (const name of Object.keys(await import(join(sdk, bun)))) {
      if (seen.has(name)) twice.push(`${name}: ${seen.get(name)} and ${entry}`);
      seen.set(name, entry);
    }
  expect(twice).toEqual([]);
});
