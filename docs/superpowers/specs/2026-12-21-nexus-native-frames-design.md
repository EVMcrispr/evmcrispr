# Phase 12.2 · Native Frames approval on Nexus

## Goal

Test the [pinned Nexus 1.2.0 wallet](../../../packages/test-utils/src/onchain/fixtures/nexus.json) with its current built-in K1 owner, no hooks and no registry. Preserve the address, both implementation slots, validator and ERC-4337 path. Use the same [local EIP-8141 draft](https://github.com/ethereum/EIPs/blob/fe87cdec84fe63ad65fe6976fb9268d81a1beb0c/EIPS/eip-8141.md) and disposable chain 31337 as [Kernel](../../frames-kernel-native.md). No public sends, upgrade, ERC-8286 dependency, changes to host routing or extra signer.

## One module, two roles

An owner-signed ERC-4337 batch installs a dedicated executor (type 2) and a single static verification fallback (type 3). The [fallback](https://github.com/bcnmy/nexus/blob/8db1a6e41780dd0cc85298b0cbe6ab493adc6bb5/contracts/base/ModuleManager.sol#L652-L682) forwards the original caller. The module checks the wallet and the appended draft entry address, then calls [executeFromExecutor](https://github.com/bcnmy/nexus/blob/8db1a6e41780dd0cc85298b0cbe6ab493adc6bb5/contracts/Nexus.sol#L167-L189) on Nexus. Its only permitted delegation is back to a fixed verification function on that same module. There is no caller-selected delegate, generic execution or payment entry point.

The delegated verifier runs in Nexus’s address context. Bind the wallet, implementation, default validator and module to this deployment. Require the exact installed roles, supported static selector, empty execution and pre-validation hooks, no registry, initialized K1 owner and the owner’s signed claim. Never write wallet storage during verification. The executor has wallet privileges and must be trusted. A successful outer call alone proves nothing. Require a trace of HASCLAIM followed by exactly one combined APPROVE at the Nexus address and a successful outer return.

## Native execution

Use one canonical secp256k1 proof, one VERIFY targeting Nexus and one to eight SENDER payments in a single atomic group. Require the atomic flag on every payment except the last. Verify every frame, positive value, zero-length calldata, nonzero recipient distinct from Nexus, and a 0.01 ETH fee ceiling. Reject extra frames, noncanonical verification input, blobs and nonempty nonce keys. Use the signed snapshot throughout. No second fallback selector is required.

Direct payments skip Nexus’s execution entry point. This scope excludes hook and registry configurations. Empty calldata can still invoke recipient code. On the local fork, model atomic groups with a checkpoint, roll back balances and logs on failure and skip remaining calls.

## Acceptance

- Prove absence before installation, unauthorized and failed installation, both roles required, individual removal, continued signed ERC-4337 operation and unchanged wallet implementation and owner. Exercise K1 rotation, rejecting the old key and accepting the new one.
- Reject unsupported configurations, wrong signers, malformed frames, direct calls, stale nonce and wrong chain. Compare caller, order, logs and balance deltas with signed ERC-4337 for 7 + 12 wei and a second payment that reverts. Measure the eight-payment verification prefix.
- Keep the existing Kernel and treasury checks intact. Record simulated draft opcodes, modeled atomicity and measured gas separately from client inclusion, actual fee and nonce settlement. [Public relay](https://eips.ethereum.org/EIPS/eip-8141#mempool) remains blocked by verification calls. An independent client replay is required before exposing a route. If nested approval fails, document the blocker before considering an upgrade.
