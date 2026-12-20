---
title: "@http:json.format"
---

Construct a JSON string from a template and an array of values.

**Returns**: `string`

## Syntax

```evml
@http:json.format(template values)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `template` | `string` | Brace-wrapped template listing JSON object keys |
| `values` | `array` | Values to substitute into template |

<!-- HAND-WRITTEN -->

## Notes

Numbers are written between quotes, with every digit (`"age":"30"`): an
amount in base units would be rounded by most JSON readers. Booleans are
written as JSON booleans.

## See Also

- [@http:json](json.md) — parse JSON strings
- [@http:fetch](fetch.md) — fetch a URL
