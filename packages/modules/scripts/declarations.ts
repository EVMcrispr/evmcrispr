#!/usr/bin/env bun
/**
 * Writes what each module declares as text, one file per module: all that
 * another implementation of EVML needs to know of a module (rule H4).
 *
 * Usage: bun packages/modules/scripts/declarations.ts <folder>
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ArgDef, ConfigDef, OptDef } from "@evmcrispr/sdk";
import { chainIdForName, chainNames } from "@evmcrispr/sdk";
import type { NormalizedDeclaredErrors } from "@evmcrispr/sdk/host";
import { moduleEntries } from "../src/_generated";

const folder = process.argv[2];
if (!folder) throw new Error("say in which folder to write them");
mkdirSync(folder, { recursive: true });

const typeOf = (def: ArgDef | OptDef): string => [def.type].flat().join("|");

const field = (def: ArgDef | OptDef, written: string): string =>
  [
    `  ${written}: ${typeOf(def)}`,
    def.runtime ? "live" : "",
    def.fractional ? "decimals" : "",
    "namedOnly" in def && def.namedOnly ? "named" : "",
  ]
    .filter(Boolean)
    .join(" ");

const args = (defs: readonly ArgDef[]): string[] =>
  defs.map((def) =>
    field(
      def,
      def.rest ? `...${def.name}` : def.optional ? `[${def.name}]` : def.name,
    ),
  );

const errors = (declared: NormalizedDeclaredErrors = {}): string[] =>
  Object.entries(declared).map(
    ([name, { fields }]) =>
      `  error ${name}(${fields.map((f) => `${f.name}: ${f.type}`).join(", ")})`,
  );

/** Everything is written, what is still experimental too. */
process.env.VITE_PUBLIC_EXPERIMENTAL = "true";
const { default: std } = await import("@evmcrispr/module-std");

const sorted = <T>(record: Readonly<Record<string, T>>): [string, T][] =>
  Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1));

const entries: any[] = [std];
for (const entry of moduleEntries as any[])
  entries.push(entry.load ? (await entry.load()).default : entry);

for (const Module of entries) {
  const about = new Module({});
  const lines = [`module ${Module.moduleName}`];
  for (const setting of (about.configs ?? []) as ConfigDef[])
    lines.push(
      `setting ${setting.name}: ${[setting.type].flat().join("|")}` +
        (setting.default === undefined ? "" : ` = ${setting.default}`),
    );
  for (const [name, load] of sorted<any>(Module.commandLoaders)) {
    const command = await load();
    const flags = [
      command.batchable === false && "alone",
      typeof command.batchable === "function" && "maybe-alone",
      command.smartSupport?.kind === "incompatible" && "not-smart",
      command.createsBatchContext && "collects",
      command.primaryCall !== undefined && `returns=${command.primaryCall}`,
    ].filter(Boolean);
    lines.push(["", `command ${name}`, ...flags].join(" ").trim());
    lines.push(...args(command.argDefs));
    lines.push(
      ...command.optDefs.map((def: OptDef) => field(def, `--${def.name}`)),
    );
    lines.push(...errors(command.errors));
  }
  for (const [name, load] of sorted<any>(Module.helperLoaders)) {
    const helper = await load();
    const type = [about.helperReturnTypes[name] ?? "any"].flat().join("|");
    const onchain = name.endsWith("!");
    const flags = [
      helper.batchable === false && !onchain && " reads",
      helper.countsOwnArgs && onchain && " own-args",
      helper.facesDiffer && !onchain && " differs",
    ]
      .filter(Boolean)
      .join("");
    lines.push(`helper ${name} -> ${type}${flags}`);
    const fields: ArgDef[] = about.helperArgDefs[name] ?? [];
    const compiled: ArgDef[] | undefined = onchain ? helper.args : undefined;
    lines.push(
      ...args(
        fields.map((field, i) => {
          const type = compiled?.[i]?.compileType;
          return type ? { ...field, type } : field;
        }),
      ),
    );
    lines.push(...errors(helper.errors));
  }
  writeFileSync(
    join(folder, `${Module.moduleName}.txt`),
    `${lines.join("\n")}\n`,
  );
}

// The names that a chain can be written with.
writeFileSync(
  join(folder, "chains.txt"),
  `${chainNames()
    .map((name) => `chain ${name} ${chainIdForName(name)}`)
    .join("\n")}\n`,
);
