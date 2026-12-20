---
title: "frames:new-account"
---

Create or reuse an owner frame account or a host-configured ERC-8286 reference account and bind its address to <variable>.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

Smart blocks: cannot be nested. The account is created now, by a transaction of its own.

## Syntax

```evml
frames:new-account <variable>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `variable` | `variable` | Build time | Variable to bind the account address to |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--owner` | `address` | Build time | Owner whose signature the account accepts (default `@me`) |
| `--salt` | `number` | Build time | Deployment salt (default 0) |
| `--validator` | `address` | Build time | Reference secp256k1 or leanSPHINCS validator (requires --init-data) |
| `--init-data` | `bytes` | Build time | ABI-encoded secp256k1 address or raw 36-byte leanSPHINCS public key (requires --validator) |
| `--route` | `number` | Build time | ERC-8286 protocol dispatch (0, default) or contract dispatch (1) |

<!-- HAND-WRITTEN -->

## ERC-8286 reference accounts

A [configured host](/guides/frame-transactions/#deploy-the-reference-account-on-a-disposable-node)
must pin this exact account and signer. The example uses a sample signer.
Substitute the validator and signer data returned by `referenceFrameAccount`.

```evml
load frames
set $validator 0x203fbA5748Bc2c724de30D2F44D6E2A898c5815B
set $init 0x0000000000000000000000001111111111111111111111111111111111111111
print @frames:reference-account($validator $init 42 1)
frames:new-account $a --validator $validator --init-data $init --salt 42 --route 1
print $a
```

Supply both `--validator` and `--init-data`. Omit `--owner`. The reference
build accepts a nonzero ABI-encoded signer address for secp256k1 or a raw
nonzero 36-byte public key for leanSPHINCS. Use the validator and init data
returned by `referenceLeanSphincsAccount` with a
[matching host signer](/guides/frame-transactions/#try-leansphincs-locally).
Keep private input outside EVML. Choose route 0 for protocol dispatch or 1 for
contract dispatch. The wallet deploys any missing factory, validator and
account in separate transactions. This path requires the canonical Arachnid
deployer to be present already. It checks code and current authorities
before binding an existing address. Once the signer or installed modules
change, use the existing address and an updated host profile with `frames:tx`.

## Owner accounts

`new-account` makes the owner's frame account through the frame account factory, with a transaction signed by the connected wallet, and binds its address to the variable. The account accepts frame signatures from its owner (default `@me`).

- **Predictable.** The address follows from the owner and the salt alone (default 0), the same on every frame chain: [`@frames:account`](../helpers/account/) gives it before the account exists, so it can be funded first.
- **Idempotent.** On a chain where the account exists, nothing is sent: the address is only bound. `--salt` gives an owner several accounts.
- **The factory comes first.** On a chain without it, the implementation and the factory are deployed first (up to two transactions, through the deterministic deployer), then the account; a chain left half-deployed is resumed. Gas is the wallet's estimate. A chain without the deterministic deployer gets it first, as [`contracts:install create2`](/reference/contracts/commands/install/) puts it: its one-time signer is funded and its presigned creation sent.
- **The Hegota devnet has its own build.** Its client numbers `SIGDATACOPY` 0xba (0xb5 is EIP-8272's `RECENTROOTREFLOAD` there), so its accounts and sponsors are built for it (`FrameAccountHegota`, `FrameSponsorHegota`) and live at other addresses than on the other frame networks; `@frames:account` answers the current chain's.
- **Frame chains that mine:** the alt-mempool devnet, the local mining and alt-mempool devnets (`switch framesMining`, `switch framesAltMempool`) and the Hegota devnet (not tried there yet: the factory is not deployed on it, so the first `new-account` deploys it). The quick devnet (`framesQuick`) never mines, so the command refuses it; `@frames:account` works there.

Accounts created before the factory existed are devnet leftovers: create a new one.

```evml
load frames [new-account]

new-account $account
new-account $second --salt 1
new-account $other --owner 0x0000000000000000000000000000000000000002
```
