# Original release plan · 31 December 2026

The goal was to decide whether the EVML changes on `next` were ready for a stable release. The prior session recommended pausing feature work. The main concern was an apparently valid transaction that does something different from the script. Start with ordinary evaluation versus live `!` execution, then compare the encoded transaction, the review and the wallet request.

This is the plan as proposed, with its priorities and acceptance criteria preserved. For actual results and remaining work, see the [handoff](README.md).

## Priorities

| Priority | What to check |
| --- | --- |
| Critical | Recipient, units, calldata, approval and native value. Compare plain and compiled batches. Check signing against review, simulation against execution, and separation of chains, senders, ABIs and caches. |
| High | Precision, ranges, signedness, rounding and decimals. Confirm protocol addresses, permissions and assumptions. Handle partial execution, duplicate attempts and false success. Check compatibility for existing scripts and third-party modules. |
| Medium | Keep diagnostics, completions and hover consistent with execution. Check how the published artifacts behave outside the workspace. |

## Five workstreams

1. **Differential tests.** Generate thousands of valid expressions. Compare the TypeScript parser with the Rust reference, plain helpers with compiled operands executed on a fork, ABI bytes with viem and Solidity fixtures, and Anvil with EthereumJS and revm. Compare previews with encoded calldata and existing scripts on the previous release with `next`. Reduce each unexplained difference to a regression.
2. **Properties.** Check encoding round trips, reversing twice, applying `unique` twice, preserving meaning through assignment, preserving tuple encoding through destructuring and reconstruction, restoring the context after scoped `switch` and stopping later sends after a failed assertion. Include nested and empty arrays, zero, signed and unsigned boundaries, fractions and ambiguous hex.
3. **Mutation testing.** Run coverage, then deliberately change 500 expressions and record which tests fail. Prioritize missed changes in SDK encoding, the interpreter, smart compilation and dispatch. Check for an observable behavior difference before filing a defect.
4. **Realistic scripts.** Keep representative scenarios for Safe proposals and MultiSend, Aragon permissions and upgrades, ERC-20 approvals, transfers and swaps, vault deposits and withdrawals, governance, asynchronous bridge claims and live assertions. Run on pinned forks. Assert balances, permissions, state changes and events.
5. **Release rehearsal.** Install packed artifacts into a clean consumer project. Exercise the production terminal, mobile layout, CLI and wallet interactions through rejection, cancellation, reloads, network errors and account switches. Separately rehearse with real wallet software on test networks, subject to authorization.

## Original release criteria

Treat each item as a gate for the release candidate. This records the original checklist and makes no claim that a gate is closed.

- [ ] Resolve every known discrepancy in transaction encoding and signing.
- [ ] Explain or fix every observed difference between equivalent plain and compiled expressions.
- [ ] Cover every supported module with representative execution tests.
- [ ] Investigate every critical mutation miss.
- [ ] Pass full CI and the production browser tests.
- [ ] Test installation of the published package set independently.
- [ ] Document breaking changes and exercise migration.
- [ ] Obtain an independent review of transaction preparation and signing.
- [ ] Put a release candidate through testing before publishing a stable version.
