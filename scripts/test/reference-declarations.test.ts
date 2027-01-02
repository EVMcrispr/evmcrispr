import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "../..");
const reference = resolve(root, "../evml-reference");

// Standalone checkouts have no sibling reference repository.
test.skipIf(!existsSync(reference))(
  "evml-reference has the declarations of every module and chain",
  () => {
    const expected = join(reference, "cases/declarations");
    const generated = mkdtempSync(join(tmpdir(), "evml-declarations-"));
    try {
      execFileSync(
        process.execPath,
        ["packages/modules/scripts/declarations.ts", generated],
        { cwd: root },
      );
      const files = readdirSync(generated).sort();
      expect(readdirSync(expected).sort()).toEqual(files);
      for (const file of files) {
        expect(readFileSync(join(expected, file), "utf8"), file).toBe(
          readFileSync(join(generated, file), "utf8"),
        );
      }
    } finally {
      rmSync(generated, { recursive: true, force: true });
    }
  },
  30000,
);
