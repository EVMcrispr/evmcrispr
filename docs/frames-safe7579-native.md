# Reusable SafeFrames for Safe 1.5.0

One [SafeFrames contract](../modules/frames/contracts/SafeFrames.sol) serves four local Safes through two deployments. Each proxy keeps its address, owners, funds and nonce. The owners sign a native Safe transaction to change the singleton, the implementation behind their proxy. They can restore the original without affecting another wallet. No changes to the upstream Safe or Safe7579 contracts are needed.

| Deployment | Required configuration | Signed selection |
| --- | --- | --- |
| Plain | No fallback handler or enabled Safe modules | Zero address for current owners |
| Safe7579 | Pinned adapter as both the fallback handler and the only enabled Safe module | Zero address for current owners or the pinned K1 validator |

The [fixture](../modules/frames/test/integration/safe-fork.ts) runs a 1-of-1 and a 2-of-3 proxy on each deployment. A shared signer can authorize separate requests, but its proof for one wallet fails on another wallet’s digest. A plain Safe never queries adapter selectors. Removing either Safe7579 role disables both Frames routes. There is no automatic switch to the plain profile.

## Activation and recovery

1. Check runtime hashes and simulate the [wallet-specific migration helper](../modules/frames/test/fixtures/SafeFramesMigration.sol) through the proxy before signing. The helper pins the original singleton, handler and replacement code hash together. These pins are specific to the deterministic local deployments.
2. The current owners sign a delegatecall to the helper. It checks the wallet, chain, starting pointer, [profile](../modules/frames/contracts/SafeFramesProfile.sol) and, on Safe7579, selector availability. The helper changes only slot zero. Ordinary Safe transactions still advance the Safe nonce.
3. The extension handles `verifySafe(address,address[])` and delegates other calls to the original singleton. It has full implementation privileges and adds one delegatecall to ordinary operations. It introduces no new proxy storage fields.
4. Sign another Safe transaction to restore the original pointer. Recovery checks the wallet and expected replacement independently of eligibility for Frames. The wallet’s normal authorization and guards still apply. The tests restore a Safe with three signatures after raising its threshold above the supported range.

## Approval rules and measured cost

The owner route requires exactly the current threshold of distinct secp256k1 owner claims. Thresholds of one and two are supported. Any higher threshold suspends both Frames routes. Explicit K1 selection requires one proof from the current owner of the installed, initialized validator on that Safe. K1 is an independent authority. Removing K1 leaves the owner route available.

The verifier rejects active transaction or module guards, including Safe{Policies}, and execution or pre-validation hooks. Direct SENDER payments would skip those controls. SafeL2, other Safe versions and compatibility fallback handlers are outside this fixture.

Each request must produce a single combined APPROVE at the Safe address. One atomic group may contain one to eight positive ETH transfers with empty calldata. Zero and self destinations are rejected. Recipient code can run. The fee ceiling is 0.01 ETH.

| Modeled verification gas for eight payments | 1-of-1 Safe | 2-of-3 Safe |
| --- | ---: | ---: |
| Plain, owners | 37,288 | 45,626 |
| Safe7579, owners | 55,822 | 64,160 |
| Safe7579, K1 | 64,921 | 64,947 |

The local 100,000 gas budget includes 3,100 per proof and 100 for warm entry. These figures cover verification only.

## Why the existing module paths failed

The [Nexus experiment](frames-nexus-native.md) used an executor to bring verification back into the wallet. On the [pinned Safe7579 deployment](../scripts/sync-smart-account-fixtures.ts#L97), a VERIFY call needs both a successful return and a committed APPROVE in Safe’s address context.

- **Ordinary module execution.** A read-only delegatecall returned the Safe threshold in ordinary execution. In static execution, [Safe’s result event](https://github.com/safe-fndn/safe-smart-account/blob/v1.5.0/contracts/base/ModuleManager.sol#L112-L124) reached LOG2 and failed under [static call rules](https://eips.ethereum.org/EIPS/eip-214). An installed CALL fallback through the original proxy also failed at the log.
- **Static fallback.** The installed static handler returned its own address. The trace shows Safe reverting the inner simulation. [Safe7579 extracts the return bytes](https://github.com/rhinestonewtf/safe7579/blob/1d7e41b2782b0a78b31df486c335debb4bf3b386/src/core/ExecutionHelper.sol#L190-L243), so the outer call succeeds. This path supplies data without committing an approval by Safe.

These results apply to the two paths tested. They explain why this fixture needs a change to the implementation.

## Reproduce the checks

From the repository root with workspace dependencies, Bun and Anvil installed, run

```sh
cd modules/frames
bun --no-env-file test --timeout 60000 ./test/integration/safe-native.test.ts
```

- [The tests](../modules/frames/test/integration/safe-native.test.ts) exercise native payments on both profiles before, during and after activation. Safe7579 also retains ERC-1271 owner signatures and both signed ERC-4337 paths. A restored plain Safe returns empty bytes for the unknown selector. The trace confirms it issues no APPROVE.
- Both profiles deliver 7 + 12 wei with Safe as caller in the Frames model. A second call that rejects 13 wei rolls back the payment and logs and skips a trailing 17 wei payment. On Safe7579 the [comparison](../modules/frames/test/integration/native-fork.ts) also checks Anvil call traces for signed ERC-4337 batches, recipient balances, EntryPoint outcomes, wallet debit, deposit and gas charge.
- The [test compiler](../modules/frames/scripts/compile-treasury.ts) emits draft instructions. The harness verifies proof signatures using the [repository codec](../packages/viem-frames/src/proof-profile.ts), checks the chain and nonce, and models the [Phase 12 draft](https://github.com/ethereum/EIPs/blob/fe87cdec84fe63ad65fe6976fb9268d81a1beb0c/EIPS/eip-8141.md) opcodes and atomic group in revm.

Independent client replay is still needed for actual Frames rollback, nonce consumption, replay rejection, fees and receipts. Other Safe versions, SafeL2 and broader configurations remain unverified. The proxy uses delegatecall during verification, which the [draft public mempool rules](https://github.com/ethereum/EIPs/blob/fe87cdec84fe63ad65fe6976fb9268d81a1beb0c/EIPS/eip-8141.md#mempool) restrict. The existing inspection and submission gates remain unchanged. No public transaction or live upgrade was performed.
