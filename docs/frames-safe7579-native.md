# Reusable SafeFrames for Safe 1.5.0

See [wallet-stored validator grants](frames-native-grants.md) for the separate Phase 12.8 experiment. The payment path below keeps its original signing rules.

One [SafeFrames contract](../modules/frames/contracts/SafeFrames.sol) has three reusable deployments, each with a fixed execution route. Each proxy keeps its address, owners, funds and nonce. The owners sign a native Safe transaction to change the singleton, the implementation behind their proxy. They can restore the original without affecting another wallet. No changes to the upstream Safe or Safe7579 contracts are needed.

| Deployment | Required configuration | Signed selection |
| --- | --- | --- |
| Plain, route 0 | No fallback handler or enabled Safe modules | Zero address for current owners |
| Safe7579, route 0 | Pinned adapter as both the fallback handler and the only enabled Safe module, no guards or hooks | Zero address for current owners or the pinned K1 validator |
| Protected Safe7579, route 1 | Same adapter with both policy guards and the pinned execution hook | Same owner or K1 choice |

The [fixture](../modules/frames/test/integration/safe-fork.ts) runs a 1-of-1 and a 2-of-3 proxy on each direct-payment deployment. The protected fixture covers 2-of-3 only. A shared signer can authorize separate requests, but its proof for one wallet fails on another wallet’s digest. A plain Safe never queries adapter selectors. Removing either Safe7579 role disables both Frames routes. There is no automatic switch to the plain profile.

## Activation and recovery

1. Check runtime hashes and simulate the [wallet-specific migration helper](../modules/frames/test/fixtures/SafeFramesMigration.sol) through the proxy before signing. The helper pins the original singleton, handler and replacement code hash together. These pins are specific to the deterministic local deployments.
2. The current owners sign a delegatecall to the helper. It checks the wallet, chain, starting pointer, [profile](../modules/frames/contracts/SafeFramesProfile.sol) and, on Safe7579, selector availability. The helper changes only slot zero. Ordinary Safe transactions still advance the Safe nonce.
3. The extension handles `verify(bytes)`, `supportsApprovalMode(uint8)` and `executionRoute()`. Pass `abi.encode(selected, signers)` with an address and an address array to `verify`. Only mode 3 is supported. Other calls go to the original singleton. It has full implementation privileges and adds one delegatecall to ordinary operations. It introduces no new proxy storage fields.
4. Sign another Safe transaction to restore the original pointer. Recovery checks the wallet and expected replacement independently of eligibility for Frames. The wallet’s normal authorization and guards still apply. The tests restore a Safe with three signatures after raising its threshold above the supported range.

## Approval rules and measured cost

The owner route requires exactly the current threshold of distinct secp256k1 owner claims. Thresholds of one and two are supported. Any higher threshold suspends both Frames routes. Explicit K1 selection requires one proof from the current owner of the installed, initialized validator on that Safe. K1 is an independent authority. Removing K1 leaves the owner route available.

Direct SENDER payments require both guard slots and all hooks to be empty. A protected Safe7579 wallet must use the single self-call described below. SafeL2, other Safe versions and compatibility fallback handlers are outside this fixture.

Each request must produce a single combined APPROVE at the Safe address. One atomic group may contain one to eight positive ETH transfers with empty calldata. Zero and self destinations are rejected. Recipient code can run. The fee ceiling is 0.01 ETH.

| Modeled verification gas for eight payments | 1-of-1 Safe | 2-of-3 Safe |
| --- | ---: | ---: |
| Plain, owners | 38,906 | 47,159 |
| Safe7579, owners | 71,878 | 80,131 |
| Safe7579, K1 | 80,869 | 80,895 |
| Protected Safe7579, owners | Untested | 93,200 |
| Protected Safe7579, K1 | Untested | 93,963 |

The local 100,000 gas budget includes 3,100 per proof and 100 for warm entry. These figures cover verification only.

## Safe{Policies} and a Safe7579 execution hook

The [protected fixture](../modules/frames/test/integration/safe-protected-policy.ts) starts with a 2-of-3 Safe, K1, the same [SafePolicyGuard](https://github.com/safe-research/policy-engine/tree/cc90e15a6579703923ccd3c3b432863cb4f56d3a) in both guard slots and a [local execution hook](../modules/frames/test/fixtures/Safe7579TestHook.sol). They stay installed through activation and restoration. The verifier checks the guard and hook runtimes at activation and on each request. Pre-validation hooks, partial configurations and unknown runtimes remain unsupported.

| Action | Who enforces it |
| --- | --- |
| Activate or restore | The transaction guard checks a separate permission for each owner-signed delegatecall. Only the pinned wallet helper, exact selector, zero value and no arguments are allowed. |
| Pay through Frames | Owners or K1 authorize one zero-value SENDER call to the Safe. Safe7579 runs its hook around one reverting `execute` batch, even for one payment. |
| Check each recipient | The module guard sees the adapter calling a batch helper. The [local batch policy](../modules/frames/test/fixtures/Safe7579BatchPolicy.sol) checks the wrapper and submits every child payment to the same guard. The [treasury executor](frames-treasury-executor.md#safepolicies-compatibility) uses a separate `executeReturn` rule. |

With either authority, 7 + 12 wei reached the two recipients in order. An unlisted second recipient stopped the batch before either payment. A veto before or after execution left no payment, hook counter change or batch log. When the second recipient rejected 13 wei, the first payment rolled back and the third was skipped. The revm trace shows call destinations, logs and reverts. Anvil’s ERC-4337 trace also records attempted values and calldata.

The owners needed separate guard permissions for activation and restoration. In an isolated recovery test, changing the local hook’s runtime hash disabled Frames while the owners could still restore the original Safe. Changing the local guard’s runtime hash also blocked activation and verification. These tests changed only the external test contracts.

**The caller matters.** Recipients see the Safe on both routes. The hook sees the Safe as original caller for Frames and the EntryPoint for ERC-4337. In the [comparison](../modules/frames/test/integration/safe-protected-execution.test.ts), a hook configured to reject the Safe blocked Frames while accepting the signed UserOperation. This rules out assuming compatibility for arbitrary hooks.

The [verification tests](../modules/frames/test/integration/safe-protected.test.ts) check the actual signed bytes, including mode, lengths and offsets. Recipient permissions and hook decisions run during execution, after approval. A veto can still cost fees. The local fixture prefunds the EntryPoint deposit. The configured Nethermind replay below measures the wallet’s Frames fee separately from the EntryPoint deposit.

## Why the existing module paths failed

The [Nexus experiment](frames-nexus-native.md) used an executor to bring verification back into the wallet. On the [pinned Safe7579 deployment](../scripts/sync-smart-account-fixtures.ts#L97), a VERIFY call needs both a successful return and a committed APPROVE in Safe’s address context.

- **Ordinary module execution.** A read-only delegatecall returned the Safe threshold in ordinary execution. In static execution, [Safe’s result event](https://github.com/safe-fndn/safe-smart-account/blob/v1.5.0/contracts/base/ModuleManager.sol#L112-L124) reached LOG2 and failed under [static call rules](https://eips.ethereum.org/EIPS/eip-214). An installed CALL fallback through the original proxy also failed at the log.
- **Static fallback.** The installed static handler returned its own address. The trace shows Safe reverting the inner simulation. [Safe7579 extracts the return bytes](https://github.com/rhinestonewtf/safe7579/blob/1d7e41b2782b0a78b31df486c335debb4bf3b386/src/core/ExecutionHelper.sol#L190-L243), so the outer call succeeds. This path supplies data without committing an approval by Safe.

These results apply to the two paths tested. They explain why this fixture needs a change to the implementation.

## Reproduce the checks

From the repository root with workspace dependencies, Bun and Anvil installed, run

```sh
cd modules/frames
bun --no-env-file test --config ./test/eels/wallets.toml --timeout 60000 ./test/integration/safe-*.test.ts
```

- [The tests](../modules/frames/test/integration/safe-native.test.ts) exercise native payments on both direct-payment profiles before, during and after activation. Safe7579 also retains ERC-1271 owner signatures and both signed ERC-4337 paths. A restored plain Safe returns empty bytes for the unknown selector. The trace confirms it issues no APPROVE.
- Both direct-payment profiles deliver 7 + 12 wei with Safe as caller in the Frames model. A second call that rejects 13 wei rolls back the payment and logs and skips a trailing 17 wei payment. On Safe7579 the [comparison](../modules/frames/test/integration/native-fork.ts) also checks Anvil call traces for signed ERC-4337 batches, recipient balances, EntryPoint outcomes, wallet debit, deposit and gas charge.
- The [test compiler](../modules/frames/scripts/compile-treasury.ts) emits draft instructions. The harness verifies proof signatures using the [repository codec](../packages/viem-frames/src/proof-profile.ts), checks the chain and nonce, and models the [Phase 12 draft](https://github.com/ethereum/EIPs/blob/fe87cdec84fe63ad65fe6976fb9268d81a1beb0c/EIPS/eip-8141.md) opcodes and atomic group in revm.

The [local Nethermind replay](../modules/frames/test/eels/README.md#native-wallet-replay) covered plain Safe and Safe7579 with 2-of-3 owners, the separate Safe7579 K1 path, and both protected paths. The stock tool reports EVM chain ID 1. With a one-line CLI fix for chain 31337, Nethermind confirmed rollback, native nonce consumption, duplicate rejection, fees and aggregate receipts. Protected execution retained its hook and policy restrictions on both paths. The 1-of-1 cases remain modeled.

Other Safe versions, SafeL2 and broader configurations remain unverified. The proxy uses delegatecall during verification, which the [draft public mempool rules](https://github.com/ethereum/EIPs/blob/fe87cdec84fe63ad65fe6976fb9268d81a1beb0c/EIPS/eip-8141.md#mempool) restrict. Only the exact qualified fixtures can use `accounts:tx --via frames` in a [shared local session](../modules/frames/test/eels/README.md#shared-local-session). Public submission remains disabled. No public transaction or live upgrade was performed.
