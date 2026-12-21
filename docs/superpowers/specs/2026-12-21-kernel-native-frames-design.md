# Phase 12.1 · Native Frames approval on Kernel

## What the experiment must show

A disposable Kernel 0.3.1 wallet uses its existing ECDSA root owner to approve one atomic ETH batch. Kernel keeps its address, proxy implementation and ERC-4337 path. Kernel is the Frames sender, verification target, approving address and caller observed by recipients. Request combined payment and execution approval. Distinguish the requested payer from independently observed fee settlement.

Run on loopback chain 31337 with the [Phase 12 draft](https://github.com/ethereum/EIPs/blob/fe87cdec84fe63ad65fe6976fb9268d81a1beb0c/EIPS/eip-8141.md). Keep the [treasury executor](../../frames-treasury-executor.md), ERC-8286 reference accounts, Devnet profiles, inspection and submission paths unchanged. No public sends.

## How the extension works

Install one dedicated verification selector through a signed EntryPoint UserOperation on the [pinned wallet](../../../packages/test-utils/src/onchain/smart-account.ts). Check its availability first. Use Kernel’s [delegatecall selector extension](https://github.com/zerodevapp/kernel/blob/03f7f5cf5871cda0070e4223f196f5b577f6cde2/src/core/SelectorManager.sol#L44-L60) with no hook. This is specific to Kernel. A [standard ERC-7579 fallback](https://eips.ethereum.org/EIPS/eip-7579#fallback) executes in the handler’s context. An implementation upgrade would require a separate storage and authority review.

Delegatecall gives the module wallet privileges. Pin its code and bind it to the fixture wallet and its ECDSA validator. Use immutable configuration and no wallet storage writes in verification. Require the current root to match that validator, the supported no-hook configuration and a nonzero live owner. Read the owner on every verification. Never authorize a cached owner, separate signer, arbitrary validator or session key. Broader ERC-1271 support would need a separate analysis of signer permissions and message encoding.

## What the signature permits

Use one canonical secp256k1 proof for the complete signed transaction, one VERIFY targeting Kernel and one SENDER self-call to Kernel’s existing `execute`. Check the draft caller, chain, sender, frame count, order, targets, modes, flags, outer values, proof claim and a bounded fee. Use empty nonce keys and no blobs. Validate the signature before exposing its claim. Reject extra frames even when validly signed.

Reconstruct the complete canonical reverting ERC-7579 batch from one to eight ordered payments with positive amounts, nonzero recipients other than Kernel and empty calldata. Check exact verification and execution bytes. Exclude arbitrary calldata, privileged self-calls, delegatecall execution and partial success. An empty-data payment can invoke recipient code. Use a receiver that records the caller and can revert.

## Evidence and limits

- Prove absence before installation, rejected unauthorized installation, successful signed installation, unchanged implementation and authority, owner rotation at a fresh nonce and removal by the existing authority. Demonstrate continued signed ERC-4337 execution.
- On a local fork run the deployed proxy, implementation and fallback bytecode in static verification. Require exactly one observed combined APPROVE in Kernel’s address context, a successful outer return and no approval from a direct module call. Never infer approval from return data alone.
- Exercise 7 + 12 wei and second-call rollback through both routes. Compare balances, caller and surviving effects. Reject wrong signatures, stale owners, changed or malformed bodies, excessive fees, unsupported authority and additional frames. Keep native nonce and EntryPoint nonce evidence distinct.
- Report which draft opcodes, nonce checks and fees are simulated. Measure verification gas. Leave client replay, real fee and nonce settlement, ERC-1271 generalization and EVML routing for subsequent work. The [public mempool rules](https://eips.ethereum.org/EIPS/eip-8141#mempool) exclude the proxy and fallback delegatecalls during verification. Local evidence alone cannot enable public submission.
