# Phase 12 · Local Frames execution for ERC-7579 wallets

This experiment gives an existing wallet a second, limited way to pay up to three approved addresses. It uses the proposed account-local policy option for ERC-8286 and the [EIP-8141 draft at fe87cdec](https://github.com/ethereum/EIPs/blob/fe87cdec84fe63ad65fe6976fb9268d81a1beb0c/EIPS/eip-8141.md). It leaves the wallet implementation, existing ERC-4337 path and Devnet 0 host unchanged.

For same-address approval, see the [Kernel](frames-kernel-native.md), [Nexus](frames-nexus-native.md) and [plain Safe and Safe7579](frames-safe7579-native.md) experiments.

## Run locally

With the workspace dependencies, Bun and Anvil installed, run the following from the repository root.

```sh
cd modules/frames
bun --no-env-file test --timeout 60000 ./test/unit/treasury.test.ts ./test/integration/treasury.test.ts ./test/integration/safe-policies.test.ts
```

The [integration test](../modules/frames/test/integration/treasury.test.ts) deploys the wallet and a dedicated [TreasuryExecutor](../modules/frames/contracts/TreasuryExecutor.sol) on loopback Anvil. The [compiler](../modules/frames/scripts/compile-treasury.ts) replaces five reverting stubs with inline Yul opcodes using solc 0.8.28. Compiling the Solidity file alone leaves verification disabled.

| Wallet fixture | Existing authority used for installation and removal | ERC-4337 comparison |
| --- | --- | --- |
| [Kernel 03f7f5cf](../packages/test-utils/src/onchain/fixtures/kernel.json) | Signed UserOperation, executor configuration with no hook | Root validator |
| [Nexus 8db1a6e4](../packages/test-utils/src/onchain/fixtures/nexus.json) | Signed UserOperation, registry disabled | Default K1 validator |
| [Safe7579 1d7e41b2](../packages/test-utils/src/onchain/fixtures/safe7579.json) on Safe 1.5.0 | Native Safe transaction, two of three owners | Safe owners through the adapter |

Each fixture interprets two EVML sends with the wallet as the acting account. The same calls run through both routes.

```evml
send 0x000000000000000000000000000000000000beef --value 7
send 0x000000000000000000000000000000000000dead --value 12
```

Operations receives 7 wei and the treasury receives 12 wei. The wallet is the caller. Only 1 wei remains from a shared 20 wei allowance. Changing the second transfer to 13 wei triggers the test recipient's revert. The batch rolls back both payments, the logs and the grant debit. A failed body can still cost the executor fees and its native nonce on a client.

## Authority and execution

The wallet installs its dedicated Frames sender as a type-2 executor. The wallet holds the assets. The executor has its own fee balance and native nonce. The grant creates **independent spending authority**. Changes to the wallet's owners, validators or hooks do not update the grant. Revoke it explicitly when authority changes.

The local implementation has four mandatory rules. It requires a threshold of distinct registered keys, permits only native ETH transfers with empty calldata to listed recipients, limits total spending across the grant and caps the fee per transaction. The fixture uses two of three keys, a 20 wei allowance and a 0.01 ETH fee ceiling. Multiple keys controlled by one person still count separately. A treasury contract can run its receive function.

1. The wallet installs the policy through `treasuryModuleAction`. The executor stores the policy and increments the revision. The policy ID is the Keccak-256 hash of the ABI-encoded grant.
2. [`reviewTreasuryBatch`](../modules/frames/src/treasury.ts) accepts one to eight EVML transfers on chain 31337. The signed request binds the chain, executor, wallet, native nonce, fees, policy ID, revision and complete batch. `nonceKeys` is empty. Run `checkTreasuryBatch` with an independently trusted runtime hash before signing. It checks both the wallet installation and executor state at one block, including the wallet's payment balance and the executor's fee balance.
3. `finalizeTreasuryBatch` verifies the secp256k1 proofs and returns signed bytes locally. Each proof uses parity followed by `r` and `s`. The draft's 40-byte leanSPHINCS keys and 6,772-byte proofs support review only. The older signing profiles remain separate.
4. During `VERIFY`, the executor counts distinct `HASCLAIM` matches for the configured verifiers and transaction digest. It rebuilds the exact nested calldata and checks the only following frame. It either approves payment and execution together or reverts. There is no external validator call.
5. The standalone `SENDER` calls the executor's `execute`. The executor rechecks the restricted call, debits the allowance and calls the wallet's `executeFromExecutor` with one reverting batch. The wallet checks executor registration.
6. Remove through the wallet. For Nexus and Safe7579 supply the current list predecessor when the executor is not first. Check both removal and cleanup. If cleanup failed, the wallet can call `onUninstall` directly. Reinstalling after cleanup advances the revision again. The wallet can recover leftover fee funds with `recoverFees()`.

## Choosing a policy

The proposal for ERC-8286 covers installation, invalidation and approval semantics. The following encoding is specific to EVMcrispr. A host should understand and display every rule before requesting signatures.

```ts
const grant = {
  wallet, executor, recipients: [treasury, operations],
  keys: [alice, bob, carol], threshold: 2,
  maxTotalValue: 20n, maxFee: 10n ** 16n,
}
const install = treasuryModuleAction(wallet, executor, "safe7579", { install: grant })
```

Submit `install` through the wallet's existing authority. Pass the same grant to `reviewTreasuryBatch` with current state and interpreted actions. The wallet can revoke this executor without changing its owners. Other executors have separate authority and budgets.

| Input | Grant encoding | Signed `verify(bytes)` payload |
| --- | --- | --- |
| `TreasuryGrant` with `treasury` | `(uint8 version=1, uint8 threshold, bytes[] keys, address treasury, uint128 maxTotalValue, uint128 maxFee)` | `(bytes32 id, uint64 revision, uint256[] amounts)` |
| `RecipientGrant` with `recipients` | Same tuple with version 2 and `address[] recipients` in the fourth field | `(bytes32 id, uint64 revision, bytes indices, uint256[] amounts)` |

Version 2 sorts one to three unique recipients numerically. Each call signs its zero-based index as one byte alongside the ordered amounts. For the EVML above the indices are `0x0001`. Repeated recipients are fine. Each payment counts toward the same allowance. Version 1 signing bytes remain unchanged. The updated executor has a new runtime hash, so use a fresh local deployment and pin it independently.

## Safe{Policies} compatibility

The [guard test](../modules/frames/test/integration/safe-policies.test.ts) installs the upstream [SafePolicyGuard and NativeTransferPolicy](https://github.com/safe-research/policy-engine/tree/cc90e15a6579703923ccd3c3b432863cb4f56d3a) on the disposable Safe. The owners configure the allowed recipient before activating both the module guard and transaction guard. The test checks both storage slots and uses the same recipients and values for owner and executor payments.

**The native rule alone rejects even an allowed Frames payment.** Safe7579 [wraps the batch](https://github.com/rhinestonewtf/safe7579/blob/1d7e41b2782b0a78b31df486c335debb4bf3b386/src/core/ExecutionHelper.sol#L51-L70) in a delegatecall to `Safe7579DCUtil.executeReturn`. The guard sees the adapter as the module and the helper as the target. An unconditional permission for that wrapper would skip checks on the actual payments.

The [test-only batch policy](../modules/frames/test/fixtures/Safe7579BatchPolicy.sol) pins the guard, Safe, adapter, helper address and helper code hash. It accepts only the canonical reverting batch entry point and asks the upstream engine to check each native payment. With this additional rule, a 7 wei payment succeeds. A 12 wei payment to the blocked address fails alone or second in a batch, leaving balances, logs and allowance unchanged. The owner transaction fails with `AccessDenied`. The executor receives the same denial wrapped in `PolicyReverted`.

These guard checks run after Frames approval. A guard veto can still cost fees. This test configures just the payment path, with the executor already installed. The [protected SafeFrames rehearsal](frames-safe7579-native.md#safepolicies-and-a-safe7579-execution-hook) uses separate rules for migration, recovery, hook calls, K1 validation and the batch helper’s `execute` selector. The two guard-setting transactions are separate on isolated Anvil. Do not copy this sequence to a live Safe.

The checked-in [fixture](../modules/frames/test/fixtures/safe-policies.json) includes the source hashes and compiler settings. To regenerate from a checkout at the pinned revision and an isolated `solc@0.8.30` package, run from `modules/frames`.

```sh
bun --no-env-file scripts/sync-safe-policies.ts /path/to/policy-engine /path/to/node_modules/solc
```

## Validation gas

Revm reported the same totals across all three wallet fixtures for eight transfers. The totals include the proof allowances, 100 gas for warm entry and measured `VERIFY` execution. Each request reserves the full 100,000 gas prefix budget. The body and Safe guards are outside that budget.

| Grant | Proofs | Prefix gas |
| --- | --- | ---: |
| One recipient, version 1 | Two signed secp256k1 | 55,009 |
| Three recipients, version 2 | Three signed secp256k1 | 62,580 |
| Three recipients, version 2 | One modeled leanSPHINCS | 89,924 |
| Three recipients, version 2 | One modeled leanSPHINCS plus one modeled secp256k1 | 88,699 |
| Three recipients, version 2 | One modeled leanSPHINCS plus two modeled secp256k1 | 87,473 |

The modeled cases assume the claims are present and use 40-byte keys in unused signer slots. Verification reads all keys, so a lower threshold can cost more. The host rejects selections with two PQ proofs. These figures describe the tested inputs and simulator.

## Evidence still needed

Anvil runs the wallet lifecycle and ERC-4337 transactions. Revm executes the deployed bytecode on local forks with modeled draft opcodes and verified secp256k1 proofs. The tests check the declared validation budget and trace verification for prohibited operations. They do not establish client admission, actual nonce consumption, fee settlement or public propagation.

This prototype supports the four ETH rules only. It does not expose a generic validator registry or a new `frames:tx` route. Before enabling a host, replay against a matching client, test real hybrid proofs and wallet-specific hooks, registries, owner rotation and recovery, and review the compiler and contracts independently.
