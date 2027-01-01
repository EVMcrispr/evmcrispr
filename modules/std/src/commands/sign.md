---
title: "sign"
---

Sign a message or typed data with the connected wallet.

Smart blocks: cannot be nested. This command performs an immediate wallet, RPC, external-service or control-flow operation and cannot run inside an atomic batch.

## Syntax

```evml
sign [message] [=> [$signature]]
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `[message]` | `string` | Build time | Plain-text message to sign |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--typed` | `string` | Build time | EIP-712 typed data JSON string |

## Outputs

Name them after the line with `=> [$name]`.

| Name | Type | Description |
|------|------|-------------|
| `signature` | `bytes` | The signature |

<!-- HAND-WRITTEN -->

Plain messages are signed as UTF-8 text. For example, `"0x4142"` signs the
six characters as written.

With `--typed`, the domain and message hashes are shown before signing. Use
plain integers for JSON numbers, without decimal points or exponents. Quote
integers outside the safe range of ±9007199254740991, as in
`"9007199254740993"`, so JSON parsing preserves every digit.

## Examples

```evml
# Sign a plain-text message
sign "hello world" => [$sig]

# Sign typed data (EIP-712)
sign --typed '{"types":{"Mail":[{"name":"to","type":"address"}]},"primaryType":"Mail","message":{"to":"0x1234..."}}' => [$sig]

# Store and print the signature
sign "approve this action" => [$sig]
print $sig
```

## See Also

- [exec](exec.md) — call a contract function
