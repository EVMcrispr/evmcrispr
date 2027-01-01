# EVML value consolidation implementation plan

**Goal** — Simplify helper authoring, ABI conversion and compiled reads while preserving observable behavior, with a reviewer for each step.

**Architecture** — Keep the [value model](../specs/2026-12-31-value-model-design.md). Data describes a resolved result. Value admits live sources at any depth. Live carries an ABI and execution scope. Expression is a recipe for a helper that can run in either phase. The ABI describes external layout. Merging these roles would require flags for unresolved inputs, field order and the execution phase.

**Tech stack** — TypeScript, Bun, viem, Anvil, Rust and Alloy.

## Constraints and review focus

Preserve claims made to the signer, numeric precision, failures and the distinction between typed text and bytes. Each step gets a fresh review, including the final history comparison. Keep existing working files and local backup refs. Do not push.

### Task 1. Audit

- [x] At f92507862, inspect the call sites, shared representations and remaining gaps. The SDK's authoring.ts already maps literal definitions to arguments. The read and value helper factories erase names and use any for callbacks. The 47 explicit module type arguments prevent TypeScript from inferring subsequent generic arguments without a change at the call sites.
- [x] Identify repeated operations. abiNumbers.ts, encoders.ts, paramTypes.ts, smart.ts and arrays.ts each split an ABI array suffix. They can share array and tuple traversal, while number decoding, call coercion and live guards have different effects. Plain and compiled calls require distinct leaf behavior.
- [x] Check module duplication. In lang, string and byte length compile identically and upper and lower differ by operator. In std, inspect expression entry points for duplicated interpretation and preserve exact arithmetic versus checked word arithmetic.
- [x] Inspect remaining live constraints. The Merkle seed is a fixed word in recipes.ts. The Semaphore proof determines the fixed tuple while the group is a numeric argument. Aave and Spark select the market by chain and need a token listing check. Compound chooses its market by token. A scaled live token amount currently multiplies the word as whole tokens and can overstate the result. Test all four before claiming support. Guard decimals reads against malformed or extra words and preserve full precision in scaling.

### Task 2. Infer SDK callbacks

- [x] Derive expression and fixed argument names, optionality, target and resolver keys from declarations. Test misspellings and valid callbacks with tsc. Keep dynamic ABI lookup checked at runtime.

### Task 3. Share ABI shape handling

- [x] Centralize repeated structural checks. Exercise nested fixed arrays, missing or reordered fields, fractions and live inputs in SDK and signing tests.

### Task 4. Simplify std and lang

- [x] Share helper compilation and evaluation where the semantics agree. Check generated metadata and run both modules' tests.

### Task 5. Finish live inputs

- [x] Implement the four audited cases where supported by the executor. Pin any remaining composition-time choices with documented diagnostics. Execute new paths against Anvil.

### Task 6. Differential coverage

- [x] Compare generated boundary cases across the two implementations with independent viem, Alloy and EVM results. Run the full suites and check shared declarations.

### Task 7. Documentation and local history

- [x] Reconcile the module audit, guide and known gaps with verified behavior. Regroup local commits by concern while retaining backup refs. Compare both tree IDs, confirm unrelated files remain untouched and review the result.
