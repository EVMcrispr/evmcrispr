# EVML version 1 in TypeScript: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The TypeScript implementation follows the approved EVML spec, starting with the cases where what is sent isn't what was written.

**Architecture:** Checks that can be decided from the text live in `packages/core/src/analysis`, and those that decide what is sent are also enforced where the action is built (SDK encoders, `defineCommand`, interpreter), so a host that skips the analysis is protected too. Known reads are fixed to one block in the transport the host's clients share, so no module changes. Forms marked "warn" in section 6 keep their meaning and give a warning.

**Tech Stack:** TypeScript 7, Bun test, arcsecond, viem, Biome.

**Spec:** `docs/superpowers/specs/2026-12-30-evml-spec-design.md`. Execution: native, in the worktree `.claude/worktrees/evml-v1`, branch `evml-v1`, never pushed. Commits are single short lines.

## Global Constraints

- "Warn": the old form keeps its meaning for one minor release and the warning says what to write (section 6).
- D25 and D26 ship in the same commit.
- Error wording is free; diagnostic codes are stable and kebab-case.
- `_generated.ts` is never edited by hand. A name is exported from an SDK entry only when something outside the SDK uses it.
- `docs/evml/conformance.json` keeps today's result as `before` for each case that changes (K2a).
- The language version is `1`; a link without one predates it (R1, R3).

## Review Focus

- A number with decimals reached through a list or a `set` in an earlier block: rejected as if written in place (Task 2).
- A tuple given one value too few, not only one too many: refused, naming both counts (Task 1).
- `1INCH`, `0.8.28`, `2025-01-01`, `0x`: stay text, no warning (Task 3).
- An emoji joined with U+200D inside a string: accepted; the same character in a name: rejected (Task 3).
- A node that no longer has the window's block: the read is refused, never answered from another block (Task 9).

---

### Task 1: What is sent is what was written (D11, D17, D18, D19, D22, D23)

**Files:** Modify `packages/sdk/src/utils/{encoders,defineCommand,args}.ts`, `modules/std/src/commands/def.ts`, `modules/std/src/helpers/_expr.ts`, `packages/core/src/errors/captureStructure.ts`, `packages/core/src/analysis/index.ts`. Test `packages/sdk/test/unit/encoders.test.ts`, `packages/core/test/unit/evml/version1.test.ts` (new).

**Interfaces:** Produces `checkOpts(c, validOpts)` that throws for unknown and repeated options, always called; `CaptureIssueCode` gains `"event-capture-with-required-failure"` and `"event-capture-in-block"`.

- [ ] Failing tests: `encodeSignatureCall("f(uint256)", [1n, 2n])` throws `/expects 1 argument/`; `f((uint256,address))` with one or three values throws; with `[owner, owner]` throws `/number/`; `f(bytes[])` with `["abc"]` throws; `f(uint256[])` with `["0x10"]` throws. Scripts: `send @me --value 1 --value 2`, `set $x 1 --bogus 2`, a definition call with `--bogus 1`, `send @me -> Amount(uint256) [$a] -!> $failed`, and `set $o "-"` + `print @num(5 $o 2)` are refused.
- [ ] Run, see them fail. Implement. Run, see them pass, with the whole `sdk`, `core` and `std` unit suites.
- [ ] Commit `evml: extra arguments, repeated options and mixed captures are refused`.

### Task 2: Whole numbers (D25, D26)

**Files:** Modify `packages/sdk/src/utils/Num.ts` (`toBigInt(): bigint` truncates), create `packages/core/src/analysis/writtenDecimals.ts`, modify `analysis/index.ts`, and the interpreter so that a script run without the analysis is checked too.

**Interfaces:** Produces `writtenDecimals(node: Node, lastSet: (name: string) => Node | undefined): Num | undefined`: the number a node writes with decimals, by V21. Code `"decimals-without-unit"`.

- [ ] Failing tests: `@num($b * 2 / 3)` with `$b` 1000 sends 666; `@num(5 / 2)` sends 2; `2.5`, `123456.78`, `1000000.1`, `@num(2.5)`, `@num("2.5")`, `set $x 2.5` then `$x`, and `[2.5]` for `uint256[]` are errors that contain `@token:amount(`; `1.5e18`, `0.5h`, `1000e18/mo` are not; text `"2.5"` is refused at the call; `print 2.5` is fine.
- [ ] Implement, run `sdk`, `core`, `std`, `token` suites, commit `evml: a number is truncated by the contract call, and one written with decimals needs its unit`.

### Task 3: Characters and literals (D9, D10, D24, D28, D30, D31)

**Files:** Modify `packages/core/src/parsers/{utils,comment,block,script}.ts`, `parsers/primaries/literals/{hexadecimal,heredoc}.ts`, `analysis/index.ts`. Create `packages/core/src/parsers/characters.ts`.

**Interfaces:** Produces `hiddenCharacters(script: string): { index: number; codePoint: number }[]`, the characters of G2a, allowing U+200D and U+FE0F in strings, heredocs and comments.

- [ ] Failing tests: comments after `(`, in a list and in a helper; tab and U+00A0 as blanks; `$x\u200b`, a U+202E in a comment and in a string are errors that name the code point; `0x123` is an error; `1e-3` and `1_000` give a warning `number-form` and stay text; a heredoc opens on a `\r\n` line; `set $x [1 _]` is an error.
- [ ] Implement, run the `core` suite and the parser fuzz tests, commit `evml: comments end any line, tabs are blanks, hidden characters are refused`.

### Task 4: `else` and `else if` (D29)

**Files:** Modify `packages/core/src/parsers/command.ts` (the tree of `if c (A) else if d (B) else (C)` is that of the nested form), `modules/std/src/commands/if.{ts,md}`.

- [ ] Failing tests: `else`, `else if` chains and the old two-block form give the same tree; `else` at the start of a line says where it goes; `else` after a command other than `if` is an error.
- [ ] Implement, commit `if: else and else if`.

### Task 5: Definitions (D12, D20, D21, D27)

**Files:** Modify `modules/std/src/commands/def.ts`, `packages/sdk/src/utils/parseSignature.ts`, `packages/core/src/analysis/index.ts`.

- [ ] Failing tests: `[--o: number]` is `$o` in the body; stray text and repeated names in a signature warn (`def-signature`); `@id(hello)` warns (`def-argument-type`); a body that reads a parameter of its caller warns (`caller-variable`); `@second(1 $x)` warns (`caller-scope`), all with today's result unchanged.
- [ ] Implement, commit `def: options can be read, and signatures are checked`.

### Task 6: Live names (D1 to D6)

**Files:** Modify `modules/std/src/commands/{set,if,loop,def}.ts`, `packages/core/src/parsers/capture.ts`, `analysis/index.ts`, `packages/sdk/src/BindingsManager.ts`.

- [ ] Failing tests: the spec's `batch !(` example with `$assets!` runs; `-> [$x]` and a live `set $x` warn `live-name` with the new form; `$x` and `$x!` together are an error; a live variable of an `if` is readable until the `!( )` ends; assigning an outer name in a live branch, and a name hidden by a loop variable or parameter, are errors.
- [ ] Implement, commit `evml: live variables are written with a !`.

### Task 7: Captured kinds, overloads, limits (D8, D13, D14)

**Files:** Modify `packages/core/src/utils` capture binding, call expression resolution, `modules/std/src/commands/loop.ts`.

- [ ] Failing tests: `$amount > 0` works after an event capture; an overload is chosen by the number of arguments and refused when several fit; the 10,001st pass of `loop $x of` is refused.
- [ ] Implement, commit `evml: captured numbers are numbers`.

### Task 8: Rules checked before anything is sent (D16)

**Files:** Modify `packages/core/src/interpreter/Interpreter.ts`; create `packages/core/src/analysis/rules.ts`, the text-only rules shared by the analysis and the interpreter (G8, V20, S6, X5, C11, placement of `break`, `continue`, `return`).

- [ ] Failing test: a script whose second line breaks one of those rules sends nothing.
- [ ] Implement, commit `evml: a script that breaks a rule sends nothing`.

### Task 9: One block for all known reads (D7, D15)

**Files:** Create `packages/core/src/interpreter/window.ts`; modify `Interpreter.ts`.

**Interfaces:** Produces `class ReadWindow { transport(chainId, inner): Transport; close(chainId): void; blocks(): WindowBlock[] }`. The transport rewrites the block parameter of `eth_call`, `eth_getBalance`, `eth_getCode`, `eth_getStorageAt`, `eth_getTransactionCount` when it is absent or `latest`, to `{ blockHash }`.

- [ ] Failing tests, with a scripted transport: two reads ask for one hash; a read after a send opens a new window at or after the receipt's block; a helper and a `::` call share it; a node that answers "unknown block" makes the read fail and no other block is tried; a chain without `eth_getBlockByNumber` support in a fork still works.
- [ ] Implement, run the integration suites of `std`, `token`, `sim`, `safe`, `vault`, commit `evml: the reads made for a transaction come from one block`.

### Task 10: Links carry the language version (R1 to R3)

**Files:** Modify `packages/sdk/src/utils/shareEnvelope.ts`, `apps/evmcrispr-terminal/src/space/links.ts`.

**Interfaces:** Produces `LANGUAGE_VERSION = 1` and `SharePayload.language?: number`, inside the encrypted payload.

- [ ] Failing tests: a new share decrypts with `language: 1`; one without it decrypts with `undefined`; one with `2` is refused with "needs a newer EVMcrispr".
- [ ] Implement, commit `share: links say the language version of the script`.

### Task 11: Conformance, docs and full verification

- [ ] `docs/evml/conformance.json`: each changed case keeps today's result as `before` and gets the new one. Docs: `if`, `def`, `set`, `loop`, the language pages, `AGENTS.md` (`Num.toBigInt()` line), changelog.
- [ ] `bun run type-check`, `biome check .`, `bun run validate-docs`, `bun run test:unit`, `bun run test:integration`: all pass.

## Not in this plan

The Rust reference, its WASM build in EVMcrispr, and the benchmark have their own plan, written once this one is done.
