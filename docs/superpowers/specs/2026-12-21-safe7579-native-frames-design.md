# Phase 12.3 · Native Frames verification on Safe7579

## What we will prove

On a disposable [Safe 1.5.0 proxy with Safe7579](../../../packages/test-utils/src/onchain/safe7579.ts), reproduce the limit of ordinary modules. Then test a reversible, owner-signed singleton change. Preserve the address, owner set, threshold, adapter roles, installed K1 validator, native Safe transactions and ERC-4337 operation. Run only on loopback chain 31337 using the [Phase 12 draft](https://github.com/ethereum/EIPs/blob/fe87cdec84fe63ad65fe6976fb9268d81a1beb0c/EIPS/eip-8141.md). No live upgrades, public sends, new signing keys, host changes or ERC-8286 dependency.

## Why test a singleton change

The [Nexus approach](../../frames-nexus-native.md) requires delegated verification to commit. [Safe’s module execution](https://github.com/safe-fndn/safe-smart-account/blob/v1.5.0/contracts/base/ModuleManager.sol#L112-L124) emits an event after the delegated call. [Static verification](https://eips.ethereum.org/EIPS/eip-214) forbids that event. Safe7579’s [static fallback](https://github.com/rhinestonewtf/safe7579/blob/1d7e41b2782b0a78b31df486c335debb4bf3b386/src/core/ExecutionHelper.sol#L190-L243) uses Safe’s simulation path, which deliberately reverts. Exercise both limits on the pinned contracts. A nested opcode or returned bytes alone cannot establish approval.

## Reversible migration

Bind a local singleton to one wallet, original singleton, adapter and K1 validator. Add one dedicated verification selector. Delegate all other calls to the original singleton, preserving caller, calldata, value, return data and reverts. Use immutable configuration and no new proxy storage fields. Refuse an occupied verification selector. Pin deployed code and verify the existing configuration before migration.

Use a separate, fixed-target helper called by delegatecall in a 2-of-3 signed Safe transaction to change only the singleton pointer in slot zero. Require the exact wallet, chain and expected starting singleton. Restore the original through the same owner path. Test insufficient signatures, stale transitions and recovery. No test may replace the wallet’s code or write its storage through RPC. Ordinary Safe nonces and signed operation fees may change.

## Explicit authority and payments

A signed verification argument selects either the owners or the pinned installed K1 validator. The owner route requires two distinct current owner claims on a three-owner Safe with threshold two. The K1 route checks installation and the current initialized K1 owner. Never combine partial votes or silently switch routes. Reject changed thresholds, missing adapter roles, active transaction or module guards, execution hooks and pre-validation hooks. The direct payment path skips those controls, so this experiment excludes configurations that rely on them.

Require one canonical secp256k1 proof per required signer, one combined VERIFY and a single atomic group of one to eight positive ETH transfers with empty calldata. Reject zero and self destinations, extra frames, malformed flags, blobs, nonempty nonce keys and fees above 0.01 ETH. The local harness checks signatures, chain and native nonce before exposing claims. Require successful outer verification and exactly one combined APPROVE in Safe context.

## Evidence

Compare both authorities through signed ERC-4337 and the modeled Frames path for 7 + 12 wei, second-call rollback and skipped trailing calls. Check caller, recipients, balances and surviving logs. Exercise owner or validator changes, removal of each adapter role, guard and hook refusal, ERC-1271 behavior and signed operation after restoration. Measure verification gas and run the complete Frames regression suite with independent review.

Distinguish local Anvil transactions from revm execution with draft opcodes and modeled atomicity. Independent client replay, actual native fee and nonce settlement, public relay, guarded wallets and other singleton versions remain unverified. Keep the existing inspection and submission gates intact.
