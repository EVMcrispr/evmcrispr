import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { envFilePath } from "../anvil-config";

let dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
});

/** A main checkout at `<tmp>/main` with a worktree at `<tmp>/main/wt`, laid
 *  out as git lays them out. */
function checkouts() {
  const tmp = mkdtempSync(join(tmpdir(), "env-file-"));
  dirs.push(tmp);
  const main = join(tmp, "main");
  const worktree = join(main, "wt");
  const gitDir = join(main, ".git", "worktrees", "wt");
  mkdirSync(gitDir, { recursive: true });
  mkdirSync(worktree);
  writeFileSync(join(worktree, ".git"), `gitdir: ${gitDir}\n`);
  writeFileSync(join(gitDir, "commondir"), "../..\n");
  return { main, worktree };
}

test("the checkout's own .env comes first", () => {
  const { main, worktree } = checkouts();
  writeFileSync(join(main, ".env"), "A=1\n");
  writeFileSync(join(worktree, ".env"), "A=2\n");
  expect(envFilePath(worktree)).toBe(join(worktree, ".env"));
  expect(envFilePath(main)).toBe(join(main, ".env"));
});

test("a worktree without one reads the main checkout's", () => {
  const { main, worktree } = checkouts();
  writeFileSync(join(main, ".env"), "A=1\n");
  expect(envFilePath(worktree)).toBe(join(main, ".env"));
});

test("none when neither has one", () => {
  const { main, worktree } = checkouts();
  expect(envFilePath(worktree)).toBeUndefined();
  expect(envFilePath(main)).toBeUndefined();
});
