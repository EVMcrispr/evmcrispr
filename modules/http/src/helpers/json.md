---
title: "@http:json"
---

Parse a JSON string and extract a value by path.

**Returns**: `any`

## Syntax

```evml
@http:json(data path)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `data` | `string` | JSON string to parse |
| `path` | `json-path` | JSONPath expression (e.g. `data.items[0].name`) |

<!-- HAND-WRITTEN -->

Numbers keep every digit, including decimals and scientific notation with
exponents from −10000 to 10000. Extracting an object keeps its numbers as
JSON numbers. A wildcard requires the path to exist in every selected item.

Use `$` for the whole document. For a root array, `$[0].name` and
`[0].name` both read the first item's name. Indices can be chained and
count from the end, as in `rows[0][-1]`.

## See Also

- [@http:fetch](fetch.md) — fetch a URL
- [@http:json.format](json.format.md) — build JSON strings
