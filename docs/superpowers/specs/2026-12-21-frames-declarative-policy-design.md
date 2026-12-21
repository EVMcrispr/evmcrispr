# Phase 12 · Simple local Frames policies

## ERC-8286 boundary

Standardize the lifecycle and approval semantics only. An account installs a policy through its authorized management path. A signed request binds the active policy and revision. Replacement or removal invalidates the revision, including after reinstall. Missing, stale or ambiguous authority fails closed.

The account checks the authorized dispatch and fee commitment before approving. Refusal reverts. A request requiring payment and execution together cannot silently become payment only. Each implementation chooses its own language and encoding.

## EVMcrispr scope

Generalize the [treasury prototype](../../frames-treasury-executor.md) to a small list of ETH recipients sharing one allowance. This example uses 20 wei to make the accounting easy to test.

```text
ALL(
  THRESHOLD(2, CLAIM(Alice), CLAIM(Bob), CLAIM(Carol)),
  ONLY_ETH_TRANSFERS_TO(Treasury, Operations),
  MAX_TOTAL_VALUE(20 wei),
  MAX_FEE(0.01 ETH)
)
```

These four rules are mandatory. The host offers a typed builder with one fixed conjunction. Each policy permits one to three distinct keys, one to three distinct nonzero recipients and one to eight positive ETH transfers with empty calldata. Exclude the wallet and executor as recipients. Count each key once. Require exactly the selected threshold of valid transaction proofs. All recipients share a cumulative allowance for the grant. The fee ceiling applies per transaction.

Keep the existing single-recipient format, policy IDs and signed bytes unchanged. Use a separate version 2 encoding for the new policy. Sort recipients by numeric address and reject duplicates, unknown versions and noncanonical bytes. Bind the ordered list of recipient indices and amounts, policy ID and revision in signed verification data. Preserve transfer order and repeated recipients.

## How Safe7579 owners add a policy

The extension point is the wallet's existing module lifecycle. A Safe with the Safe7579 adapter enabled as its module and fallback handler can authorize `installModule(2, executor, policyData)` through its normal owner threshold. The adapter registers the executor, and the Safe calls its `onInstall`. The executor is the dedicated Frames sender. Its local code checks the grant in `VERIFY`. In the execution body it calls `Safe.executeFromExecutor`, which reaches the adapter, checks registration and runs one reverting batch from the Safe.

Owners can remove the executor and install a revised grant, or choose another implementation for a different kind of policy. The [pinned adapter](https://github.com/rhinestonewtf/safe7579/blob/1d7e41b2782b0a78b31df486c335debb4bf3b386/src/core/ModuleManager.sol#L131-L185) maintains a list of executors. Each grants independent authority. Installing a second executor does not restrict the first. Budgets are per grant. Review executor code before installing it because registration itself authorizes execution. The wallet's installation threshold and the grant's per-batch signer threshold are independent.

A [global type-4 hook](https://github.com/rhinestonewtf/safe7579/blob/1d7e41b2782b0a78b31df486c335debb4bf3b386/src/core/ModuleManager.sol#L362-L430) can veto adapter execution across grants. The pinned adapter has one hook slot. Direct Safe transactions and unrelated Safe modules are separate paths that need their own [guard coverage](https://github.com/safe-research/policy-engine/blob/cc90e15a6579703923ccd3c3b432863cb4f56d3a/contracts/SafePolicyGuard.sol). A hook can reject after the sender has committed to fees. Keep the sender's own grant checks local and preserve existing hooks. This scope adds no new guard, hook or rule registry.

## Execution and tests

- The TypeScript reviewer and directly deployed executor enforce the same four rules. The reviewer presents recipients, amounts, aggregate value, remaining allowance and fee cap. Recheck registration, runtime, policy, nonce and funding before signing.
- Use only sender state, transaction claims and frame introspection in verification. Require a single combined approval and exactly one self-targeted dispatch to the wallet's reverting ERC-7579 batch. Compare the complete expected calldata. Recheck and debit on execution. A revert restores the allowance.
- Test Kernel, Nexus and Safe7579 through their existing authorities. Send 7 and 12 wei to different recipients, then show that only 1 wei remains. Reject split overspending, changed recipients, duplicate votes and stale revisions. Force second-call failure and confirm rollback of balances, logs and allowance. Verify removal, reinstall, recovery and continued ERC-4337 operation.
- Measure the largest supported signer, recipient and batch combinations locally. Include proof and entry access charges in the [100,000 execution-gas prefix budget](https://github.com/ethereum/EIPs/blob/fe87cdec84fe63ad65fe6976fb9268d81a1beb0c/EIPS/eip-8141.md#mempool). Trace for prohibited operations. Refuse unsupported shapes. Local opcode simulation leaves public relay unverified.

Defer alternative signer groups, Safe policy encoding, generic calls, tokens and new EVML commands. Keep draft leanSPHINCS review-only, use secp256k1 for signed local tests and leave public sends disabled. No changes to the forum draft or ERC pull request.
