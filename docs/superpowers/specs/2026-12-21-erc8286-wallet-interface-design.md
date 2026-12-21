# Phase 12.7 · Common ERC-8286 wallet interface

## Decision

Expose the three [ERC-8286 account methods](https://eips.ethereum.org/EIPS/eip-8286#account-interface) at the existing wallet address. Keep [Frames7579](../../../modules/frames/contracts/Frames7579.sol) and [SafeFrames](../../../modules/frames/contracts/SafeFrames.sol) separate. Pin each Safe route at deployment. The universal prototype required an extra Safe storage slot and more verification gas. Inferring the route from the current guards would let a configuration change silently change the approved execution path.

This phase covers the account interface and current combined approval only. The existing owners still authorize payments. Versioned validator lifecycle, external validators, post-quantum migration and broader host integration follow in 12.8–12.11. The [reference account](../../../modules/frames/contracts/FrameAccount8286.sol) retains its own validator-selection encoding. Three matching selectors establish neither complete ERC-8286 conformance nor public relay eligibility.

## Account behavior

| Call at the wallet | Expected result for an active, supported configuration |
| --- | --- |
| `verify(bytes)` | Within VERIFY, approve execution and payment together in wallet context and return the ABI word for `uint8(3)`. Revert on refusal. |
| `supportsApprovalMode(uint8)` | Return true only for 3. Test 0, 1, 2, 3, 4 and 255. |
| `executionRoute()` | Return the pinned route. Protocol dispatch is 0 and contract dispatch is 1. |

Read-only queries must work outside Frames. They describe the installed configuration. A positive query alone never authorizes signing or a transaction. Treat missing, incomplete, malformed or conflicting discovery as unavailable. Require the complete installation during verification. A change to supported authority or guards must never activate a different signing or execution path.

Use one public selector with canonical ABI-encoded payloads. Each wallet derives its family from the pinned execution context. The caller cannot select a different verifier implementation or route.

| Wallet | Contents of the bytes argument | Route and allowed body |
| --- | --- | --- |
| Kernel 0.3.1 | ABI encoding of the existing ordered array of address and amount pairs | 1 · One self-call to the exact reverting ERC-7579 batch |
| Nexus 1.2.0 | Empty bytes | 0 · One atomic group of direct SENDER payments |
| Plain Safe 1.5.0 | ABI encoding of zero address and the current owner signer list | 0 · Direct payments |
| Unguarded Safe7579 | ABI encoding of the selected validator and signer list, with zero selecting owners | 0 · Direct payments |
| Protected Safe7579 | Same signer selection as unguarded Safe7579 | 1 · One exact Safe7579 self-call that runs the module guard and execution hook |

Validate both the outer ABI and any nested encoding. Reject unknown selectors, trailing bytes, noncanonical offsets, wrong signers, disallowed scope and incorrect bodies. Preserve the existing chain, caller, sender, proof, nonce, fee, recipient and atomicity checks. Continue to accept only one to eight positive ETH transfers, empty recipient calldata and a maximum total fee of 0.01 ETH. The local proof profile remains unchanged. Never downgrade a denied request to payment-only approval.

## Installation and recovery

**Kernel.** Install all three delegatecall selectors together in an owner-authorized operation. Check every slot for occupancy before submission. This preflight has the same race limitation as the existing selector check. Validate the proxy, implementation, handler, call type, hook and current ECDSA root. Preserve unrelated selectors and permissions. Remove only the installed selectors.

**Nexus.** Keep the executor and install three static fallback selectors. Check all three slots before submission. For the empty payload the wallet receives 68 bytes of calldata and forwards 88, including the 20-byte caller suffix. Require the draft caller only for verification. Both queries accept ordinary callers. Only verification may make the existing fixed executor round trip. The callback approves in Nexus context. Require a one-element result array from the executor, with the sole entry exactly the ABI word for 3. Propagate that word through the outer handler. A failed or malformed nested response cannot count as success. Retain the current K1, no-hook and no-registry constraints. Test removal of each selector and the executor separately.

**Safe.** Use three reusable singleton deployments of the same contract, one for each Safe profile above. Bind the original singleton, handler, validator and route to the expected deployment. The existing owner-signed helper checks the profile, replacement runtime and availability of all three selectors before activation. It changes only slot zero. Preserve forwarding of other calls, return bytes and reverts. Require the exact supported guards and hook for protected execution. Refuse verification after profile drift. Restoring the original singleton remains subject to ordinary owner authorization and guard permissions, independent of Frames eligibility.

## Evidence and release boundary

1. Test discovery and verification through actual wallet addresses on disposable chain 31337. Verify one scope-3 APPROVE in wallet context and exactly one 32-byte ABI result at the outer boundary. Assert both independently. An uninstalled fallback returning empty bytes is never approval.
2. Run signed lifecycle tests for occupied selectors, partial installation, rotation, removal, reinstallation, mismatched Safe routes and recovery. Confirm ERC-4337 and existing Safe authorization still work. Compare 7 + 12 wei success with second-payment rollback and skipped trailing work. Measure the eight-payment prefixes against the 100,000 gas model.
3. Update the independent test encoders and local session builder together. Check the same signed calldata in rehearsal and replay. Changing bytecode or signed bytes invalidates old evidence. Use an explicit, local configured-client qualification for replacement recordings before accepting new session pins. Keep routine reruns fixture-only, with no automatic client startup or fallback to stale evidence.
4. Check the affected CLI and terminal sessions, package types, formatting and guides. Independently review the contracts and tests. Document any client or wallet that cannot meet the return or installation contract. Keep that profile unavailable until resolved.

No public transactions, live account upgrades, public network qualification, new validator installation API or ERC-4337 fallback on refusal.
