# Simpler standard commands and language helpers

## Intent

Let a rule shared by two helpers live in one place. Keep existing EVML scripts, generated signatures, help text, transaction descriptions and the optimizations of compiled calls working. Fix one confirmed difference in assertion semantics. With two live results of `@math:ln!`, `@orElse!` discards their 18 decimal places and compares against 1 where `@ifElse!` compares against 10¹⁸.

## Approaches

We chose small implementations shared within a module, with EVML for helpers that are already compositions. Keeping each implementation independent would leave the duplicated checks that missed this bug. One framework for every helper would have to describe very different behavior such as lazy branches, exact arithmetic and callbacks. Keep the existing SDK public surface wherever possible. Transaction options used by both std and contracts belong in the SDK.

## 1. Correctness and straightforward simplifications

Share the type, signedness and scale checks of `@ifElse!` and `@orElse!`. Preserve the scale of matching operands and refuse incompatible scales with a message naming the helper, following the existing conditional rule. Keep lazy evaluation, fallback on chain failures, and the choice of on-chain operation in their respective helpers.

Implement `lang:keys` and `lang:values` as EVML definitions using `@unzip!` with lane 0 or 1. Keep the parameter named `record` and validate it. Preserve typed lanes, including dynamic pairs. The underlying helper may be named by errors for invalid on-chain inputs.

Retire the unused arithmetic path from the boolean evaluator. Preserve diagnostics and precedence. Share fee, gas and nonce options between `exec`, `send` and `contracts:deploy`. Reuse native value handling and preserve omitted values, explicit zero, runtime operands, sender resolution, CREATE address prediction and reporting.

## 2. Shared implementations

Share short-circuit evaluation and compilation of `all` and `any`. Factor common predicate work out of `count`, `filter` and `find` where they take the same paths. Preserve evaluation order, word reductions, generic typed callbacks and first-match behavior.

Share compilation of related string and bytes operations. Keep distinct constant encodings, UTF-8 boundaries and return types. Share the evaluation and rounding logic within each arithmetic family. Keep exact arithmetic separate from checked integer operations. Share ABI constant handling without changing the encodings of standard, packed and selector-prefixed calls.

## 3. Language internals

Separate definition argument binding from executing a body. Maintain script-scoped defaults, legacy binding order, snapshots, callbacks and command titles. Share the mechanics of loop scopes, iteration and signal handling without changing the 10,000 iteration cap or smart loop bounds. Keep helper metadata literal when possible. Change code generation only if shared declarations otherwise lose metadata.

## Acceptance

Test the scale regression before fixing it. Compare ordinary outputs, errors, generated metadata, transaction fields and compiled calldata against the starting revision `3712d9e0e`. Check the changed packages with TypeScript and Biome. Run the repository unit and integration suites, including execution on a local fork. A smaller source tree is useful only when the operations remain clear. No new DSL syntax, protocol changes, or general helper framework.
