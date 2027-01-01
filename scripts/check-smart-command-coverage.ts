/** Every command must have an explicit atomic/runtime classification. */
import { readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { namesIn } from "../packages/sdk/scripts/evml-files";
import inventory from "./smart-command-inventory.json";

const seen = new Set<string>();
for (const module of await readdir(new URL("../modules", import.meta.url))) {
  const dir = new URL(`../modules/${module}/src/commands/`, import.meta.url);
  for (const { name: file, evml } of namesIn(fileURLToPath(dir))) {
    const name = `${module}/${file}`;
    seen.add(name);
    const entry = inventory[name as keyof typeof inventory];
    if (!entry)
      throw new Error(`Classify ${name} in smart-command-inventory.json`);
    const { default: command } = evml
      ? await (await import(new URL("../_generated.ts", dir).href)).commands[
          file
        ].load()
      : await import(new URL(`${file}.ts`, dir).href);
    if (command.smartSupport?.kind !== entry.kind)
      throw new Error(`${name}: inventory does not match command metadata`);
    if (entry.kind !== "runtime" && !command.smartSupport.reason)
      throw new Error(
        `${name}: static/incompatible commands require a concrete reason`,
      );
    if (
      entry.kind === "runtime" &&
      ![...command.argDefs, ...command.optDefs].some((field) => field.runtime)
    )
      throw new Error(`${name}: runtime classification has no runtime fields`);
  }
}
for (const name of Object.keys(inventory))
  if (!seen.has(name))
    throw new Error(`Remove stale smart command inventory entry ${name}`);
console.log(`Smart-batch classifications verified for ${seen.size} commands.`);

const { SOURCE_NAMES } = await import("../modules/swaps/src/sources");
const { ADAPTERS: lending } = await import(
  "../modules/lending/src/adapters/registry"
);
const { ADAPTERS: bridges } = await import(
  "../modules/bridges/src/adapters/registry"
);
const { ADAPTERS: governance } = await import(
  "../modules/aragonosx/src/plugins/registry"
);
const { default: adapterInventory } = await import(
  "./smart-adapter-inventory.json"
);
const adapters = [
  ...SOURCE_NAMES.map((name) => `swaps/${name}`),
  ...Object.values(lending).map((a) => `lending/${a.name}`),
  ...Object.values(bridges).map((a) => `bridges/${a.name}`),
  ...governance.map((a) => `aragonosx/${a.id}`),
];
for (const name of adapters) {
  const entry = adapterInventory[name as keyof typeof adapterInventory];
  if (!entry)
    throw new Error(`Classify adapter ${name} in smart-adapter-inventory.json`);
  if (entry.kind !== "runtime" && !("reason" in entry))
    throw new Error(`${name} requires a concrete restriction`);
  if (!(await Bun.file(new URL(`../${entry.tests}`, import.meta.url)).exists()))
    throw new Error(`${name} lacks its declared smart-batch tests`);
}
for (const name of Object.keys(adapterInventory))
  if (!adapters.includes(name)) throw new Error(`Remove stale adapter ${name}`);
console.log(
  `Smart-batch classifications verified for ${adapters.length} adapters.`,
);
