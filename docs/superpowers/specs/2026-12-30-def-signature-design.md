# Signatures of definitions as records

Status: proposed, 2026-12-30. Nothing here is built. When it is approved, its
rules go into `2026-12-30-evml-spec-design.md`.

## Why

- A definition needs a description of itself and of each parameter, for the
  editor, the docs and published modules.
- The signature is a text in quotes today, so nothing can be written beside a
  parameter, and the editor cannot help inside it.
- EVML already has a notation for names with values, `[a:1 b:2]`. A signature is
  one whose values are types, so the language gains little new syntax.

## What it looks like

```evml
# A percentage of an amount.
def @share! [
  amount!: number        # the total, which can be live
  percent: number = 10   # from 0 to 100
] number @calc!($amount! * $percent // 100)

# Deposit into a vault.
def deposit [
  vault: address
  amount: uint256              # in base units
  --receiver: address = @me    # who gets the shares
] (
  exec $vault "deposit(uint256,address)" $amount $receiver
)

print @share(200)
deposit $vault 100e6
deposit $vault 100e6 --receiver $safe
```

A short definition stays on one line, and one without parameters has `[]`:

```evml
def @double [x: number] number @num($x * 2)
def @fee [] number 30
```

## The signature

| Written | Means | Quoted form today |
|---|---|---|
| `x: number` | a parameter, `$x` in the body | `$x: number` |
| `x!: number` | one that accepts a live value, `$x!` in the body | `$x!: number` |
| `x: number = 1` | one that may be left out | `[$x: number]`, without a default |
| `--o: number = 1` | an option of a command, `$o` in the body | `[--o: number]`, without a default |
| `...xs: address` | all the remaining arguments, as a list | `...$xs: address` |
| `f: helper` | a helper, called as `@f(...)` in the body | `@f` |

- **DS1** Names have no `$` in the signature, as in a call by name:
  `@share!(amount:$total! percent:5)`.
- **DS2** The order of the parameters is the order of the arguments. Those with a
  default come after those without, and `...xs` is the last. Options may be
  anywhere, since they are given by name.
- **DS3** The type of the result comes right after the record. There is no arrow,
  because `->` captures events and results. It may be left out of `def @name`,
  where it is inferred as today, and not of `def @name!`.
- **DS4** Every parameter has a type. `any` accepts everything.
- **DS5** A name appears once, counting parameters and options.
- **DS6** The marks `!`, `...`, `--` and `=` are accepted only in a signature. In
  another list they are an error.

## Default values

Today a parameter may be optional, but the body cannot tell whether it was given:
reading one that was not is an error, and no helper avoids it. So an optional
parameter is always one with a default, and there is no `?`.

- **DS7** The default is a known expression. It is evaluated when the definition is
  called without that argument, and only then.
- **DS8** It sees the variables of the script and, in a module, the definitions of
  the module. It does not see the other parameters.
- **DS9** It must be a value of the declared type.
- **DS10** An option must have a default too. A value that is always needed is a
  parameter.

## Types

`number` stays, next to the types of the EVM. They mean different things:

| | `number` | `uint256`, `int256`, `uint8`... |
|---|---|---|
| Decimals | yes | no |
| Negative | yes | only `int` |
| Limits | none | those of the type |

- **DS11** A parameter with an EVM type accepts what a contract call with that type
  accepts. `-1` for `uint256` and `300` for `uint8` are errors. So is a decimal
  written in the script, `2.5`. One that comes out of a calculation is cut (V19).
- **DS12** The result of a helper is checked in the same way.
- **DS13** A live value is checked when the transaction runs, which reverts if it
  does not fit.

Neither version does this fully today. EVMcrispr accepts `-1`, `2.5` and `300` in
those cases, and the Rust version accepts `2.5`. This applies to the quoted form
too, and does not depend on the rest of this document.

## Descriptions

- **DS14** The comment lines directly above a `def` describe it. The first is the
  summary, shown in lists and suggestions. A blank line separates a comment that
  is not a description.
- **DS15** A comment at the end of the line of a parameter describes that parameter.
- **DS16** Descriptions never change what a script does, and are not required in it.
  Publishing a module warns of each definition without one.
- **DS17** A description is shown as plain text, without links or formatting, and
  with the name of its module: whoever wrote the module wrote it.

## A space after the colon, everywhere

**DS18** In a list and in the parentheses of a helper, `a: 1` is the same as `a:1`.
The space is on the same line as the colon.

It reads better, it is how JSON is written, and signatures need it. What changes:

| Written | Today | After |
|---|---|---|
| `[a: 1]` | a list of two values, `a:` and `1` | the record `[a:1]` |
| `@f(a: 1)` | two arguments, `a:` and `1` | the argument `a` |
| `cond ? yes: no` | an error | an error |
| `cond ? $x: $y` | an error | an error |
| `cond ? yes : no` | works | works |
| `https://...`, `$module:key`, `mod:command` | | the same |

The first two change without an error, but only for an unquoted word that ends in a
colon. I found none in the docs and tests. In the arguments of a command, outside lists
and helpers, `a: 1` is still two words.

## Grammar

```
named      = key ":" SP? expr
signature  = "[" WS? ( sitem ( WS sitem )* )? WS? "]"
sitem      = pname ":" SP? type ( SP? "=" SP? expr )?
pname      = key "!"? | "--" key | "..." key "!"?
```

`type` is a word such as `number`, `uint256[]` or `(address,uint256)`. The existing
parser already reads the record, those types, several lines and the comments. What
is new is the space, the marks of `pname`, and the default.

## Existing scripts

- The quoted signature keeps working and means the same.
- The editor offers to convert it. One with an optional parameter needs a default,
  so there it asks for one instead.
- The docs show only the new form.
- An EVMcrispr that does not know the new form stops with an error.

## Not included

- **Names for the fields of a struct**, `order: [seller: address price: uint256]`.
  It would fit, but the body has no way to read a field by its name. Until then a
  struct is `(address,uint256)`.
- **Signatures of contract functions.** `"transfer(address,uint256)"` and
  `::{owner()(address)}` stay as they are: that is Solidity's notation, to be
  copied from a contract.

## Decided here, to confirm

1. Optional always means a default (DS7 to DS10).
2. The space applies at once (DS18). The promise of the spec (6.1) asks for a warning in one
   release first, so this would be a second exception to it. A shared link without
   a version still gets the notice on the lines affected.
3. The quoted form stays without an end date.

## Order of work

1. EVM types are enforced (DS11 to DS13), in both versions.
2. The space (DS18), in both parsers.
3. The signature and its defaults, in both versions, and the conversion.
4. Descriptions in the editor and the docs, and the warning when publishing.
