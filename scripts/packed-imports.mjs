// Runs in a temporary directory containing the unpacked tarballs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { EXPERIMENTAL_MODULE_NAMES, MODULE_NAMES } from "@evmcrispr/modules";
import {
  getModuleOverview,
  listModules,
  loadFullDocs,
  loadHelperDocs,
} from "evmcrispr/lib/docs-loader";
import { validateEvml } from "evmcrispr/tools/validate-evml";
import entries from "./entries.json" with { type: "json" };

for (const name of entries) await import(name);
assert.equal((await validateEvml("set $x 3")).valid, true);
const visible = await listModules();
const full = await loadFullDocs();
const enabled = process.env.VITE_PUBLIC_EXPERIMENTAL === "true";
for (const name of MODULE_NAMES) {
  const expected = enabled || !EXPERIMENTAL_MODULE_NAMES.includes(name);
  assert.equal(visible.includes(name), expected, name);
  assert.equal(Boolean(await getModuleOverview(name)), expected, name);
  assert.equal(full.includes(`# ${name} module\n`), expected, name);
}
assert.equal(
  Boolean(await loadHelperDocs("acl", "owner")),
  visible.includes("acl"),
);

// A pipe can hold less than the symbol table. Check the end of the JSON
// for both the success and the nonzero exit path.
const input = Array.from({ length: 1000 }, (_, i) => `set $x${i} 3`).join("\n");
const result = spawnSync(
  process.execPath,
  ["node_modules/evmcrispr/dist/bin.js", "validate", "-"],
  {
    input: enabled ? input : `${input}\nunknowncommand`,
    encoding: "utf8",
  },
);
if (result.error) throw result.error;
assert.equal(result.status, enabled ? 0 : 1, result.stderr);
assert.equal(JSON.parse(result.stdout).valid, enabled);
