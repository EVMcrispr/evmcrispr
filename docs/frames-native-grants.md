# Frame validator grants in wallet storage

Phase 12.8 is a local experiment on chain 31337. A wallet can install a validator, check its grant, revoke it or reset all grants. Each wallet owns its records. There is no registry or shared administrator.

**A grant cannot authorize a payment yet.** The [selection fixture](../modules/frames/test/integration/grants.ts) verifies a signed choice off-chain. The existing `verify(bytes)` still uses the wallet’s original signers. [Phase 12.9 of the Frames implementation plan](./frames-plan.md#129--reusable-validators-for-current-owners) connects validators to that function. Only the wallet may issue `APPROVE`.

## Who can change a grant?

| Profile | Administrator | How the wallet writes | Outer payment mode |
| --- | --- | --- | --- |
| 0 · [Kernel 0.3.1](frames-kernel-native.md) | Current ECDSA root owner | Signed ERC-4337 operation | One SENDER wrapping an atomic batch |
| 1 · [Nexus 1.2.0](frames-nexus-native.md) | Current default K1 owner | Signed ERC-4337 operation | One SENDER or multiple atomic SENDERs |
| 2 · [Plain Safe 1.5.0](frames-safe7579-native.md) | Current owner threshold | Native Safe transaction | One or multiple atomic SENDERs |
| 3 · Safe7579 | Current Safe owner threshold | Native Safe transaction | One or multiple atomic SENDERs |
| 4 · Protected Safe7579 | Current Safe owner threshold and guard permission | Native Safe transaction | One SENDER wrapping an atomic batch |

Every change requires **two approvals**. Administrators sign an EIP-712 change and then authorize the wallet transaction carrying it. A Safe7579 module can make the wallet appear as the caller, so the caller alone cannot establish owner approval. The fixtures use EOA administrators. Safe requires exactly its live threshold of distinct, ordered owner signatures.

On unguarded Safe7579 the manager refused a K1-only change. On protected Safe7579 the module guard also blocked a K1 submission carrying valid threshold approval before it reached the manager. The [test policy](../modules/frames/test/fixtures/GrantPolicy.sol) permits the owner path to the pinned manager with canonical arguments, zero value and no module. Both guards and the execution hook stay installed. Restoring Safe has separate permission.

## Storage and discovery

The wallet delegates a zero-value `manage(change, context, data, signatures)` call to a [stateless manager](../modules/frames/contracts/FrameGrantManager.sol) pinned to its profile. The manager uses the [ERC-7201 namespace](../modules/frames/contracts/FrameGrants.sol) `evmcrispr.frames.validators.v1` in the wallet. Any code with unrestricted delegatecall or upgrade permissions remains trusted. The ordinary SDK execution encoder still refuses delegatecall.

[GrantFrames7579](../modules/frames/contracts/GrantFrames7579.sol) adds four fallback selectors to the three payment selectors. Kernel reads by delegatecall. Nexus reads through a fixed callback on its existing executor. Both fixtures require the no-hook configuration. [GrantSafeFrames](../modules/frames/contracts/GrantSafeFrames.sol) serves the same queries through three separately pinned singleton deployments.

| Read at the wallet address | Meaning |
| --- | --- |
| `frameConfigVersion()` | Version 1 after the installation and profile checks pass |
| `supportsFrameMode(bytes32)` | Standalone `0x0201` or atomic `0x0300` where supported, right-padded with zeroes |
| `isFrameValidatorInstalled(address,bytes)` | Active grant for this validator and exact context |
| `frameValidatorState(address)` | Revision, generation, active flag, grant ID, context hash, configuration hash and runtime hash |

These queries and the alternative grant lifecycle are [proposed ERC-8286 changes](superpowers/specs/2026-12-21-native-frame-validator-design.md). The storage layout, signatures and callbacks are local choices. The [reference account](../modules/frames/contracts/FrameAccount8286.sol) keeps its type-11 lifecycle. Installing an ERC-7579 validator does not create a grant.

## How a grant changes

The EIP-712 domain uses `FrameGrants`, version `1`, chain ID and wallet address. Each approval binds the profile, manager address and runtime hash, action, validator and runtime hash, grant ID for revocation, context and payload hashes, exact wallet revision and expiry.

1. **Install (1).** The wallet calls `onGrantInstallV1` by ordinary CALL. It checks the exact response and rechecks the profile and administrators before publishing the record. One validator can hold one context per wallet. State and membership queries and nested mutations are blocked during a change.
2. **Select.** The fixture checks the original configuration against the stored hash and decodes its signer. A typed selection binds the wallet, chain, profile, validator, grant ID, context hash, current revision, native nonce and operation hash. Installing B leaves A’s ID unchanged but invalidates a pending selection of A, even at the same native nonce. An administrator rotation changes management rights immediately. A configured test signer remains until revocation or reset.
3. **Revoke (2).** The wallet deletes the record before trying `onGrantRevokeV1` with at most 50,000 gas. A missing or changed runtime disables selection and skips cleanup. The old ID and hashes remain available until revocation. A failed cleanup cannot restore authority.
4. **Reset (3).** The wallet advances the generation in constant time without callbacks. Earlier records become invisible and can be replaced. Every successful change, including an empty reset, advances the wallet revision once.

## Removal and recovery

**Removing a handler or restoring Safe leaves storage intact.** Raw reinstallation can reactivate an old grant and a still-current signature. The fixture helpers verify a signed reset before removal and another before reactivation. Each step is a separate transaction. Check the counters before continuing after an interruption.

If discovery is already gone, administrators can still authorize revoke or reset through the pinned manager using the wallet’s stored revision. For revocation retain the ID, context and runtime hash. The tests cover complete handler removal, Safe restoration and 3-of-3 Safe7579 recovery, even though the payment fixture only supports thresholds of one or two. Guard restrictions still apply.

## Reproduce locally

With workspace dependencies, Bun and Anvil installed, run from the repository root.

```sh
cd modules/frames
bun --no-env-file test --config ./test/eels/wallets.toml --timeout 90000 \
  ./test/unit/grant-build.test.ts ./test/integration/frame-grants.test.ts \
  ./test/integration/grants7579.test.ts ./test/integration/grants-safe.test.ts
```

The [Kernel and Nexus](../modules/frames/test/integration/grants7579.test.ts) and [Safe](../modules/frames/test/integration/grants-safe.test.ts) tests measure the modeled eight-payment verification prefix separately from the entire management transaction. Management figures below are approximate gas, including EntryPoint handling or Safe execution. Signature bytes can change the totals.

| Profile | Payment prefix, owner / K1 where applicable | Install | Revoke | Reset |
| --- | ---: | ---: | ---: | ---: |
| Kernel | 67,156 | 558k | 173k | 176k |
| Nexus | 64,131 | 628k | 154k | 151k |
| Plain Safe | 47,784 | 332k | 127k | 121k |
| Safe7579 | 81,415 / 82,070 | 571k | 127k | 121k |
| Protected Safe7579 | 94,484 / 95,138 | 597k | 162k | 147k |

The largest prefix leaves 4,862 gas under the local 100,000 budget, before adding any future validator work. These opt-in deployments have no execution-client recording or CLI or terminal qualification. Session regression tests replay the existing Phase 12.7 fixtures. No public transaction is required.
