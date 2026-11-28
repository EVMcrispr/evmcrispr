# safe module

Safe multisig operations: propose and execute transactions, manage owners and threshold, attach guards, and install Zodiac modules.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

```evml
load safe
```

## Configuration variables

Config variables are set with `set` (fully qualified, including the module prefix) and are only readable by their own module and the user script.

| Variable | Type | Default | Description |
|----------|------|---------|-------------|
| `$safe:serviceUrl` | `string` | — | Custom Safe transaction-service endpoint for the current chain. |
| `$safe:apiKey` | `string` | — | API key sent to the Safe transaction service. |

## Commands

| Command | Description |
|---------|-------------|
| [safe:add-owner](src/commands/add-owner.md) | Add an owner to the Safe, optionally updating the threshold (keeps the current one by default). |
| [safe:change-threshold](src/commands/change-threshold.md) | Change the signature threshold of the Safe. |
| [safe:confirm](src/commands/confirm.md) | Confirm a Safe transaction or Safe message queued on the Safe Transaction Service, as an owner or through an owner Safe. |
| [safe:confirm-offline](src/commands/confirm-offline.md) | Sign a Safe transaction or Safe message as an owner, or through an owner Safe, and bind the signed JSON to a variable without posting it to the Safe Transaction Service. |
| [safe:confirm-onchain](src/commands/confirm-onchain.md) | Confirm a Safe transaction or Safe message on-chain with approveHash, as an owner or through an owner Safe you complete alone, instead of signing it off-chain. |
| [safe:delegate](src/commands/delegate.md) | Add or remove an account that proposes Safe transactions on the Safe Transaction Service on behalf of the connected owner, without confirming them. |
| [safe:delegate-exec](src/commands/delegate-exec.md) | Call a contract function via DELEGATECALL from the Safe. The code runs in the storage context of the Safe — only use audited libraries you trust. |
| [safe:disable-module](src/commands/disable-module.md) | Disable a module on the Safe. |
| [safe:enable-module](src/commands/enable-module.md) | Enable a module on the Safe, allowing it to execute transactions without owner signatures (e.g. a Zodiac module). |
| [safe:execute](src/commands/execute.md) | Execute a Safe transaction on-chain from a command block, cancel (a rejection of the pending transaction), the safeTxHash of a confirmed queued transaction, or signed Safe transaction JSON. |
| [safe:install-delay](src/commands/install-delay.md) | Deploy a Zodiac Delay modifier (timelock) owned by the Safe and enable it as a module. |
| [safe:install-roles](src/commands/install-roles.md) | Deploy a Zodiac Roles modifier (fine-grained permissions) owned by the Safe and enable it as a module. |
| [safe:install-scope-guard](src/commands/install-scope-guard.md) | Deploy a Zodiac ScopeGuard owned by the Safe and set it as the transaction guard of the Safe, limiting which targets and functions owners can call. |
| [safe:new](src/commands/new.md) | Deploy a new Safe v1.5.0 with the given owners, at a deterministic address that is the same on every chain for the same owners, threshold and salt (created like Safe{Wallet} creates Safes: switched to the L2 singleton on every chain but Ethereum mainnet). |
| [safe:propose](src/commands/propose.md) | Queue a Safe transaction, rejection or Safe message on the Safe Transaction Service: a command block, cancel or a message, signed by the wallet as an owner (its confirmation) or a delegate, or signed JSON. |
| [safe:propose-offline](src/commands/propose-offline.md) | Create an unsigned Safe transaction, rejection or Safe message without the Safe Transaction Service and bind its JSON to a variable, for owners to sign with safe:confirm-offline. |
| [safe:remove-guard](src/commands/remove-guard.md) | Remove the transaction guard of the Safe, or with --module its module guard (Safe v1.5.0 or later). |
| [safe:remove-owner](src/commands/remove-owner.md) | Remove an owner from the Safe, lowering the threshold if it would exceed the remaining owners. |
| [safe:set-fallback-handler](src/commands/set-fallback-handler.md) | Set the fallback handler contract of the Safe. |
| [safe:set-guard](src/commands/set-guard.md) | Set the transaction guard of the Safe, a contract that checks every owner transaction before and after execution (e.g. a Zodiac ScopeGuard), or with --module its module guard (Safe v1.5.0 or later), which checks every module transaction. |
| [safe:swap-owner](src/commands/swap-owner.md) | Replace an owner of the Safe with a new address. |
| [safe:upgrade](src/commands/upgrade.md) | Upgrade the Safe to v1.5.0 with Safe's SafeMigration contract (a delegatecall from the Safe), keeping its L2 or plain flavour and any custom fallback handler. |

## Helpers

| Helper | Returns | Description |
|--------|---------|-------------|
| [@safe:address](src/helpers/address.md) | `address` | Predict the single-owner Safe address for safe:new with a deployment salt nonce, without RPC access. The address is the same on every chain. |
| [@safe:delegates](src/helpers/delegates.md) | `array` | Accounts the Safe Transaction Service lets propose transactions of a Safe on behalf of its owners, without confirming them. |
| [@safe:fallbackHandler](src/helpers/fallbackHandler.md) | `address` | Fallback handler address of a Safe, which answers the calls the Safe itself does not implement (the zero address when none is set). |
| [@safe:guard](src/helpers/guard.md) | `address` | Transaction guard address of a Safe, or with module:true its module guard (the zero address when none is set; module guards need Safe v1.5.0 or later, so it is always zero on older Safes). |
| [@safe:isOwner](src/helpers/isOwner.md) | `bool` | Whether an address is an owner of a Safe. |
| [@safe:merge](src/helpers/merge.md) | `string` | Merge signatures into a Safe transaction or Safe message without network access: matching signed JSON, EOA signatures, or explicit contract signatures. Current authorization is checked by verify and execute. |
| [@safe:modules](src/helpers/modules.md) | `array` | Enabled module addresses of a Safe. |
| [@safe:nonce](src/helpers/nonce.md) | `number` | Current nonce of a Safe: the one its next transaction takes, after the executions the script already collected. |
| [@safe:owners](src/helpers/owners.md) | `array` | Owner addresses of a Safe. |
| [@safe:queue](src/helpers/queue.md) | `array` | safeTxHashes of the trusted transactions queued on the Safe Transaction Service that can still execute (not executed, at the on-chain nonce or later), in nonce order, or with nonce:<n> only those at that nonce. |
| [@safe:signature](src/helpers/signature.md) | `bytes` | Packed owner signatures of a Safe transaction or Safe message once enough owners have signed, e.g. the EIP-1271 signature a dapp asks for. |
| [@safe:singleton](src/helpers/singleton.md) | `address` | Singleton (implementation) address a Safe proxy delegates every call to, read from its storage slot 0. |
| [@safe:threshold](src/helpers/threshold.md) | `number` | Signature threshold of a Safe. |
| [@safe:verify](src/helpers/verify.md) | `string` | Verification report of a Safe transaction or Safe message as JSON: integrity-checked hashes, decoded calls, findings, owner signature checks, on-chain approvals, readiness and competing transactions, with the verdict safe:confirm and safe:execute would reach. |

