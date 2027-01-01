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
| `template` | `string` | Brace-wrapped template listing JSON object keys; `key: number` writes a number without quotes |
| `values` | `array` | Values to substitute into template |

<!-- HAND-WRITTEN -->

## Notes

Numbers are written between quotes, with every digit (`"age":"30"`): an
amount in base units would be rounded by most JSON readers. Booleans are
written as JSON booleans. Each key takes exactly one value and must be
unique within its object. Quoted and unquoted numbers must have a finite
decimal expansion.

A service that asks for a plain number gets one with `key: number`, also
inside a nested object:

```evml
load http [@json.format]
set $body @json.format("{name, age: number, amount}" ["Alice" 30 1000e18])
print $body   # {"name":"Alice","age":30,"amount":"1000000000000000000000"}
```

It applies to every element of an array, and keeps every digit and decimal.
What reads the JSON may still round a number above 2^53. Text is refused, and
so is a number whose decimals never end, such as `@num(1 / 3)`.

## See Also

- [@http:json](json.md) — parse JSON strings
- [@http:fetch](fetch.md) — fetch a URL
