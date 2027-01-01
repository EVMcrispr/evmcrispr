---
title: "@accounts:inspect"
---

Read ERC-7579 capabilities and verify a supported account and its signing authority as JSON.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

**Returns**: `string`

## Syntax

```evml
@accounts:inspect(address validator?)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `address` | `address` | Account address |
| `[validator]` | `address` | Require this validator instead of the default authority |

<!-- HAND-WRITTEN -->

## Example

```evml
load accounts
load http

set $account 0x1111111111111111111111111111111111111111
set $report @accounts:inspect($account)
print $report
print @http:json($report verified)
print @http:json($report family)
print @http:json($report modes.batch)
```

Replace the example address with the account on the script’s chain. The helper
returns a JSON string without logging, signing or sending a transaction. Print
the report on its own to expand fields in the terminal or export JSON in the CLI.

The report includes `address`, `chainId`, `deployed`, `accountId`, `family`,
`implementation`, `entryPoint`, `entryPointDeployed`, reverting `modes.single`
and `modes.batch`, and the composable executor’s `address` and `installed` flag.
A `null` field means unknown or inapplicable. A `false` capability is a
negative answer. Check `warnings` for incomplete reads.

The exact identifiers `kernel.advanced.v0.3.1`, `biconomy.nexus.1.2.0` and
`rhinestone.safe7579.v1.0.0` select the account reads. For a possible Safe,
`safe` includes the singleton, owners, threshold as a decimal string, guards,
fallback handler, handler code status, handler account ID and adapter module
status. For Safe7579, `safe.adapterInitialized` reports whether the validator
and executor lists have both been initialized. A native Safe may have Safe
fields even if `family` is null.

For a native Safe on Ethereum, `safe.setupAdapterFresh` checks the pinned
[setup adapter](/guides/smart-accounts/#optional-safe7579-setup) directly
with the Safe as caller. True requires two untouched lists (empty pages
with zero next pointers), no global hook and neither ERC-1271 nor ERC-4337
prevalidation hook. A previously initialized empty list fails this check.
The field is null outside this preflight or if the result is unknown.
Only an explicit true passes this part of setup. It does not certify
other authorities or replace the other setup checks.

## What verification covers

`verified` applies to the selected ERC-4337 authority at the block read from
the script’s RPC. Check `verificationError` when it is false. Account names
alone select which views to probe. A verified profile also requires matching
proxy, implementation or singleton, validator and EntryPoint v0.7 runtime
code, constructor values, both execution modes and a known signer set.
For Safe7579 the adapter must be the fallback handler, enabled as a module
and initialized. The adapter’s execution utility and the EntryPoint’s
SenderCreator must match their pinned builds.

`authority`, `signers`, numeric `threshold`, `validator` and `entryPointVersion`
describe the verified route. The default is Kernel 0.3.1’s ECDSA root,
Nexus 1.2.0’s built-in K1 validator, or the Safe owners. For a Safe,
inspect a specific installed K1 validator separately.

```evml
load accounts
set $account 0x1111111111111111111111111111111111111111
set $validator 0x2222222222222222222222222222222222222222
print @accounts:inspect($account $validator)
```

Replace both addresses before use. If `requestedValidator` is missing from
the account or unsupported, verification fails. It never substitutes the
owners. The pinned Safe builds include SafeL2 1.4.1 and Safe or SafeL2 1.5.0
with the matching proxy. Safe 1.4.1 has no module guard feature. The module
guard field reports its storage slot. Unknown builds, active execution or
validation hooks and Safe guards are outside these profiles.

Ordinary calls need no composable executor. Its installation flag alone
does not verify its bytecode. The report does not establish wallet access,
transaction success, other modules’ safety or Frames support.

## Frame accounts

The separate `erc8286` field contains the capability probes from
`@frames:inspect(address validator?)` at this block. It includes the execution
route, four SENDER modes, approval mode 3, module type 11, and validator
installation probes with an empty context. A false `enumerationComplete`
means that validator discovery was incomplete. A requested validator is
checked directly even then. The top-level `verified` flag only covers
ERC-4337. Frame execution needs independent deployment pins and a successful
rehearsal of the transaction.

## Local Frames sessions

In a configured local session the helper reads the current allocation on
chain 31337. Check `migration.framesAvailable` and `migration.blockers`
for the selected wallet and authority. A qualified wallet has classification
`native-local` and session-scoped replay evidence. `migration.native`
includes the session ID, revision, profile, authority, nonce, balance in wei,
owners, threshold and any installed Safe K1 validator and signer. Supply
the validator as the second argument to inspect that path. The top-level
`verified` field still describes ERC-4337 only.

## Migration inventory outside a local session

Read `migration.classification` at the same block as `erc8286.blockNumber`.

| Classification | Meaning |
| --- | --- |
| `unknown` | No recognized ERC-7579 family. A native Safe may still have readable owners. |
| `unverified` | A family was recognized but the selected ERC-4337 path failed verification. Check `verificationError`. |
| `erc4337-only` | The selected authority passed the ERC-4337 checks. Use `accounts:tx --via 4337`. |

`migration.profile` names the pinned build on success and is otherwise null.
Read it alongside `migration.account.authority`. Evidence version 1 has
`scope` set to `build`. The field
`migration.evidence.localRehearsal` is `modeled` for a build and signer
configuration covered by a local example, `untested` for a verified profile
outside those examples, or `unknown` when verification failed.
`method` names the example or is null. A match does not establish that
this wallet has the required modules, permissions or policy settings.

`migration.evidence.clientReplay` remains `unverified`. All profiles have
`migration.framesAvailable` set to false, even if a type-11 module is
installed or all four SENDER modes answer true. Read `migration.blockers`
and `migration.nextStep` before planning changes.

- `migration.account` identifies the observed family, address, implementation
  or singleton, and the selected authority, validator, signers and numeric
  `signerThreshold`. Native Safe `owners` and decimal `threshold` remain
  separate from a selected K1 signer. An apparent native Safe can appear as
  family `Safe` in the inventory even if its ERC-7579 family is null.
- `rootValidator` and `hooks.root` record the Kernel root and its hook if
  read. The supported Kernel root uses the address ending in 01 as its
  sentinel. Nexus verification covers its built-in K1 path. `hooks.execution`
  and `hooks.validation` record the active execution and Safe7579 ERC-4337
  prevalidation hooks when checked. Review `guards`, `fallbackHandler` and
  `modules` separately. The composable executor and adapter probes leave
  other modules, permissions, fallback signatures, upgrades and recovery
  unknown. Null observations never exclude a path.
- `classical` is `present` for a verified K1 or ECDSA validator and
  `possible` for verified Safe owners whose individual signing schemes were
  not checked. An unverified authority stays `unknown`.
- `migration.protocol` classifies raw code independently. An exact EIP-7702
  delegation leaves `originalKey` enabled. An EIP-7851 candidate leaves it
  unknown. The observed target hash cannot establish trust or prove EIP-7851
  or EIP-8151 enforcement. `balanceWei` is a decimal string or null when
  unavailable. Token balances need separate reads.

Inspection leaves application success, relay eligibility, ERC-1271 and
permit behavior unknown. There is no automatic retry through ERC-4337.
See the [migration checklist](/guides/smart-accounts/#assess-a-frames-migration)
before changing the implementation or moving to a new address.
