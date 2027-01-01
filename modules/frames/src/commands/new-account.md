---
title: "frames:new-account"
---

Create or reuse a host-configured ERC-8286 reference account and bind its address to <variable>.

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

Supply both `--validator` and `--init-data`. The reference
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
