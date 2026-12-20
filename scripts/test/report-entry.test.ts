import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const MODULES = resolve(import.meta.dir, "../../modules");

/** What no task can say: the parts of a TWAP, the chains of a fork. */
const DRAWN_BY_HAND = ["cow/src/commands/twap.ts", "sim/src/lib/fork-entry.ts"];

test("only a TWAP and a fork draw an entry by themselves", () => {
  const sources = readdirSync(MODULES).flatMap((module) =>
    readdirSync(join(MODULES, module, "src"), { recursive: true })
      .map((file) => `${module}/src/${file}`)
      .filter((file) => /\.tsx?$/.test(file)),
  );
  expect(sources.length).toBeGreaterThan(100);
  expect(
    sources
      .filter((file) =>
        /\breport\s*\.entry\(/.test(readFileSync(join(MODULES, file), "utf8")),
      )
      .sort(),
  ).toEqual(DRAWN_BY_HAND);
});
