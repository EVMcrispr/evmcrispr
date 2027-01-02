---
title: "token:permit"
---

Approve a spender through an EIP-2612 permit signed by the connected wallet, encoded as a permit() call anyone can submit.

Smart blocks: build-time inputs only. Typed-data signatures bind concrete owners, spenders, amounts, nonces and deadlines.

## Syntax

```evml
token:permit <amount> <token> <for> <spender>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `amount` | `number` | Build time | Allowance in token units (wei) |
| `token` | `address` | Build time | Token address |
| `for` | `keyword` | Build time | Keyword `for` |
| `spender` | `address` | Build time | Spender address |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--deadline` | `number` | Build time | Permit expiry as a Unix timestamp (defaults to no expiry) |

<!-- HAND-WRITTEN -->

The command reads the token nonce and EIP-712 domain, asks the connected
wallet for a typed-data signature, and encodes the resulting
`permit(owner, spender, value, deadline, v, r, s)` call. The signature only
covers the connected account as owner. Anyone can submit the signed call.
Run `token:permit` directly so the command can ask the wallet to sign.

The amount and deadline must fit in a `uint256`. The command checks the
deadline against the chain clock before and after signing. It verifies
the signature against the owner and checks the nonce again before
submitting the permit. A signed permit may remain usable even if you
cancel the submission.

Only standard EIP-2612 permits are supported; tokens with nonstandard permit
signatures (e.g. DAI-style `allowed` permits) are rejected.

## Examples

```evml
load token

set $token 0x9C58BAcC331c9aa871AFD802DB6379a98e80CEdb
set $spender 0x4F2083f5fBede34C2714aFfb3105539775f7FE64

# Approve via signature instead of an approve transaction
token:permit 100e18 $token for $spender

# Permit that expires in one day
token:permit 100e18 $token for $spender --deadline @date(now +1d)
```

## See Also

- [token:approve](approve.md) — transaction-based approval
- [sign](../../../std/src/commands/sign.md) — sign arbitrary messages or typed data
