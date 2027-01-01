---
title: Syntax
---

EVML is the domain-specific language EVMcrispr scripts are written in. It is
line-oriented: each line is a command, and expressions produce the values
commands consume. This page covers the basic shapes; the rest of this
section goes deeper into each part of the language.

## Comments

A comment is `#` and the rest of the line. It goes at the end of any line, also
after the `(` of a block and between the items of a list:

```evml
# This is a comment
set $x 42  # Inline comments work too
if @bool($x > 1) ( # only when there is something
  set [$a $b] [
    1 # first
    2 # second
  ]
)
```

## Commands

Commands are the primary building blocks. They produce transactions or
control program flow. Each command starts with its name followed by arguments:

```evml
exec 0x44fA8E6f47987339850636F88629646662444217 "transfer(address,uint256)" @me 100e18
set $greeting "hello"
print "The value is" $greeting
```

Arguments are separated by **spaces, not commas** — this applies everywhere
in EVML: command arguments, helper arguments, and array elements.

Commands from non-default modules use the module name as a prefix:

```evml
load aragonos
aragonos:connect my-dao.aragonid.eth (
  aragonos:grant CREATE_VOTES_ROLE on voting to @me
)
```

To drop the prefix, import the command on the `load` line (see
[Modules & Imports](modules.md)).

## Helpers

Helpers are expressions that produce values. They are prefixed with `@`:

```evml
set $sender @me                # No arguments
set $dai @token(DAI)           # Single argument
set $bal @get($dai "balanceOf(address)(uint256)" @me)  # Multiple arguments, space-separated
```

Helper arguments are space-separated: `@token:balance(DAI @me)` is correct,
`@token:balance(DAI, @me)` is a parse error.

Helpers can be nested and used as arguments to commands:

```evml
load token

exec @token(DAI) "transfer(address,uint256)" @me @token:amount(DAI 100)
```

### Named arguments

Optional helper arguments can be passed by name with `name:value`, in any
order, after the positional arguments:

```evml
set $ts @date(now offset:+1d)
```

Some helpers declare options that can *only* be passed by name — their docs
show them as `name:<value>` in the signature:

```evml
load contracts

set $url 'https://sources.example.com/Counter.sol'
set $code @contracts:solidity($url runs:1000 via-ir:true)
```

The name must come right before the colon with no spaces, and values that
start with `/` are never treated as named arguments — so URLs like
`ipfs://Qm…` still work as plain values. Quote the whole thing (`'a:b'`)
when you mean a literal string containing a colon.

## Options

Some commands accept options with `--name value`:

```evml
exec 0x44fA8E6f47987339850636F88629646662444217 "foo()" --value 1e18
exec 0x44fA8E6f47987339850636F88629646662444217 "foo()" --gas 300000
```

A command and all of its options must be written on a single line — EVML
has no `\` line continuation.

## Next Steps

- [Values & Variables](values-and-variables.md) — types, `set`, and expressions
- [ABI Signatures](abi-signatures.md) — how function signatures are written
- [Modules & Imports](modules.md) — loading modules and dropping prefixes
