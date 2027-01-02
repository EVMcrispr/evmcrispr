# EVML Value Model Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans for native execution or superpowers:subagent-driven-development for delegated execution. Track work with the checkboxes.

**Goal** — One typed result for evaluation, previews and execution, with live availability independent of the result kind.

**Architecture** — The SDK owns Data, Value and Live<T>. ABI metadata determines layout. Conversion to native JavaScript is a boundary operation. Start at resolution so the parity tests can detect kind loss throughout the remaining migration.

**Tech stack** — TypeScript, Bun, viem, Anvil and the Rust EVML reference.

**Spec** — [One Value model for EVML](../specs/2026-12-31-value-model-design.md)

## Global Constraints

- Use `Data = Num | Bool | Text | Address | Bytes | Data[]` and `Value = Data | Live<Data> | Value[]`.
- Use `Num | Live<Num>` for inputs permitting either. Keep signedness and units on Num.
- Preserve host bindings, worker messages, calldata, smart plan formats and the two parser grammars.
- Check tuple structure against the ABI. Keep named fields and EVML record order distinct.
- Maintain existing contract read guards, live batch scope, lazy selection and checked arithmetic.
- Keep generated files under codegen control. No push or release.

## Review Focus

- Check that declared argument and option types match the actual values delivered by both dispatchers, including missing arguments, callbacks, syntax, rest fields and live inputs.
- Verify that helper return checks and custom validators preserve the distinction between Text, Address and Bytes with identical spellings.
- Look for conversions that lose kinds before comparison or leak wrapped scalars into viem, services, smart plans or host output. Pay particular attention to nested arrays, tuples and declarations with multiple accepted types.
- Check that fixed arguments and live results still respect the documented differences between the two faces.

## First implementation milestone

### Task 1: Data and live types in the SDK

**Files** — `packages/sdk/src/utils/value.ts`, `packages/sdk/src/onchain/smart-types.ts`, SDK entries and `packages/sdk/test/unit/value.test.ts`.

**Interfaces** — Produce `Data`, `Value`, `Live<T>`, typed scalar constructors, and a checked conversion from existing interpreted values. Keep the existing smart plan representation during migration.

- [x] Add cases for `0x01` text, 20-byte payloads, native numbers, deep lists and a live leaf. Require three distinct kinds and `Num` for nested integers.
- [x] Run `bun test ./packages/sdk/test/unit/value.test.ts` and observe missing behavior.
- [x] Define the recursive aliases and typed conversion. Use a real typed live source and ensure `Live<Bool>` cannot flow to `Live<Num>`. Preserve the existing wire tag.
- [x] Run the focused tests and SDK type-check, including negative compile cases for live leaves.
- [x] Commit the value boundary.

### Task 2: Resolve operands directly to Data

**Files** — `packages/sdk/src/onchain/{compile,decode,compiler}.ts`, `packages/sdk/test/unit/decode-resolved.test.ts` and the test consumers in task 3.

**Interfaces** — Consume task 1. Return `Data` from `decodeResolved`, `decodeWord` and `resolveOperand`. Accept the existing operand, sender, core and explicit decode hint plus optional gas price.

- [x] Add `bytes4` ending in zeroes, `bytes20`, dynamic bytes, ABI arrays, mixed tuples, folded text and signed scaled outputs to the decoder tests.
- [x] Run `bun test ./packages/sdk/test/unit/decode-resolved.test.ts`. Check the old whole-word or missing-kind failures.
- [x] Decode using exact ABI and collection layout first. Use the existing category default only where a producer still supplies no ABI. Keep first-word reads, scalar-only restrictions and constraints intact. Share the SDK resolver with the parity caller.
- [x] Run the decoder tests and verify sender and gas price forwarding.
- [x] Commit with task 3 so no consumer is left on the previous result type.

### Task 3: Compare typed results before host conversion

**Files** — `packages/test-utils/src/onchain/{compile,decode,resolve,describeParity,index}.ts`, parity consumers in std, ens, proxies, receipts and superfluid, and `modules/std/test/integration/value-kinds.test.ts`.

**Interfaces** — Consume tasks 1 and 2. Compare `Data` against `Data`. Keep native `runExpression` for host checks and provide typed evaluation for parity.

- [x] Exercise the same hex spelling as ABI string, address, bytes20 and bytes on Anvil. Assert exact kinds and negative pair comparisons, plus matching Keccak hashes on both faces.
- [x] Run the new test against the old harness. Confirm that normalizing the host result misclassifies text and bytes.
- [x] Read the internal binding before host projection. Delete `Norm`, `ResolvedValue` and the duplicate RPC decoder. Update divergence assertions using the new kinds. Retain the block base fee and sender.
- [x] Run SDK unit tests, the project unit and integration commands, type-check and Biome. Verify output kinds independently with viem and EVM execution.
- [x] Commit the decoder and parity consumers together. Review this milestone against the spec.

### Milestone review

- [x] Derive a live result from one declaration. Keep the compiler's existing operand and its constraints together. Reject conflicting overrides in TypeScript.
- [x] Recognize a live source by its source metadata so a named tuple can contain a field called `kind` with the value `runtime-value`.
- [x] Reject out-of-range integers, dirty fixed-byte padding and invalid offsets by checking the canonical ABI prefix. Allow trailing return words.

## Interpreter and ABI milestone

### Task 4: Make parity mismatches readable

- [x] In `packages/test-utils/src/onchain/decode.ts`, test and distinguish Address and Bytes recursively. Separate diagnostics from raw result assertions.
- [x] Run the test-utils unit case, the lang preimage and ENS parity suites. Commit the diagnostic change.

### Task 5: Normalize ABI results and inputs

- [x] Pin native number projection, named tuple identity, matching by field name, invalid tuple shapes and ambiguous scalar kinds in SDK tests.
- [x] Normalize ABI leaves to Data at decode. Preserve existing JS output on projection. Update comparisons, encoding and validation to consume typed inputs.
- [x] Run focused ABI and value tests. Commit together with interpreter consumers in task 6.

### Task 6: Use Value in the interpreter

- [x] Test user binding writes, cache identity, nested callbacks, live leaves and host projection.
- [x] Use Value for expression evaluation and stored user variables. Keep command syntax separate and adapt values at the current module API. Keep other cache spaces independent.
- [x] Run type-check, unit tests, integration suites and Biome. Commit and review the milestone.

### Milestone review

- [x] Reject scalar wrappers where a tuple is required and named tuples where an ABI array is required. Preserve the outer slot of a single named return when applying a lens.
- [x] Record unresolved writes in editor checkpoints and distinguish barewords from quoted arguments in helper caches.
- [x] Validate a destructuring assignment before writing any slot. Decode error and event captures with the declared field types, retaining indexed topic hashes as bytes and projecting nested integers to bigints for hosts.

### Boundary decisions

The interpreter exposes typed expressions through `interpretValue` and stores typed user bindings. `Interpreter.getBinding` projects them back to JavaScript. The registry still projects results for dynamic consumers. The module dispatcher adapts evaluated inputs to typed values before calling `run`.

The SDK requires unique export names across its entries. This milestone moves the on-chain builder rename forward to free `Value` for the evaluation result. Imports of `Value` and `ValueInput` from `@evmcrispr/sdk/onchain` become `Expression` and `ExpressionInput`.

## Module API milestone

### Task 7: Validate ambiguous inputs across modules

- [x] Exercise the [audit probes](../../evml/value-kinds-audit.md) through the interpreter, including Safe classification, DAO targets, ENS, JSON, 20-byte values, storage keys, and compiled operands. Check Noir key declarations and the resulting binary hash.
- [x] Fix domain validation at the shared boundary or in the module that defines the conversion. Preserve documented mapping layout, integer conversions and differing faces.
- [x] Run module regressions, regenerate affected metadata and commit the fixes.

### Task 8: Infer authoring types from declarations

- [x] Test argument, rest, option, callback and result inference with positive and negative TypeScript cases. Exercise runtime unions and custom validation.
- [x] Derive input and output types in the SDK. Keep syntax arguments and unavailable values distinct from data. Move native address imports to viem.
- [x] Migrate bundled commands and helpers and check the remaining module inventory. Regenerate metadata and docs, run type-check, unit tests, integrations and Biome. Commit and review.

## Live execution milestone

### Task 9: Use Value in live expressions and comparisons

- [x] Pin direct and captured reads, nested typed data, stale captures, exact ABI widths and literal-only coercion.
- [x] Use Value for the comparison tree, expression stack, assertions and membership. Use Live for direct reads and batch captures, keeping the scope check on every capture. Lower only at operator boundaries.
- [x] Verify TypeScript, unit and Anvil suites. Review and commit.

### Task 10: Lower typed values into executor inputs

- [x] Replace the separate constant and call representation throughout the compiler and module faces. Derive operation selection from typed data and the live ABI. Preserve smart plan serialization, collection transports, lazy branches, constraints and fusion.
- [x] Run type-check, unit tests and Anvil integrations. Review and commit.

## Remaining migration milestones

Each milestone starts by pinning behavior against the typed resolver and ends with a reviewable commit. A transitional adapter is removed as soon as its last consumer moves.

- [x] **Interpreter and ABI inputs.** In `packages/core/src/interpreter/{index,Interpreter}.ts` and `packages/sdk/src/utils/{abiNumbers,encoders,compare,schema}.ts`, change expression results and user bindings from Param to Value. Normalize all ABI leaves. Test display, named tuple identity, numeric cache keys, nested callbacks and host projections in std and lang ABI tests.
- [x] **Module API.** Infer typed arguments, options and returns in `defineCommand.ts` and `defineHelper.ts`. Migrate all 27 modules using the [module inventory](../../evml/value-kinds-audit.md). Check each reported probe, beginning with Safe classification, DAO targets, Noir binary keys and ENS inputs. Preserve syntax-only arguments and intentional face differences. Replace the SDK's native Address re-export with the typed address and use viem at native boundaries.
- [x] **Live execution.** In `packages/sdk/src/onchain/{value,types,compile,composition,smart,assertion}.ts`, share Live between direct and captured results. Eliminate the separate Operand, Category and ComparisonInput representations. Test stale captures, packed collections, narrowing, signedness, branches, full-precision multiplication and unchanged plans on Anvil.
- [x] **Rust and conformance.** In `../evml-reference/evml/src/{value,plan,abi}.rs` and all consumers, use Num and Array in value matches and keep Live. Validate numeric vs boolean live inputs, mixed arrays and known-only resolution. Regenerate declaration and conformance cases and run `./check.sh` against Alloy, viem and the shared fixtures.
- [x] **Retire adapters and document migration.** Remove Param, StringValue and temporary projections outside host boundaries, regenerate module declarations and docs, compare code size and performance against the baseline, and verify type-check, unit tests, integrations, signing output and worker serialization.

### Task 11: Align the Rust value model and shared fixtures

- [x] Pin declared live kinds, mixed and nested arrays, resolution and refusal of unresolved inputs.
- [x] Rename value variants to Num and Array without changing ABI or AST vocabulary. Validate live arguments before dispatch.
- [x] Regenerate shared cases and declarations, compare with Alloy and viem, and run both conformance suites.

### Task 12: Remove transitional adapters

- [x] Preserve literal and binding kinds through SDK and module calls. Project only at host and service boundaries. Remove Param, StringValue and temporary conversions.
- [x] Publish the migration guide and regenerate module metadata and docs. Compare size and execution against the pre-migration baseline.
- [x] Verify type checks, unit and integration suites, signing and worker serialization. Review and commit locally.

## Verification and measurements

The [module migration guide](../../evml/value-migration.md) covers the API break and the host boundary. The fresh review identified named tuple ordering in smart plans, record identity, compiled argument checks and completion input projection. The regression tests cover literal and decoded tuple inputs, duplicate record keys, live ABI parameters, ACL roles, token and governor targets, helper defaults, and typed completion arguments.

The baseline was `603b75371`, before typed execution. Counting TypeScript source in `packages/core/src`, `packages/sdk/src` and `modules/*/src`, excluding `_generated.ts` and `_wasm.ts`, gives 6,695 added and 4,931 removed lines, a net increase of 1,764. Task 12 alone adds 47 net lines on that basis. These counts exclude tests and Rust.

A local Bun benchmark ran three scripts per iteration. They covered a nested array assertion and arithmetic, ABI encoding followed by hashing, and a live balance assertion. After 30 warmup iterations, the median of seven groups of 100 iterations was 435.82 ms at baseline and 439.40 ms after migration. Printed output, targets and calldata matched byte for byte. The difference is within run-to-run variation. This measures local interpretation and compilation only.
