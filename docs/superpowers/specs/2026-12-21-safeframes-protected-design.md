# Phase 12.3b · SafeFrames with Safe{Policies} and an execution hook

Can an already protected Safe7579 wallet migrate, make an ETH payment and recover with every control still active? Rehearse this on chain 31337 with a 2-of-3 Safe 1.5.0, its existing K1 validator, the pinned Safe{Policies} guard in both slots and a local Safe7579 execution hook. Keep the [two reusable deployments](2026-12-21-generic-safeframes-design.md) and change only the Safe7579 profile’s supported behavior.

## Migrate and restore under the transaction guard

Install the hook and configure both guards before migration. Establish allowed and denied payments on the original Safe. The owners sign ordinary Safe transactions for activation and restoration. The transaction guard must authorize each exact, zero-value delegatecall to the [wallet-specific helper](../../../modules/frames/test/fixtures/SafeFramesMigration.sol). Restrict these permissions to the owner path, the pinned helper runtime and the two argument-free selectors. Test refusal when permission is missing.

Keep all controls installed throughout. Check the singleton, owners, threshold, validator, adapter roles, guards and hook after each transition. Recovery must remain available through ordinary Safe authorization even if Frames verification becomes ineligible. Never grant a general delegatecall permission or patch wallet storage.

## Execute through Safe7579

For the protected profile, accept exactly one signed, zero-value SENDER call to the Safe itself. Require canonical Safe7579 `execute` calldata in reverting batch mode, including for one payment. Verify the actual frame bytes before APPROVE. Allow one to eight positive ETH transfers with empty calldata and nonzero recipients other than the Safe. Preserve the existing owner and K1 proof rules and 0.01 ETH fee ceiling.

Recheck the paired guard and execution hook against the pinned fixture at activation and verification. Reject incomplete or unknown configurations, pre-validation hooks, extra frames, other modes and malformed data. Direct SENDER payments remain restricted to unprotected wallets. Plain Safe behavior stays unchanged.

Safe7579 runs the hook around the batch. Safe’s module guard checks the adapter’s calls, including the delegatecall to the batch helper. Extend the [local batch policy](../../../modules/frames/test/fixtures/Safe7579BatchPolicy.sol) to check the helper’s `execute` selector and submit each payment to the same guard with the authenticated adapter preserved. Keep the treasury executor’s `executeReturn` rule separately selectable. Permit only the required hook and validator calls for the pinned adapter. Prefund the local EntryPoint deposit for ERC-4337 comparisons.

## Evidence required

Compare signed ERC-4337 batches with modeled Frames on equivalent snapshots for owners and K1. Record the hook’s original caller, which is the EntryPoint on ERC-4337 and the Safe on Frames. Test a caller-sensitive rejection. Scope any compatibility claim to the tested policy and hook.

| Case | Expected observation |
| --- | --- |
| 7 + 12 wei | One hook pre-check and post-check, Safe as payer, ordered payments, recipient gains 19 wei |
| Denied second recipient | The guard rejects the batch before payment. No surviving payment or hook effects |
| Hook rejects before or after execution | No committed payment, state changes or logs from the batch |
| Recipient rejects 13 wei | First payment rolls back and the third is skipped |
| Restoration | Original singleton and controls intact, Frames disabled, native Safe and ERC-4337 enforcement preserved |

Use traces to distinguish verification refusal, policy denial and execution rollback. Measure eight-payment verification against the existing 100,000 gas model. Report any mismatch or budget overrun as a blocker. Run the affected local suites, type checks, formatting and independent review. Document Anvil execution separately from modeled draft opcodes. Keep public sends, live upgrades, inspection and routing changes out of scope.
