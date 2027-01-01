# One Live Definition Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `@x` is derived from `def @x!` only when both mean the same, and tests hold that and its number of requests.

**Architecture:** The mechanism (S31) exists and does not change. Six helpers gain the `facesDiffer` string that it already reads, the parity harness requires that string wherever a test declares a different answer, and a script test counts requests on a fake transport.

**Tech Stack:** TypeScript, Bun test, viem, Anvil for the integration suites.

**Spec:** `docs/superpowers/specs/2026-12-30-one-live-definition-design.md`

## Global Constraints

- A helper is marked only when both forms can succeed with a different answer (OL1), never because one fails (OL2).
- `_generated.ts` is ignored by git and never edited. Run `bun run build` first: on 2026-12-30 those of `token`, `governor` and `proxies` were older than their `.evml` files.
- Commits are single short lines, without co-authors, and nothing is pushed.
- `docs/evml/module-design.md` is the owner's and not in git: edit it, do not commit it.

## Review Focus

- A marked helper reached through a second definition: refused too, naming the helper (Task 1).
- A script with its own `def @x` beside `def @x!` over a marked helper: works (Task 1).
- `@ens:owner!` and `@ens:addr!` in a definition: still give the plain form (Task 1).
- A proxy whose getter disagrees with its storage: the test shows two answers, not a revert (Task 2).
- The same read twice in one run: the block is asked once (Task 3).

---

### Task 1: Mark the six helpers

**Files:**
- Modify: `modules/proxies/src/helpers/{admin,beacon,implementation}.ts`, `modules/std/src/helpers/{sigValid,abi.decodeCall}.ts`, `modules/safe/src/helpers/modules.ts`
- Modify: `docs/superpowers/specs/2026-12-30-evml-spec-design.md` (S31), `AGENTS.md` (On-chain helpers), `CHANGELOG.md` (Unreleased)
- Test: `scripts/test/faces-differ.test.ts` (new)

**Interfaces:**
- Consumes: `facesDiffer?: string` of `defineHelper`; diagnostic code `no-plain-form`.
- Produces: the six marks, which Task 2 requires.

- [ ] **Step 1: Write the failing test.** Build `evml` as `scripts/test/evml-files.test.ts` does. `codes(source)` is the `code` of each diagnostic of `evml.script(source).validate()`. With `C = "0x2222222222222222222222222222222222222222"`:

```ts
const DIFFER = [
  ["proxies", "[c!: address] address @proxies:admin!($c!)", C],
  ["proxies", "[c!: address] address @proxies:beacon!($c!)", C],
  ["proxies", "[c!: address] address @proxies:implementation!($c!)", C],
  ["safe", "[c!: address] any @safe:modules!($c!)", C],
  ["", '[s!: bytes] bool @sigValid!(@me "hello" $s!)', "0x00"],
  ["", "[d!: bytes] address @abi.decodeCall!($d! transfer(address,uint256) [$ _])", "0x00"],
];
const SAME = [
  ["ens", "[] address @ens:owner!(vitalik.eth)", ""],
  ["ens", "[] address @ens:addr!(vitalik.eth)", ""],
];
// source: `${module && `load ${module}\n`}def @f! ${definition}\nprint @f(${arg})`
// DIFFER: codes contain "no-plain-form".  SAME: they do not.
// Through another: `def @g! [c!: address] address @f!($c!)` + `print @g(C)`
//   contains "no-plain-form", and its message contains "@proxies:admin".
// With `def @f [c: address] address $c` added: does not contain it.
```

- [ ] **Step 2:** `bun run build && bun test ./scripts/test/faces-differ.test.ts`. Expected: the six of `DIFFER` and "through another" fail, the rest pass.
- [ ] **Step 3: Add the marks**, below each `compileDescription`:

| Helper | `facesDiffer` |
|---|---|
| `admin`, `beacon`, `implementation` | `"off-chain it reads the storage of the proxy, and on-chain it asks the contracts"` |
| `sigValid` | `"off-chain it checks only the key of the signer, and on-chain it asks a signer that is a contract"` |
| `modules` | `"off-chain it is all the modules, and on-chain the first page of them"` |
| `abi.decodeCall` | `"off-chain it is the whole call, and on-chain one of its arguments"` |

- [ ] **Step 4: Write the rule down.** Add to S31: "It means something else when both can succeed with a different answer, not when one fails where the other says that there is nothing." Say the same in one bullet of `AGENTS.md`, naming `facesDiffer`. In `CHANGELOG.md`, name the six helpers.
- [ ] **Step 5:** `bun run build && bun test ./scripts/test`. Expected: PASS, `evml-files.test.ts` included.
- [ ] **Step 6: Commit** `evml: six more helpers say that they mean something else without !`

### Task 2: A declared difference needs its mark

**Files:**
- Modify: `packages/test-utils/src/onchain/describeParity.ts`
- Test: `modules/proxies/test/integration/helpers/parity.test.ts`, `modules/lang/test/integration/helpers/parity-records.test.ts`

**Interfaces:**
- Consumes: the marks of Task 1. `helpers[name].load()` resolves to a module whose `default` is the helper, with `facesDiffer` on it.

- [ ] **Step 1: Add three `diverges` cases to `proxies`.** One mock for each helper, at `0x…5a1703`, `…5a1704` and `…5a1705`: `installConstantMock` returns the encoded address `TOKEN_DISTRO`, and `anvil_setStorageAt` puts `GNO` in `ADMIN_SLOT`, `BEACON_SLOT` or `IMPLEMENTATION_SLOT` of `src/utils`. Only the first has an admin slot. Expect `run.v` to be `GNO` and `chain.v` to be `TOKEN_DISTRO`, compared in lower case.
- [ ] **Step 2: Require the mark.** In the `diverges` branch, after the check of `compileDescription`, load the helper and fail without `facesDiffer`: `` `@${c.helper} gives another answer on-chain and does not say so: add facesDiffer` ``. Add it to the rules in the comment of `describeParity`.
- [ ] **Step 3: See the check fail.** Remove the mark of `admin.ts`, rebuild, run `bun test:integration proxies`: the admin case fails with that message. Put it back.
- [ ] **Step 4: Settle the records of `lang`,** whose descriptions say that names travel as digests. Add a case for `@keys` of a zip of a live `string[]` with a live `uint256[]`, `decodeAs: "string[]"`. If the answers agree, keep the case and correct the `compileDescription` of `keys`. If not, declare it with `diverges` and mark `keys` with `"off-chain it is the names, and on-chain their digests"`.
- [ ] **Step 5:** `bun test:integration proxies std ens lang safe`. Expected: PASS.
- [ ] **Step 6: Commit** `test-utils: a parity test that declares a difference needs facesDiffer`

### Task 3: Hold the number of requests

**Files:**
- Test: `scripts/test/plain-form-reads.test.ts` (new)

- [ ] **Step 1: Write the test.** `requests(script): Promise<string[]>` runs it with a new `Interpreter` from `packages/core/src`, `acl` registered, chain 1 and account `ME`, over a viem `custom` transport that records each method. It answers `eth_getBlockByNumber` with block 9 and `eth_call` with `(address, uint48)` = `(ME, 7)`, and throws for any other method. The expected values are those of OL4:

```ts
const READ = ["eth_getBlockByNumber", "eth_call"];
const cases: [string, string[]][] = [
  ["print @num(1 + 2)", []],
  ["def @double! [x!: number] number @calc!($x! * 2)\nprint @double(21)", []],
  [`load acl\nbatch !(\n  exec ${C} "f()"\n  assert @acl:owner!(${C}) == @me\n)`, []],
  [`load acl\nprint @acl:owner(${C})`, READ],
  [`load acl\nprint @bool(@acl:pendingDefaultAdmin(${C}) == @me)`, READ],
  [`load acl\ndef @o! [c!: address] address @acl:owner!($c!)\nprint @o(${C})`, READ],
];
// And: the block is asked once by a script that prints @acl:owner(C) twice.
```

- [ ] **Step 2: Run it.** `bun test ./scripts/test/plain-form-reads.test.ts`. Expected: PASS at once, since it holds what is there.
- [ ] **Step 3: See it fail.** Give the `acl` helper `owner.evml` a second read, rebuild `acl`, run it: the cases of `owner` fail. Undo it and rebuild.
- [ ] **Step 4: Commit** `test: how many requests a read in EVML makes`

### Task 4: The reference and the module survey

**Files:**
- Modify: `~/Projects/evml-reference/cases/declarations/*.txt` (written by a script), `docs/evml/module-design.md`

- [ ] **Step 1:** `bun packages/modules/scripts/declarations.ts ~/Projects/evml-reference/cases/declarations`. Expected in its `git diff`: ` differs` on the marked helpers. Report any other change and leave it out.
- [ ] **Step 2:** `cargo test` in `~/Projects/evml-reference`. Expected: PASS. Commit there `Six more helpers differ without !`.
- [ ] **Step 3: Update `module-design.md`:**
  - Status: built and merged into the local `next`. 23 definitions are in EVML: 13 of `acl`, 7 of `token`, 2 of `governor`, 1 of `proxies`.
  - "Where the EVML of a module lives" and "What the user sees": in the present, not "in the design".
  - "One definition, two evaluation times": rule S31 with OL1 and OL2, not a proposal.
  - The table of requests: OL4, and that repeated reads are not shared yet.
  - "Migration checks" and "To EVML": what was moved, and that the rest stays in TypeScript.
- [ ] **Step 4: Final check.** `bun test:unit`, `bun test:integration proxies std ens lang safe acl` and `biome check .`. Expected: PASS. Leave `module-design.md` uncommitted.
