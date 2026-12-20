---
title: "@frames:reference-account"
---

Predict a direct ERC-8286 account for the reference secp256k1 or leanSPHINCS validator without reading the chain.

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

**Returns**: `address`

## Syntax

```evml
@frames:reference-account(validator initData salt? route?)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `validator` | `address` | Address of the reference secp256k1 or leanSPHINCS validator |
| `initData` | `bytes` | ABI-encoded secp256k1 address or raw 36-byte leanSPHINCS public key |
| `[salt]` | `number` | Deployment salt (default 0) |
| `[route]` | `number` | Protocol dispatch (0, default) or contract dispatch (1) |

<!-- HAND-WRITTEN -->

## Example

```evml
load frames
set $validator 0x203fbA5748Bc2c724de30D2F44D6E2A898c5815B
set $init 0x0000000000000000000000001111111111111111111111111111111111111111
print @frames:reference-account($validator $init 42 1)
```

Use the `validator` and `initData` returned by `referenceFrameAccount` for
secp256k1 or `referenceLeanSphincsAccount` for
[leanSPHINCS](/guides/frame-transactions/#try-leansphincs-locally) from
`@evmcrispr/module-frames`. Supply the raw nonzero 36-byte public key for
leanSPHINCS. The address depends on the validator, signer data,
route and salt. To specify a route with the default salt,
pass 0 before the route. Prediction needs no host or wallet. It cannot
establish who currently controls a deployed account.

See [the reference host example](/guides/frame-transactions/#deploy-the-reference-account-on-a-disposable-node)
for deployment. Use [`@frames:account`](../account/) for owner accounts.
