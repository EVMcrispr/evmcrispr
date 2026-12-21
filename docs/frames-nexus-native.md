# Native Frames approval on Nexus 1.2.0

See [wallet-stored validator grants](frames-native-grants.md) for the separate Phase 12.8 experiment. The payment path below keeps its original signing rules.

A signed ERC-4337 operation installs [Frames7579](../modules/frames/contracts/Frames7579.sol) once as an executor (type 2) and as the static fallback handler (type 3) for three selectors. The [local tests](../modules/frames/test/integration/nexus-native.test.ts) demonstrate approval in the existing Nexus wallet’s address context. Both implementation slots and the existing K1 owner stay unchanged during installation. No ERC-8286 validator or account upgrade is required for this fixture.

The [shared deployment](../modules/frames/test/eels/README.md#one-frames7579-deployment) also serves Kernel 0.3.1. Each wallet controls its own installation and signing authority.

## How Nexus approves

1. A VERIFY frame targets Nexus. Its [fallback](https://github.com/bcnmy/nexus/blob/8db1a6e41780dd0cc85298b0cbe6ab493adc6bb5/contracts/base/ModuleManager.sol#L652-L682) forwards `verify(bytes)` with empty bytes by STATICCALL. It appends the original 20-byte caller to the 68-byte call. Only verification requires the draft caller. Ordinary callers can query `executionRoute()` (0) and `supportsApprovalMode(uint8)` (true only for 3).
2. The module asks Nexus to [execute as an installed executor](https://github.com/bcnmy/nexus/blob/8db1a6e41780dd0cc85298b0cbe6ab493adc6bb5/contracts/Nexus.sol#L167-L189). The only request it can make is a delegatecall to its own fixed `approveNexus()` function. This puts the verification code in Nexus’s address context.
3. The verifier checks the wallet, implementation, both roles, supported configuration and current K1 owner. It validates the owner’s signed claim and every payment. The trace shows one HASCLAIM followed by one combined APPROVE at the Nexus address. Nexus must return a one-element array containing the 32-byte ABI word for 3. The handler returns that word to the caller.
4. One to eight SENDER frames transfer ETH from Nexus. Every payment except the last carries the atomic flag. The wallet’s ordinary `execute` function remains restricted to its ERC-4337 EntryPoint.

The executor is trusted code with wallet privileges. The fixture binds the built-in validator using [deployment arguments](../packages/test-utils/src/onchain/smart-account.ts) and pinned runtime hashes. The module cannot discover a different deployment’s default validator on its own. Direct payments skip the wallet’s usual execution checks, so the verifier rejects active execution hooks, both pre-validation hooks and a configured registry. Only positive, empty-calldata transfers to nonzero recipients other than Nexus are permitted. Recipient code can run. The local fee cap is 0.01 ETH.

## Reproduce the local checks

With workspace dependencies, Bun and Anvil installed, run the following from the repository root.

```sh
cd modules/frames
bun --no-env-file test --config ./test/eels/wallets.toml --timeout 60000 ./test/integration/nexus-native.test.ts
```

- A bad UserOperation signature fails. Installation checks all three selectors for conflicts and rolls back as a unit on failure. Removing any selector or the executor disables approval. After removal, an owner-signed ERC-4337 payment still succeeds.
- After K1 rotation the previous owner fails and the new owner succeeds. A cleared owner, malformed frame, split group, wrong chain or stale nonce fails.
- Both paths deliver 7 + 12 wei with Nexus as the caller. A revert on 13 wei rolls back the first payment and logs. A trailing payment is skipped. The ERC-4337 comparison checks the matching EntryPoint operation event and reconciles the wallet balance and EntryPoint deposit with the reported gas charge and payment debit.
- The eight-payment prefix used **63,304 gas** in the simulator, including 3,100 reserved for proof verification and 100 for warm entry.

## Client replay and limits

Anvil runs the signed ERC-4337 operations on loopback chain 31337. The [shared harness](../modules/frames/test/integration/native-fork.ts) checks signatures with the [repository proof codec](../packages/viem-frames/src/proof-profile.ts) pinned at `c1f411a6`. Revm runs the deployed wallet and module bytecode with modeled TXPARAM, FRAMEPARAM, HASCLAIM and APPROVE for the [Phase 12 draft](https://github.com/ethereum/EIPs/blob/fe87cdec84fe63ad65fe6976fb9268d81a1beb0c/EIPS/eip-8141.md). The harness executes each signed payment and models the atomic group with a checkpoint, rollback and log filtering.

The [local Nethermind replay](../modules/frames/test/eels/README.md#native-wallet-replay) confirmed nested approval, atomic rollback, native nonce consumption, duplicate rejection, fee settlement and aggregate receipts. The stock tool reports EVM chain ID 1. The passing run used a one-line CLI fix for chain 31337. The [draft public mempool](https://eips.ethereum.org/EIPS/eip-8141#mempool) excludes these verification calls. Only the exact qualified fixtures can use `accounts:tx --via frames` in a [shared local session](../modules/frames/test/eels/README.md#shared-local-session). Public submission remains disabled. See also the [Kernel experiment](frames-kernel-native.md) and [separate treasury executor](frames-treasury-executor.md).
