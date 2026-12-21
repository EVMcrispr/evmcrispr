# Native Frames approval on Kernel 0.3.1

See [wallet-stored validator grants](frames-native-grants.md) for the separate Phase 12.8 experiment. The payment path below keeps its original signing rules.

The [local experiment](../modules/frames/test/integration/kernel-native.test.ts) keeps the existing Kernel address, implementation and ECDSA validator. A signed ERC-4337 operation installs [Frames7579](../modules/frames/contracts/Frames7579.sol) as a type 3 fallback for three selectors. Kernel itself approves the transaction and sends the ETH. Removing any one of the three selectors disables this path and leaves ERC-4337 usable.

The [shared deployment](../modules/frames/test/eels/README.md#one-frames7579-deployment) also serves Nexus 1.2.0. Each wallet controls its own installation and signing authority.

## Reproduce the experiment

With the workspace dependencies, Bun and Anvil installed, run the following from the repository root.

```sh
cd modules/frames
bun --no-env-file test --config ./test/eels/wallets.toml --timeout 60000 ./test/integration/kernel-native.test.ts
```

The test deploys the [pinned wallet](../packages/test-utils/src/onchain/fixtures/kernel.json) to a fresh loopback node on chain 31337. It checks the proxy, implementation, ECDSA validator and module runtime hashes, including deployment-specific immutables. The [test compiler](../modules/frames/scripts/compile-treasury.ts) uses solc 0.8.28 and replaces five reverting Yul stubs with draft instructions. Plain Solidity compilation leaves the verifier disabled.

## What was observed

1. An invalid UserOperation signature leaves the slots empty. A valid operation installs `verify(bytes)`, `supportsApprovalMode(uint8)` and `executionRoute()` together using Kernel’s [delegatecall extension](https://github.com/zerodevapp/kernel/blob/03f7f5cf5871cda0070e4223f196f5b577f6cde2/src/core/SelectorManager.sol#L44-L60). The extension runs with wallet privileges. Kernel reports route 1 and supports only combined mode 3. Encode the ordered `(address,uint256)[]` payment list with `abi.encode` and pass those bytes to `verify`. Only the pinned no-hook ECDSA root is supported.
2. The harness verifies a secp256k1 proof over the signed request. The simulated VERIFY trace shows one `HASCLAIM` for verifier `0x81a1` and one `APPROVE` with scope 3 in Kernel’s context. The module reads the current owner. After rotation the previous owner fails and the new one succeeds. Replacing the root validator disables approval even with the same owner.
3. One SENDER self-call invokes Kernel’s existing `execute` with an exact reverting batch of one to eight positive ETH transfers. Recipient calldata is empty. Recipient contracts can still run code. The local fee ceiling is 0.01 ETH. Installing Frames7579 adds no spending allowance, recovery path or secondary key.
4. Both Frames simulation and signed ERC-4337 execution deliver 7 + 12 wei with Kernel as the caller. A second payment of 13 wei triggers the test receiver’s revert and leaves no payments or recipient logs. The test checks the matching EntryPoint operation outcome independently of the outer receipt.

## Existing selectors and permissions

**Any occupied interface selector blocks the rehearsal.** The test reads `selectorConfig` for all three slots before submitting the installation. This check is off-chain and cannot prevent a change before execution. In a separate control, Kernel 0.3.1 accepted a direct owner-signed install over an occupied selector. Removing Frames then left the slot empty. Kernel did not restore the previous handler.

For a different selector, the test installs a CALL fallback for `ecdsaValidatorStorage(address)` using another deployment of the pinned ECDSA contract. A separate type 1 ECDSA validator grants its signer access to that getter. Before installing Frames, while installed and after removal, the test checks the fallback target, hook, call type, wallet-specific return value and validator permissions. At each stage the secondary signer’s ERC-4337 operation succeeds for the getter. Its ETH batch reverts without a matching UserOperation event. Neither `execute` nor `verify` appears in its selector grants.

With both extensions installed, the root owner’s proof approves the modeled batch and the secondary signer’s proof fails. The experiment covers this specific no-hook configuration only. It adds no session-key or policy support and does not qualify the additional configuration for the shared local session.

## Limits of this evidence

Anvil runs the signed lifecycle and ERC-4337 transactions. Revm executes the real wallet and module bytecode on a fork. The [harness](../modules/frames/test/integration/treasury-fork.ts) models TXPARAM, FRAMEPARAM, FRAMEDATACOPY, HASCLAIM and APPROVE against the [Phase 12 draft](https://github.com/ethereum/EIPs/blob/fe87cdec84fe63ad65fe6976fb9268d81a1beb0c/EIPS/eip-8141.md). It uses the repository’s [proof codec](../packages/viem-frames/src/proof-profile.ts) and canonical secp256k1 claim. The eight-payment prefix measured **66,014 gas** including 3,100 reserved for proof verification and 100 for warm entry. This is a simulator estimate.

The harness checks the signed chain and current native nonce before exposing claims. It runs the approved body separately. The separate [local Nethermind replay](../modules/frames/test/eels/README.md#native-wallet-replay) confirmed rollback, one native nonce increment, stale-byte rejection, fee settlement and aggregate receipts for the installed Kernel. The stock tool reports EVM chain ID 1. The passing run used a one-line CLI fix for chain 31337. The [draft public mempool rules](https://eips.ethereum.org/EIPS/eip-8141#mempool) exclude the proxy and selector delegatecalls and external validator reads during verification. Only the exact qualified fixtures can use `accounts:tx --via frames` in a [shared local session](../modules/frames/test/eels/README.md#shared-local-session). Public submission remains disabled.

The [separate treasury experiment](frames-treasury-executor.md) uses its own sender and allowance. Existing ERC-8286 accounts keep their reference route. Neither is required by this Kernel fixture.
