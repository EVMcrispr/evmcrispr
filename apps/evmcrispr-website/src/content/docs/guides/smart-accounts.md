---
title: Smart accounts through ERC-4337
description: Review and run an atomic EVML batch from a deployed Kernel, Nexus or Safe7579 account.
experimental: true
---

## Run the same batch from three account families

Use a deployed, funded account and a trusted RPC and bundler for the same
chain. The account pays for gas from its native balance or EntryPoint
deposit. Account deployment, paymasters, session permissions, other EntryPoint
versions and Frames submission are outside this guide.

Run `load accounts` and `print @accounts:inspect($account)` with your
address first. For an explicit validator, use
`@accounts:inspect($account $validator)`. Stop unless `verified` is true.
Check the chain, account, implementation, EntryPoint v0.7, selected
authority and signers. Verification covers the selected path. Review
other modules and authorities separately.

| Account profile | Connect and authorize |
| --- | --- |
| Kernel 0.3.1 | ECDSA root signer, active validation nonce, no validation hook |
| Nexus 1.2.0 | Initialized default K1 signer, no execution hook |
| Safe7579 | Threshold of owners providing recoverable 65-byte ECDSA signatures over SafeOp typed data |
| Safe7579 with installed K1 | K1 signer with explicit `--validator $validator` |

Exact bytecode checks restrict these versions further. The pinned
Ethereum deployments include Kernel, two Nexus builds with plain
UserOperation support in K1MeeValidator, and Safe or SafeL2 1.5.0 or
SafeL2 1.4.1 with the matching proxy. Safe7579 needs the verified adapter
both as fallback handler and enabled module, initialized validator and
executor lists, and no active Safe guards, global hook or ERC-4337
prevalidation hook. A matching account ID alone is insufficient. A
missing requested validator stops the run.

Replace the account and recipients. Values below are in wei.

```evml
load accounts
set $account 0x1111111111111111111111111111111111111111
accounts:tx $account --via 4337 (
  batch (
    send 0x2222222222222222222222222222222222222222 --value 17
    send 0x3333333333333333333333333333333333333333 --value 23
  )
)
```

Keep both calls unchanged across profiles. For a two-of-three Safe,
choose two owners that can each provide a recoverable 65-byte ECDSA
signature. `accounts:tx` cannot collect contract-owner signatures.
Set `$alice` and `$bob` to their addresses. Alice adds
`--signers [$alice $bob] --sign-only true` after `--via 4337`, reviews and
signs. Send the resulting options privately to Bob. Bob replaces Alice's
options with the printed signers, quote, fee ceiling and signature,
reviews the same calls, signs and submits. This authorization has no
expiry. For Safe K1, specify the validator instead. Kernel, Nexus and
Safe K1 use personal signatures over the raw UserOperation hash.

Check the calls, payer, nonce, chain, fee ceiling, authority and hash
in the review before approving. The calls commit together or both
roll back. A failed operation may still spend gas and consume a nonce.
Check the operation's own EntryPoint event, since other operations can
share its bundle. After an interrupted submission look up the UserOperation
hash before retrying. An execution preview cannot prove signature
validation or bundler acceptance.

See [accounts:tx](/reference/accounts/commands/tx/) for terminal, CLI
and SDK configuration and quote handling. The ordinary batch above needs
no executor. A composable `batch !(...)` requires the existing verified
type-2 executor. The separate connected smart account flow still uses
the account's wallet provider. A plain Safe can continue with
[native Safe proposals and execution](/guides/safe/).

## Assess a Frames migration

Inspect the authority you intend to use. For example, to check the default
authority and print the available evidence, replace the address below.

```evml
load accounts
load http
set $account 0x1111111111111111111111111111111111111111
set $report @accounts:inspect($account)
print @http:json($report verified)
print @http:json($report migration)
```

For ERC-4337, if `verified` is false, stop and read `verificationError` in the full
report. A recognized family can still be `unverified`. An unknown family
has classification `unknown`. Only `erc4337-only` confirms the selected
ERC-4337 path. Outside a qualified local session, `--via frames` stops
before signing. Neither route falls back to the other.

Read `migration.profile` alongside `migration.account.authority`.
`migration.evidence.localRehearsal` describes the closest tested build.
The following examples ran on disposable wallets. They make no changes
to the inspected account.

| Matched build | What the local example covered |
| --- | --- |
| Kernel 0.3.1 fixture | An ECDSA root authorized one batch through a fallback selector. Check the root nonce and hooks. |
| Nexus 1.2.0 fixture | The built-in K1 owner used a module installed as both fallback and executor. The example excluded hooks and a registry. |
| Safe 1.5.0 with Safe7579 1.0.0 | Owners changed and restored the singleton. The example tested 1-of-1 and 2-of-3 owners and a separate installed K1 signer. |
| SafeL2 1.4.1 or 1.5.0, published Ethereum Kernel and both published Nexus builds | Untested for native Frames. These builds cannot inherit another implementation’s results. |

The local wallets expose three ERC-8286 methods at their existing addresses.
`supportsApprovalMode(3)` reports combined payment and execution.
`executionRoute()` returns 1 for Kernel and protected Safe7579, which call
the wallet to run a batch. Nexus, plain Safe and unguarded Safe7579 return
0 for direct payments. Each Safe deployment fixes its route. Discovery alone
cannot authorize `verify(bytes)` or qualify a deployment for a session.
The existing owners or validator still have to approve the request.

Kernel and Nexus used the same local `Frames7579` deployment. Each wallet
installed its own roles and kept its existing signing authority. Removing
a role disabled Frames for that wallet alone. The shared module is pinned
to the tested implementations and validators.

A `modeled` result describes the local rehearsal. Separate Nethermind
tests replayed payments and rollback for the Kernel, Nexus and 2-of-3
Safe fixtures. The stock tool reported chain ID 1 and refused verification.
The passing run used a CLI fix to supply chain ID 31337. Your deployment
still needs its own client replay and relay checks. Outside a local session,
`migration.framesAvailable` remains false. Read
`blockers` and `nextStep`. For example, a protected Safe rehearsal kept
both Safe{Policies} guards and an execution hook installed. A hook that
checked the original caller accepted the EntryPoint but rejected the
Safe’s own Frames call. The protected example remains outside the
supported ERC-4337 profiles in this module.

### Pay from a local Frames session

Connect the experimental CLI or terminal to the same qualified session on
chain 31337. The operator instructions in
`modules/frames/test/eels/README.md`
cover setup, test fixtures and receipt recovery. For Kernel or Nexus, replace
the first address with the session wallet and inspect it before paying.

```evml
load accounts
set $wallet 0x1111111111111111111111111111111111111111
print @accounts:inspect($wallet)
accounts:tx $wallet --via frames --max-fee 10000000000000000 (
  send 0x000000000000000000000000000000000000beef --value 7
  send 0x000000000000000000000000000000000000dead --value 12
)
```

Check `migration.framesAvailable` and compare `migration.native` with the
session and signer you selected. For a qualified Safe, add
`--signers [$alice $bob]` before the payment block with two current owners.
For Safe7579 you can instead select the installed K1 path with
`--validator $validator` and inspect it with
`@accounts:inspect($wallet $validator)`.

Simulation leaves the session unchanged. Approval applies to the reviewed
revision only. An included rollback consumes a nonce and charges gas.
Both hosts see the same updated balances and aggregate receipt. These
payments stay on the local machine.

### If the account address changes

Record the starting block and chain. For each item, identify who controls
it and confirm the result on-chain before retiring the old authority.

| Inventory | Action and check |
| --- | --- |
| ETH, tokens, NFTs and EntryPoint deposits | The current account transfers assets and withdraws available deposits. Check balances, token IDs and the new deposit separately. Reserve gas for the last operation. |
| Allowances and operators | The old account revokes outgoing approvals. Each external grantor must replace incoming approvals. Read allowance and operator state in both directions. |
| Application roles and contract ownership | Ask each administrator to regrant roles or start ownership transfers. Accept with the new account where required. Check permissions and test a restricted call. |
| Permits and pending operations | Track signed messages, deadlines and nonces. Cancel or invalidate where supported and check receipts or expiry. Old signatures cannot be moved to a new address. |
| Recovery and upgrade authority | Owners and guardians configure the new account and rehearse recovery. Keep access to the original for any nontransferable rights or unresolved claims. |

## Optional Safe7579 setup

**Replacing the handler changes ERC-1271 signature verification.** The Safe
1.5.0 CompatibilityFallbackHandler accepts packed owner signatures. This
adapter reads the first 20 bytes of a nonempty signature as a validator
address. Prefix packed owner signatures with 20 zero bytes for the owner
route. An installed validator can supply a separate authorization path.
Existing signatures, sign-in apps, token callbacks and other integrations
may break. Test them before changing the handler.

This example prepares an **unsigned** native Safe proposal on Ethereum
for the pinned Safe 1.5.0 proxy with the 1.5.0 compatibility handler, no
guards and no enabled modules. It requires fresh validator and executor
lists and no global, ERC-1271 or ERC-4337 hook at the pinned adapter.
An earlier initialization can leave validators in place even after
the previous handler is restored. The empty initializer preserves them.
Verifying the owner route alone cannot rule out other authorities.

Replace only the example Safe address.
A diagnostic instead of JSON means stop. Keep native Safe execution for
other configurations.

```evml
load safe
load accounts
load http
load contracts
load receipts
load lang
set $safe 0x1111111111111111111111111111111111111111
set $none 0x0000000000000000000000000000000000000000
set $old 0x3EfCBb83A4A7AfcB4F68D501E2c2203a38be77f4
set $adapter 0x7579f2ad53b01c3d8779fe17928e0d48885b0003

if @bool(@receipts:chainId != 1) (
  print "Wrong chain"
  exit
)
if @bool(@safe:fallbackHandler($safe) != $old) (
  print "Unexpected fallback handler"
  exit
)
if @bool(@safe:guard($safe) != $none or @safe:guard($safe module:true) != $none or @lang:len(@safe:modules($safe)) != 0) (
  print "Review existing guards and modules"
  exit
)
if @bool(@contracts:codeHash($safe) != 0x4e381985ca68b3e5d27b4425fa581c19cf33146d3f887a3cfca96f55528ea46f or @contracts:codeHash(@safe:singleton($safe)) != 0xdda019cbd7c867a533a2a86e5c53434fdc50b13122b5a5ddb4a8df61b31c20f2) (
  print "Unexpected Safe proxy or singleton code"
  exit
)
if @bool(@contracts:codeHash($old) != 0x3c6a85bcf7b563daa624b884b4e9a1b9fa5371edde7be945d998071a48f28bbc or @contracts:codeHash(0xA83c336B20401Af773B6219BA5027174338D1836) != 0xcdbdcec38d2f1c7d961b0029ff8416b7e86e9974d6f0e9c9580c7d17fcfb6663) (
  print "Unexpected handler or MultiSendCallOnly code"
  exit
)
if @bool(@contracts:codeHash($adapter) != 0xc9c3866bdfbdb586211254dbe457aa3d1c9fd1acf1bbaa36e4c86c3ebc156b69 or @contracts:codeHash(0x3fB7a8Bee59D8C5b2F1Cf6CE93e5E694Cb233B57) != 0x82fdfe9fa24df2d8444d9b7b10151a89bb4625f88206d1b20aa0796f68577237) (
  print "Unexpected adapter or DCUtil code"
  exit
)
if @bool(@contracts:codeHash(0x0000000071727De22E5E9d8BAf0edAc6f37da032) != 0x8db5ff695839d655407cc8490bb7a5d82337a86a6b39c3f0258aa6c3b582fc58 or @contracts:codeHash(0xEFC2c1444eBCC4Db75e7613d20C6a62fF67A167C) != 0x283c9d14378f5f4c4e24045b87d621d48443fa5b4af7dd7180a599b3756a7689) (
  print "Unexpected EntryPoint or SenderCreator code"
  exit
)

set $report @accounts:inspect($safe)
if @bool(@http:json($report safe.setupAdapterFresh) != true) (
  print "Unknown or existing Safe7579 adapter state"
  exit
)

safe:propose-offline $proposal $safe (
  safe:set-fallback-handler $adapter
  safe:enable-module $adapter
  exec $safe "initializeAccount((address,bytes,uint256)[],(address,address[],uint8))" [] [$none [] 0]
)
print $proposal
```

**Owner review is a separate step.** The offline proposal uses RPC reads.
It neither posts to a service nor signs. Inspect the complete JSON with
`print @safe:verify($safe $proposal)`. Check the Safe, chain ID, owners,
threshold, nonce, competing proposals and the hash on each owner's
wallet. An enabled module can move funds without a new threshold of
native owner signatures. A transaction guard may not cover module
transactions. Retain the current setup if the change would weaken a
required control.

1. Expect one delegatecall to MultiSendCallOnly 1.5.0 at
   `0xA83c336B20401Af773B6219BA5027174338D1836` with three zero-value calls
   to the Safe. Replace the exact previous handler, enable the same
   adapter as a module, then initialize through the Safe. Decode the
   initializer against [the pinned adapter interface](https://github.com/rhinestonewtf/safe7579/blob/1d7e41b2782b0a78b31df486c335debb4bf3b386/src/ISafe7579.sol)
   if shown as unknown. With fresh adapter state, the empty module list,
   zero registry, empty attester list and zero registry threshold select
   the Safe owners. This proposal installs neither K1 nor an executor.
2. Rehearse all three calls together on an isolated fork. Verify both
   adapter roles, list initialization, owner threshold, native execution,
   ERC-1271 consumers and recovery procedures. For a fresh rehearsal
   use disposable owners. A real signature on a fork with the same
   chain ID, address and nonce can authorize a live transaction.
3. The preflight checks run while composing, outside the signed calls.
   Recheck them before signing and execution. If any state changed,
   discard the proposal and review again. Use the
   [offline Safe workflow](/guides/offline-safe/) with the complete
   JSON. Once each owner has independently verified the hash and
   changes, use `safe:confirm-offline` with
   `--hash $reviewedHash --allow-new-modules $adapter --allow-fallback-handler-to $adapter`.
   Collect the threshold of signatures and apply those same checks
   to `safe:execute`. Inspect the account again after execution.

## Reproduce the local tests

From a built workspace with Bun and Anvil on the path, run the signed
examples on fresh local chains with the repository fixtures.

```sh
bun test --timeout 30000 ./modules/accounts/test ./modules/safe/test/integration/safe7579-setup.test.ts
```

By default a test bundler sends real signed operations to EntryPoint
v0.7 on Anvil with deterministic gas estimates. The optional smoke test
uses Node and Alto 0.0.17 for estimation, validation and inclusion. It
creates its own Anvil on chain 31337 and uses only public disposable
test accounts. The commands below install Alto in a temporary directory
and restrict its HTTP listener to loopback. Keep the validation settings
unchanged.

```sh
tools=$(mktemp -d)
npm install --prefix "$tools" @pimlico/alto@0.0.17
node -e 'const fs=require("node:fs"), p=process.argv[1]
fs.writeFileSync(p,fs.readFileSync(p,"utf8").replace("0.0.0.0","127.0.0.1"))' \
  "$tools/node_modules/@pimlico/alto/esm/rpc/server.js"
PATH="$tools/node_modules/.bin:$PATH" EVMCRISPR_TEST_ALTO=1 \
  bun test --timeout 60000 ./modules/accounts/test/integration/user-operation.test.ts -t "all four signing routes"
```

The test checks the EntryPoint event, account and both balance changes
for every route. Local Alto 0.0.17 also included signed operations on
Geth 1.17.11 in dev mode. Alto 0.0.21 failed to decode `0x99410554`
during default tracing on both clients. Public relay admission and
mainnet inclusion remain untested.
