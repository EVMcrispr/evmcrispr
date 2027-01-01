import { describe, expect, it } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createEvml } from "../../packages/core/src";
import { namesIn } from "../../packages/sdk/scripts/evml-files";

// Codegen checks the shape of each file of a module that is written in EVML.
// Here each is checked as the editor checks a script, warnings too.
const MODULES = resolve(import.meta.dir, "../../modules");

const modules = readdirSync(MODULES).filter((name) =>
  existsSync(join(MODULES, name, "src/index.ts")),
);
const evml = createEvml().use(
  ...modules
    .filter((name) => name !== "std")
    .map((name) => ({
      name,
      load: () => import(join(MODULES, name, "src/index.ts")),
    })),
);

const files = modules.flatMap((module) =>
  ["commands", "helpers"].flatMap((kind) =>
    namesIn(join(MODULES, module, "src", kind))
      .filter((file) => file.evml)
      .map(({ name }) => join(module, "src", kind, `${name}.evml`)),
  ),
);

describe("the files of modules in EVML", () => {
  it("are found", () => expect(files.length).toBeGreaterThan(0));
  for (const file of files)
    it(`${file} has no error and no warning`, async () => {
      const source = readFileSync(join(MODULES, file), "utf8");
      const { diagnostics } = await evml.script(source).validate();
      // The file defines the module that the registry has: that is its point.
      expect(
        diagnostics.filter(({ code }) => code !== "module-shadows-registered"),
      ).toEqual([]);
    });
});
