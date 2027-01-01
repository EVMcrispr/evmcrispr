import { expect, test } from "bun:test";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("the command reference includes transaction options imported from std and the SDK", () => {
  // Generate into a disposable reference tree so this test never rewrites a checkout.
  const root = resolve(import.meta.dir, "../..");
  const dir = mkdtempSync(join(tmpdir(), "evmcrispr-docs-"));
  try {
    for (const dep of ["packages", "node_modules"])
      symlinkSync(join(root, dep), join(dir, dep), "dir");
    mkdirSync(join(dir, "apps/evmcrispr-website/public"), { recursive: true });
    mkdirSync(join(dir, "scripts"));
    const script = "scripts/generate-docs.ts";
    copyFileSync(join(root, script), join(dir, script));
    for (const mod of ["std", "contracts"]) {
      for (const path of ["src", "package.json"]) {
        const part = join("modules", mod, path);
        cpSync(join(root, part), join(dir, part), { recursive: true });
      }
    }

    const result = Bun.spawnSync([process.execPath, script], { cwd: dir });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    for (const [mod, name] of [
      ["std", "exec"],
      ["std", "send"],
      ["contracts", "deploy"],
    ]) {
      const doc = readFileSync(
        join(dir, "modules", mod, "src/commands", `${name}.md`),
        "utf8",
      );
      for (const opt of [
        "from",
        "nonce",
        "gas",
        "max-fee-per-gas",
        "max-priority-fee-per-gas",
      ])
        expect(doc).toContain(`| \`--${opt}\` |`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
