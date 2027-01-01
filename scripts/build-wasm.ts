#!/usr/bin/env bun
/**
 * Builds the revm-sim Rust crate to WebAssembly and drops the artifacts into
 * modules/sim/src/lib/revm/pkg, which is committed to git so CI and
 * contributors don't need a Rust toolchain. Re-run after changing the crate.
 *
 * Requires: rustup target wasm32-unknown-unknown + wasm-pack.
 *
 * Usage: bun scripts/build-wasm.ts [--check]
 *   --check builds to a temp dir and exits 1 if the committed artifacts are
 *   stale (for a future Rust CI job).
 *
 * This script sets CARGO_ENCODED_RUSTFLAGS to remap dependency paths, which
 * can override rustflags in Cargo config files. Supply custom flags through
 * CARGO_ENCODED_RUSTFLAGS, RUSTFLAGS, CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS
 * or CARGO_BUILD_RUSTFLAGS (first set wins).
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const CRATE = join(ROOT, "modules/sim/rust");
const PKG = join(ROOT, "modules/sim/src/lib/revm/pkg");
const check = process.argv.includes("--check");

const outDir = check ? join(tmpdir(), `revm-sim-pkg-${process.pid}`) : PKG;

// Rust embeds dependency source locations in panic messages. Give the
// Cargo registry a stable path so --check works across different homes.
const env = { ...process.env };
const cargoHome = resolve(CRATE, env.CARGO_HOME || join(homedir(), ".cargo"));
const plainFlags =
  env.RUSTFLAGS ??
  env.CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS ??
  env.CARGO_BUILD_RUSTFLAGS;
const flags =
  env.CARGO_ENCODED_RUSTFLAGS ?? plainFlags?.trim().split(/\s+/).join("\x1f");
env.CARGO_ENCODED_RUSTFLAGS = [flags, `--remap-path-prefix=${cargoHome}=/cargo`]
  .filter(Boolean)
  .join("\x1f");

const res = spawnSync(
  "wasm-pack",
  ["build", "--target", "web", "--release", "--no-pack", "--out-dir", outDir],
  { cwd: CRATE, stdio: "inherit", env },
);
if (res.error || res.status !== 0) {
  console.error(
    "wasm-pack build failed. Is wasm-pack installed? (cargo install wasm-pack)",
  );
  process.exit(res.status ?? 1);
}

// wasm-pack drops a .gitignore that would hide the committed artifacts.
const gitignore = join(outDir, ".gitignore");
if (existsSync(gitignore)) unlinkSync(gitignore);

if (check) {
  let stale = false;
  for (const file of readdirSync(outDir)) {
    const fresh = readFileSync(join(outDir, file));
    const committed = existsSync(join(PKG, file))
      ? readFileSync(join(PKG, file))
      : null;
    if (!committed || !fresh.equals(committed)) {
      console.error(`stale artifact: ${file}`);
      stale = true;
    }
  }
  rmSync(outDir, { recursive: true, force: true });
  process.exit(stale ? 1 : 0);
}

console.log(`Built revm-sim wasm into ${PKG}`);
