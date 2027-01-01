---
title: "aragonos:install"
---

Install an Aragon app into the connected DAO.

Smart blocks: build-time inputs only. Package lookup, initializer ABI selection and predicted address bindings are build-time operations.

## Syntax

```evml
aragonos:install <identifier> [...params] [=> [$app]]
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `identifier` | `repo` | Build time | App APM repository name |
| `[...params]` | `any` | Build time | App initialization arguments |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--version` | `string` | Build time | Specific app version to install |

## Outputs

Name them after the line with `=> [$name]`.

| Name | Type | Description |
|------|------|-------------|
| `app` | `address` | The address the app's proxy gets |

## Examples

```evml
# Install a token-manager app
aragonos:connect 0x1fc7e8d8e4bbbef77a4d035aec189373b52125a8 (
  aragonos:install token-manager @aragonos:app(agent) false 1000e18 => [$tm]
)
```

<!-- HAND-WRITTEN -->

## Initializer selection

When an app declares several `initialize` functions, the number of arguments
must select exactly one. If two accept the same number of arguments,
installation stops before assigning the app address.

## See Also

- [upgrade](upgrade.md) — upgrade an installed app
- [connect](connect.md) — establish DAO context first
