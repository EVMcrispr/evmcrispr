# EVML language specification

> This describes the language as TypeScript had it before version 1. Version 1 is
> defined in `docs/superpowers/specs/2026-12-30-evml-spec-design.md`, and
> `conformance.json` holds both results where they differ (`before`).

**Draft for implementers.** The compatibility target is the TypeScript tree at
`0e0e01f52bc96d5f90d6226c1434a1570e53cb95` (core 0.11.1). This describes
source text as consumed by the interpreter, after any host interpolation.
It gives a Rust implementation an observable contract independent of the
TypeScript class hierarchy.

1. [Syntax](#1-syntax) and [syntax tree](#2-syntax-tree)
2. [Values](#3-values) and [expressions](#4-expressions)
3. [Binding and dispatch](#5-binding-and-dispatch), [definitions](#6-definitions-and-modules) and [control flow](#7-control-flow-and-output)
4. [Execution, ABI, batches, assertions and captures](execution.md)
5. [Conformance tests](#8-conformance) and [proposed changes](proposals.md)

The rules below describe the current behavior. **Compatibility notes** record
surprising behavior worth testing before changing it. Proposals are separate
and have no effect on these rules. Where the guide, examples or comments
disagree, use observable behavior at the pinned revision and add a regression
case before changing the baseline.

## Scope

A port can implement and test three layers separately.

| Layer | Observable result |
| --- | --- |
| Parser | Source → ordered tree or syntax diagnostics, without a module registry or network |
| Evaluator | Tree + environment + module definitions → variable bindings, output, actions and failures |
| EVM host and compiler | Actions + chain and account context → ABI calls, on-chain checks, atomic plans and receipt-dependent bindings |

The evaluator includes the control constructs supplied by `std`. Even `set`
and `if` are commands resolved by name. Protocol adapters, editor features,
wallet UI, RPC selection and the deployed contracts' binary interfaces are
separate concerns. The [standard library](../../modules/std/src) and each
module's argument schemas define their additional functions. A port should
declare which modules, on-chain forms and host operations it supports and
reject unsupported operations explicitly.

For example, the following complete program prints one message, `total=8`.

```evml
def @twice "$n: number -> number" @num($n * 2)
set $total 0
loop $n of [1 2 3] (
  if @bool($n == 2) (
    loop continue
  )
  set $total @num($total + @twice($n))
)
print "total=" $total
```

The parser represents these invocations as ordinary command or helper
nodes. Only after resolving `loop` does the evaluator know to bind
`$n`, interpret `of` as a connector and run the block repeatedly.

## 1. Syntax

### 1.1 Source and boundaries

Use UTF-8. Names and literals are case sensitive. Preserve source spelling
and spans even when converting values. Lines start at 1, columns at 0.
The parser normally measures UTF-8 bytes with an exclusive end. In
`print "é" 2` the number starts at column 11. Keep absolute byte offsets
internally. The reference's multiline literal offset adjustment uses JS
string lengths and can disagree after non-ASCII text. Editor position
conversion is a separate host concern.

- `S` means one or more ASCII spaces, `H` zero or more. `NL` is LF or CRLF.
  `W` means zero or more spaces or newlines. Tabs are not token separators.
- A logical line ends at an ungrouped newline or EOF. Blank lines and lines
  containing only spaces and a comment are ignored. A comment starts with
  `#` at a comment position and runs to the end of that physical line.
  Recognize it after a complete command or at line start. Do not strip
  comments before lexing strings, heredocs or event occurrence selectors.
- A command name must end at a space, newline or EOF. Ordinary scalar
  tokens must end there or at a delimiter permitted by the enclosing
  parser. Examples include `]` in an array, `(` or `)` in a helper, `}` in
  an inline call, and `::` after a call target. A prefix match is insufficient.
- Separate command arguments with spaces. Within arrays and argument
  groups, use spaces or newlines. The parser also accepts adjacency when
  the preceding construct is self-delimiting, e.g. two nested arrays.
  Commas separate ABI types only, outside quoted or raw text.

### 1.2 Grammar

In this EBNF, quoted strings are terminals. Juxtaposition consumes no
implicit space. `?`, `*` and `+` mean optional, zero or more, and one or more.
`|` gives alternatives in recognition order. `EOF` is a zero-width end test.
A block consumes through its closing parenthesis and resumes the **same**
outer command. The closing line may continue with another block, options
or captures.

```ebnf
program   = lines H EOF
lines     = (H (command comment? | comment)? H NL)* (H (command comment? | comment) H &EOF)?
comment   = H "#" nonNewline*
command   = (module ":")? cmdName (S (option | block | value))* (S capture)*
option    = "--" optName S value
block     = "!"? "(" H NL lines H ")"

value     = call | helper | pattern | array | primary | variable | bare
primary   = address | hex | boolean | number | quoted | heredoc
helper    = "@" (module ":")? helperName (">@" helperName)? args?
args      = "(" W ((group | named | value) W)* ")"
group     = "(" W ((group | named | value) W)* ")"
array     = "[" W ((named | value) W)* "]"
named     = key ":" value
pattern   = "[" H ((slotVar | "_" | pattern) H)* "]"

call      = head hop+
head      = address | variable | helper | bare
hop       = "::" (method args | "!"? inline) lens?
inline    = "{" method types types W (value W)* "}"
lens      = "[" H (("$" | "_" | "..." | lens) H)* "]"

capture   = ">" (S (capVar | "_" | slots))+
          | "->" S event S slots
          | ("->" | "-*>" | "$>" | "$*>") S capVar
          | ("?!>" | "!>" | "-?!>" | "-!>") S failure
event     = (emitter ":")? method types? ("#" digit+)?
emitter   = filterVar | address | helper | symbol
failure   = slots | capVar | method types? (S (slots | capVar))?
slots     = "[" H ((capVar | "_" | slots) H)* "]"

number    = "-"? digit+ ("." digit+)? scale? ("/"? time)?
scale     = "eth" | "gwei" | "wei" | "e" digit+
time      = "mo" | "s" | "m" | "h" | "d" | "w" | "y"
boolean   = "true" | "false"
address   = "0x" hexDigit{40}
hex       = "0x" hexDigit+
```

Here `&EOF` means look ahead without consuming. Only the outer program
can successfully terminate a command at EOF. Reaching EOF inside a block
reports a missing `)`. A block opener must be followed by a newline after
optional spaces. `!(` must be adjacent. A single-line `(x)` can be a bare
word, never a command block.

Apply the following recognition rules in order.

1. In a command, look ahead for a space-delimited capture arrow **before**
   reading another argument. Once capture parsing starts, allow only more
   captures, a trailing comment or line end. `>` introduces the
   names of what the command gives, and may appear once. The others may
   repeat syntactically. `-> $x` is a transaction hash and `-> $x:E` an
   event with its emitter. A `>` after `assert` is an error: a comparison
   goes in its brackets. See [capture validation](execution.md#6-captures).
2. At a command argument, recognize `--` as an option introducer. Each
   option consumes one non-block value. Blocks are positional command
   arguments only. There is no global infix expression parser.
3. Try a call before its possible head alone. Fold a chain to the left.
   A failed head without a hop must leave the input untouched. `@a!::!{…}`
   has two independent markers. A live hop requires the inline form.
4. Inside `args`, an opening parenthesis at token start produces a group.
   Preserve group delimiters as bare tokens for expression helpers.
   Parentheses immediately following a helper name belong to that helper.
   `@me` and `@me()` have identical argument lists.
5. Try `named` before an ordinary argument in arrays and parenthesized
   argument lists. The character after `:` cannot be whitespace, EOF,
   `/` or `:`. Thus `ipfs://x` stays text and `$x::f()` stays a call.
   At command level `key:1` is a bare word.
6. Try an entire pattern before an array. `[]`, `[_]` and `[$a [$b]]`
   are patterns, even as values. `[1 $a]` and multiline lists fall back
   to arrays. Lens, pattern and capture brackets have different alphabets.
7. For literals, require a valid boundary before committing. `0x1` is a
   bytes literal, `0x` and `1e-2` are bare words. Odd hex digit counts pass
   parsing. Validate the required width and checksum at use.

### 1.3 Names and text

The following regexes describe whole names without the surrounding syntax.
Ranges are ASCII. `digit` is `[0-9]` and `hexDigit` is `[0-9A-Fa-f]`.

| Production | Pattern or rule |
| --- | --- |
| `module` | `[A-Za-z-]{1,63}`, last character a letter |
| `cmdName` | Same as `module` with an optional final `!` |
| `helperName` | `[A-Za-z0-9_.-]+`, neither edge a dot or dash, then optional `!` |
| `optName` | `[A-Za-z0-9-]+`, neither edge a dash |
| `key` | `[A-Za-z][A-Za-z0-9-]*`, no final dash |
| `method` | `[A-Za-z_][A-Za-z0-9_]*` |
| `capVar` | `\$[A-Za-z_][A-Za-z0-9_-]*` |
| `filterVar` | `\$[A-Za-z_][A-Za-z0-9_]*` |
| `symbol` | `[A-Za-z0-9][A-Za-z0-9._]*` |
| `variable` | `$` plus at least one character, stopping before whitespace, `::`, `--`, comma or any of `()[]{}` |
| `slotVar` | As `variable`, also allowing braces |

After an emitter colon the event name must start with a letter. A symbol
filter desugars to `@token(symbol)`. Use parentheses on a zero-argument
helper filter to avoid a namespace ambiguity. `types` is a balanced
parenthesized list. Preserve nested tuples and array suffixes. Split event
and error types only at depth-zero commas within the list, trimming spaces.
ABI validity is checked separately.

A **bare word** concatenates one or more runs or balanced parenthesis and
square-bracket groups. At top level a run stops at whitespace, `::`, `--`,
`<<<`, `#`, comma, quotes, `@`, or any of `()[]{}`. Inside balanced groups
allow commas and braces but exclude `- + / *` as well as whitespace, quotes,
`@`, `#`, `::` and unbalanced delimiters. This admits
`transfer(address,uint256)` as one argument. Quotes avoid ambiguity.

**Quoted text** starts and ends with the same single or double quote.
Physical newlines are allowed. Decode `\\`, `\'`, `\"`, `\n`, `\r`, `\t` and
`\u{H…}` (one or more hex digits for a Unicode code point). Preserve unknown
escapes including the backslash. No variable interpolation occurs.
A Rust port should diagnose unrepresentable Unicode escapes without panicking.

A **heredoc** starts with `<<<`, a tag matching `[A-Z][A-Z0-9]*`, optional
spaces or tabs and LF. The first matching tag at column zero followed
by a non-word boundary character or EOF closes it. Require a legal token
boundary after the tag. Remove the opening line and the single LF just
before the closing tag. Keep all other content verbatim, including `#`
and backslashes. Empty content is valid. The reference opener requires LF
even though ordinary command lines also support CRLF.

## 2. Syntax tree

Keep a source identity and span for each node. A recovered tree may serve
editor requests. **Never evaluate a program with any parse error**, even
when the error is in an unreachable branch. For recovery, skip a malformed
argument to the next separator, or a malformed line to a newline, block
terminator or EOF. Report unclosed blocks at their openers. Require progress
on each recovery step.

The portable JSON representation used by the fixtures has a `type` tag
and the following fields. Optional fields are absent unless specified.

| Node | Payload |
| --- | --- |
| `Program`, `BlockExpression` | Ordered `body` of commands. A smart block adds `smart: true` |
| `CommandExpression` | Optional `module`, `name`, `args`, `opts`, optional `outputCapture` slots and nonempty `eventCaptures`, `errorCaptures`, `txCaptures` lists |
| `CommandOpt`, `NamedArg` | `name` and `value` node |
| `HelperFunctionExpression` | Optional `module`, `name` without `@`, `args`, optional `rename` without `@` |
| `CallExpression` | `target` node, `method`, `args`, optional `bang: true`, inline `inputTypes` and `outputTypes` including parentheses, optional `returnDestructure` lens |
| `ArrayExpression`, `DestructurePattern` | `elements` nodes or `slots` respectively |
| `NumberLiteral` | Signed decimal `value` string, optional integer `power`, `timeUnit`, `perTime: true` |
| `BoolLiteral` | Boolean `value` |
| `StringLiteral`, `AddressLiteral`, `BytesLiteral`, `Bareword`, `VariableIdentifier` | String `value`. Variables retain `$`. Heredocs add `heredoc` with the tag |
| `EventCapture` | `eventName`, `captures`, optional `eventParams` list, `contractFilter` node, `occurrence` |
| `ErrorCapture` | `timing` (`refusal` or `revert`), `optional` boolean, `captures` (default empty), optional `errorName`, `errorParams` list, `boolVar` |
| `TxCapture` | `variable`, `all` boolean, `older` when written `$>` or `$*>` |

Slots are nested lists with `null` for holes. Pattern names retain `$`.
Capture names omit `$`, including flags and transaction variables. A lens
uses the literal strings `$` and `...`. Keep argument order and option order
separately. Preserve order within each capture family.

## 3. Values

Use exact rationals, booleans, text, sequences, ABI tuple values and
symbolic on-chain values. Keep a distinct internal missing value for omitted
arguments and holes. There is no null literal. Addresses and hex byte strings
have textual behavior off-chain. Quoting them does not prevent classification
by content. Keep ABI type information where needed, especially for signed
integers and runtime values.

### Addresses

An address is 20 bytes. A literal keeps its spelling for printing and
`@str`. Equality and hashing use the bytes, regardless of case. When an
address is required as a target or ABI argument, accept lowercase hex
or the exact EIP-55 checksum. This also applies to all-uppercase digits.
Validate the original spelling before normalizing it. An address decoded
from ABI bytes has no source spelling and prints with its EIP-55 checksum.

### Numbers

Parse the decimal by removing the point and dividing the signed integer by
10 raised to the number of fractional digits. Multiply by `10^power`.
The suffixes `wei`, `gwei` and `eth` supply powers 0, 9 and 18.
Finally multiply by the duration in seconds, or divide for `/unit`.

| Unit | s | m | h | d | w | mo | y |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Seconds | 1 | 60 | 3600 | 86400 | 604800 | 2592000 | 31536000 |

For example, `1.5gwei/h` evaluates to `1250000/3`. Normalize fractions by
the greatest common divisor with a positive denominator. Zero is `0/1`.
Division by zero fails. Never pass through floating point for amounts.
For display, truncate toward zero at 18 fractional places, drop trailing
fractional zeros and omit an empty decimal point. Keep the full fraction
for further calculations.

For a contract integer argument, let `n/d` be the value, `q = trunc(n/d)`
and `r = n - q*d`. Accept `q` only if `r == 0` or
`abs(r) * 100000 < abs(n)`. Then check the destination width and sign.
This rule applies recursively in the write encoder. Thus `1000000.1`
becomes `1000000`, while `2.5` fails. Exact arithmetic, checked arithmetic
and assertion bounds have their own rules below.

### Lists and patterns

- Evaluate normal arrays elementwise, preserving nesting and order.
  A nonempty array of named entries becomes ordered pairs
  `[a:1 a:2]` → `[["a" 1] ["a" 2]]`. Preserve duplicate keys. Mixed
  positional and named entries fail during ordinary evaluation.
- As a value, a pattern resolves user variables recursively, with a missing
  value at each hole. This lookup uses the user binding space directly.
- As a binding target, walk slots left to right, descending recursively.
  Wrap scalars as one-element lists. Skip holes, ignore extra values,
  fail if a non-hole index is out of bounds. `set` retains types.
  [Receipt captures](execution.md#6-captures) use a different conversion.

## 4. Expressions

Arithmetic and boolean expressions are token lists interpreted by specific
helpers. `print 1 + 2` prints `1+2`. `print @num(1 + 2)` prints `3`.
Operators need separate tokens. Preserve parentheses until the helper
parses the list. Eager helpers evaluate arguments before interpreting their
operators, so a string value equal to an operator can act as one.

### Arithmetic

From weakest to strongest, the levels are `xor` (checked only), `+ -`,
`* / // %`, `^`, prefix minus. Binary operators associate left except
`^`, which associates right. Every expression must reduce to one result.

| Helper | Meaning |
| --- | --- |
| `@num` | Exact rational arithmetic. Accept numbers, decimal text and nonempty hex text, reject booleans. `/` is exact. `//` and `%` require integers, truncate quotient toward zero and give remainder the dividend's sign. `^` takes an integer exponent, including negative powers |
| `@floor`, `@ceil` | Evaluate exactly, round the final result toward negative or positive infinity, then check 256-bit range |
| `@calc` | Checked integers only. Reject fractional operands and implicit text conversion. Use `//` for truncating division. Reject `/` |
| `@calcFloor`, `@calcCeil` | Checked arithmetic. Allow division only as a root `a / b` or `a * b / c`, with no other division. Keep the product full-width and round the quotient in the indicated direction. Expressions without division are allowed |

A checked value carries signedness. Negative numbers, signed ABI integers
(even positive ones) and signed checked results are signed. Prefix negation
subtracts from signed zero. For binary operations use signed arithmetic if
either operand is signed, except that power takes its sign from the base
and requires an unsigned exponent outside modular power. Check inputs and
each result against `[0, 2^256 - 1]` or `[-2^255, 2^255 - 1]` as appropriate.
`@calc(0 - 1)` fails. `@calc(-1 + 1 - 1)` gives `-1`.

Keep the expression tree until checking for fused operations. An immediate
left child of `%` that is `+`, `*` or `^` in checked arithmetic computes
the combined result before the intermediate range check. Integer
`(a ^ b) % m` in both modes uses modular power. Use the magnitude of the
modulus, reject zero, and apply the base's negative sign for odd exponents.
A negative exponent requires an invertible base modulo that magnitude.

### Comparisons and branching

`@bool` parses, from weakest to strongest, `or`, `and`, prefix `not`, then
`== != < <= > >=`. Binary operators associate left. Both sides of logical
operators are evaluated and must be booleans. A sole text argument
`"true"` or `"false"` converts explicitly. Conditions have no general
truthiness conversion. `@bool!` additionally accepts `xor` between `or` and
`and` in precedence.

Use the same value equality for `==`, `!=`, assertions and membership.
Inequality negates the entire equality test.

- Compare numbers by their exact mathematical value. Signed and unsigned
  five are equal. Signed negative one is less than the largest unsigned
  integer even though both encode as 256 one bits. Only numbers support
  ordering.
- Compare lists by length, position and value at every depth.
  `[1 [2 3]] == [1 [2 3]]` is true. Nesting and order matter. EVML
  record literals are lists of key-value pairs. Named ABI objects compare
  by field name and value regardless of field order.
- Compare booleans, text, addresses and bytes only within their own
  kinds. Text is case-sensitive. Hexadecimal digits ignore case and every
  byte counts, including leading zeros. Preserve the declared ABI kind
  even when a string or byte sequence looks like an address.
- A bare hex literal beside a number can denote an integer, as in
  `0x01 == 1`. Stored bytes, quoted hex and hex inside a list keep their
  byte type. Use `@num($bytes)` to compare them with numbers. For example,
  `[@num(0x01)] == [1]` is true and `[0x01] == [1]` is a type error.

See the [category table](../../packages/sdk/src/onchain/composition.ts)
for scalar operands.

`@ifElse(condition ? yes : no)` takes raw nodes. Require one top-level
`?` and `:` pair per ternary and parenthesize nested ternaries. Evaluate
the condition, then only the selected branch. A single selected node
returns its value. Multiple tokens use boolean expressions for comparisons
or logic and checked arithmetic otherwise. `@orElse(read fallback)` tries
the read and evaluates the fallback only on a chain failure. Unknown
variables and missing ABIs propagate.

## 5. Binding and dispatch

Create a fresh run with source identity, a chain (default 1), optional
connected account and sender override, host services, registered modules,
the active `std` prelude and a stack of scopes. Keep distinct spaces for
user values, definitions, imports, module metadata and ABIs. Lookup walks
from the current scope outward within a space. An absent binding is an
error even if the spelling would be a valid bare word.

### Name resolution

- A qualified name resolves only in that loaded module. `std:print` and
  `@std:me` explicitly select the prelude. Registration makes a module
  available to `load`. Its chain declarations can already be visible.
- An unqualified name resolves first to a visible definition, then an
  explicit import, then a prelude member. Keep commands and helpers
  distinct by key (`foo` versus `@foo`). Use the original export name
  after a rename. A module constant takes precedence over a helper for
  zero arguments. Missing members fail without searching unrelated modules.
- The trailing `!` belongs to the name. An on-chain helper is compile-only.
  Resolving it in ordinary evaluation fails. There is no implicit
  translation between the two forms.

### Calling a native command or helper

A schema supplies ordered parameter definitions, optional or rest flags,
value types, unevaluated fields, supported options and batch capabilities.
The evaluator must retain the node for each argument until it knows the
schema. A compatible binding algorithm follows.

1. For helpers, require all positional arguments before named ones.
   Reject unknown, repeated, rest or already positionally filled names.
   Resolve named-only parameters only by name. Remove named bindings from
   the positional count.
2. For commands, peel off as many trailing positional blocks as there are
   block parameters, preserving order. Match them to those parameters
   from the first onward. A final union such as `expression | block`
   can consume a normal argument if no block was supplied. Reject missing
   required blocks and smart blocks in unsupported positions.
3. Count remaining required fixed parameters as the minimum, all fixed
   parameters as the maximum unless there is a rest parameter. Check
   options and experimental availability. Select the first occurrence of
   each option. **Compatibility note:** native commands with at least one
   option reject unknown option names. The current wrapper skips this
   check for an empty option schema. Do not silently change which value a
   duplicate option selects.
4. Walk definitions in declaration order. Pass `expression`, `block` and
   lazy arguments as syntax. A command's `variable` takes a variable name
   or pattern, `command` takes a bare name, `helper` takes a helper name
   and `keyword` requires the exact bare connector. Skip an absent optional
   structural argument without advancing the cursor. A helper's callback
   parameter captures a helper node. Calling the callback prepends the
   supplied values to that node's existing arguments.
5. Evaluate ordinary arguments, consuming remaining positional nodes for
   a rest field. Validate values, including each rest item. Process options
   in schema order. Runtime-enabled fields follow [smart evaluation](execution.md#4-smart-blocks).
   Reject unsupported combinations before entering the implementation.
6. Invoke the command for its effects and ordered actions, or the helper
   for a value. Validate a native helper's declared return type. In
   particular a helper returning a number or boolean must return the actual
   value. The textual representation fails.

A union accepts any of its alternatives. `any` accepts all values, `bool`
only booleans, `array` sequences, `record` a sequence of two-element pairs
with text or numeric keys. `number` also accepts plain decimal text
matching `-?[0-9]+(\.[0-9]+)?`. `string` accepts text or numeric values.
These schema predicates do not change the comparison rules. `address`
checks the spelling described in [Addresses](#addresses). `bytes` accepts `0x`
followed by zero or more hex digits. `bytes32` requires 64 digits after
the prefix and also converts in-range integers to 32 bytes, using two's
complement for negatives. `read-abi` and `write-abi` check signatures.
Modules may supply additional validators.

### Assignment

`set target value` evaluates the right side before writing. A plain user
assignment writes the global user space with replacement, including inside
an ordinary block or user-defined command. Local parameters and loop
variables still shadow global names. Module-origin assignments are local.
A symbolic value, a replacement of a symbolic binding, or an assignment
under a live condition stays local to the smart scope.

A single target of the form `$module:key` accesses configuration. The module
matches `[A-Za-z][A-Za-z-]{0,62}` and the key `[A-Za-z][A-Za-z0-9]*`.
Require an active module and declared key. User code may access declared
keys, module code only its own. Validate writes against the declaration.
Reject live or runtime-conditional configuration changes. Reads prefer an
explicit value, then the declared default with placeholders such as
`{chainId}` resolved at read time. Missing values or substitutions fail.

## 6. Definitions and modules

`def name signature body` registers an unevaluated definition in the
current scope when execution reaches it. No hoisting occurs. A helper
name starts with `@` and its body is an expression. A command name is
bare and its body is a block. Reject a duplicate in the same scope or
a collision with a visible import. An inner definition can shadow an
outer one. `def return` and `def module` have special meanings.

The signature is a string. Its regular forms are shown below. `T` is one
non-whitespace type token and `id` matches `[A-Za-z0-9_][A-Za-z0-9_-]*`.

```ebnf
signature = "" | T | param (space param)* (space "->" space T)?
param     = "$" id (":" space? T)? | "@" id
          | "[$" id ":" space? T "]" | "...$" id ":" space? T
          | "[--" id ":" space? T "]"
```

Here `space` denotes signature whitespace. A single type is a zero-argument
return annotation. Parameters are required, callback, optional, rest or
command option respectively. Required parameters precede optional ones.
At most one rest parameter comes last among positional parameters.
A bare parameter defaults to `any`. Ordinary helper definitions may infer
missing types from the body. Preserve concrete ABI annotations such as
`uint8`, `int256[]` and `(uint256,string)` alongside their general categories.

At a call, partition arguments and check arity, push a scope, then evaluate
and bind each supplied parameter **in declaration order in that scope**.
Rest arguments become an array. Omitted optional parameters introduce no
binding. A callback parameter `@f` installs a temporary helper forwarding
call arguments before the stored arguments. The reference binds supplied
command options under their unprefixed schema name. Evaluate the body and
pop the scope on every exit. Free names resolve through the active scopes
at call time.

**Compatibility notes.** The signature parser scans for tokens and may
skip unrecognized text. Ordinary user definitions do not enforce native
schema validation on every input or return. A prior parameter is visible
to later arguments. With outer `$x = 10`, `@second(1 $x)` returns `1` for
`def @second "$x: number $y: number -> number" $y`. These details matter
when replacing the evaluator with lexical closures or eager argument lists.

An on-chain definition `def @f!` requires annotated parameters and a return
type. At compilation bind argument nodes, substitute into the body and
compile the expansion. Reject rest parameters and recursive expansion,
including indirect cycles. A repeated nonrecursive call is valid.

### Module forms

- `load name` activates a registered module once per run. A literal array
  of imports can follow, for example `load lang [@len>@size @map]`.
  Commands use `old>new`, helpers or constants `@old>@new`. Allow only
  unqualified exports of the correct kind, with no supplied arguments.
  Validate all entries before publishing any. Reject duplicate local names
  and collisions with imports or definitions. Publish module metadata and
  imports globally. Loading without a list exposes qualified names only.
- `def module name (` … `)` builds a module from definitions in a temporary
  scope. Require a letter first, only letters and dashes, no trailing dash,
  at most 63 characters. Reserve `std` and already active names. Allow an
  unloaded registry name. Reject non-definition commands, nested modules,
  `def return` and duplicate members. Publish members qualified. During
  each call install sibling definitions locally and mark module origin.
- Experimental `load canonical>alias --from "ipfs://…"` resolves a module
  file through the host. Require exactly one top-level module definition
  matching the canonical name. Bind it under the optional alias. Registered
  modules have no such alias. A host without external module support must
  reject this form.

## 7. Control flow and output

Evaluate commands in order. Evaluate arrays and lists of independent
arguments in source order or concurrently with ordered results. Serialize
siblings when any may change the chain, including via a definition.
Never speculate into a lazy argument or an unselected ordinary branch.

A block pushes a local scope and saves the acting context. Run any block
initializer before its first command. Concatenate command actions in order.
Restore context and pop the scope on success, failure and control transfers.
Use distinct outcomes for normal completion, error, break, continue, return,
exit and cancellation. When unwinding a control transfer, retain actions
from earlier commands and iterations in their original order.

| Form | Effect |
| --- | --- |
| `if condition thenBlock [elseBlock]` | Require a boolean. Run one block, or none for false with no second block. The second block follows the first closing `)` on the same logical line, without an `else` keyword |
| `loop $item of values block` | Evaluate the array once. Bind a loop-local variable in order and enter a fresh body scope each iteration. An empty array runs zero times |
| `loop until condition block` | Re-evaluate the boolean before each iteration. Stop on true. Fail before condition check 10,001. See smart blocks for live bounds |
| `loop break`, `loop continue` | Leave the nearest loop or advance to its next iteration. Neither signal can escape a command definition to a caller's loop |
| `def return` | Leave the innermost user command body, including from inside a loop |
| `exit` | Stop the whole script successfully. The low-level interpreter surfaces an exit signal to the host |
| `print values…` | Emit one output message, independent of status logs |

An uncaught break, continue or return at script level is an error.
`@arr(start end)` produces increasing whole numbers from start inclusive to
end exclusive, with at most 10,000 elements.

For `print`, concatenate adjacent scalars without separators. Arrays render
as Markdown tables. A flat array is a row, a list of arrays gives rows. Pad
short rows with empty cells and use an empty header. Omit a zero-column
table. Separate scalar runs and tables with two LFs. With `--headers`,
interpret the arrays as columns, unpacking a single array of columns.
Require one header per column. A row is `| `, cells joined by ` | `, then
` |`. Escape cell pipes with a backslash, replace cell LFs with spaces,
and insert a separator row of `---` cells after the header. Join lines
with LF. The host may append a newline when exporting each message.

## 8. Conformance

[conformance.json](conformance.json) contains standalone fixtures. Run
the [TypeScript oracle](../../packages/core/test/unit/evml/conformance.test.ts)
from the repository root with installed dependencies.

```sh
bun test --config=/dev/null packages/core/test/unit/evml/conformance.test.ts
```

The flag skips the repository's fork-node preload. The cases require no
chain access or credentials. A Rust test runner can deserialize the same
file and follow these rules.

- `parse` compares the complete program `body` recursively after dropping
  `loc`. Object key order is irrelevant. `syntaxErrors` requires at least
  one parser diagnostic.
- Each `runs` entry must parse successfully. Start fresh on chain 1 with
  the given top-level `account` and only `std`. Collect `output` messages.
  An omitted output or action list means empty. `error` means evaluation
  must fail for that reason. The reference checks an English substring.
  A port may map equivalent structured diagnostics. `exit: true` requires
  a successful early stop, distinct from reaching the end of the source.
- For each entry in `reads`, expect an `eth_call` to `to` with `data` at
  `latest` and return the supplied ABI bytes in `result`. Reject unexpected
  reads. The signed pair example selects a positive `int256` and subtracts
  a larger number to distinguish signed decoding from unsigned underflow.
- `liveReads` supplies the ABI replies when a planned assertion runs.
  Install the replies by contract and selector and execute the assertion
  on a local EVM. The reference checks the same replies in its resolver.
- Without `receipts` compare returned actions. With `receipts` record each
  dispatched action and return the next synthetic receipt to the evaluator.
  An entry containing `revertData` raises a chain revert with those bytes.
  Compare the dispatch sequence, counting repeated sends. Never broadcast.
- Encode big integers as decimal strings. For assertions compare `type`
  (`assert`) and `readOnly`. For `smartBatch` compare the step count and
  ordered captures by name, zero-based step, zero-based word and ABI type.
  Other actions use their JSON fields. The projections test planning.
  Byte-for-byte contract compatibility requires additional checks.

For a Rust port, keep the parser independent of RPC and bind source spans
to file IDs. Use arbitrary precision for rationals, a signedness marker for
checked integers, and separate concrete and symbolic values. Pass host
services explicitly. Give each action a stable identity independent of its
calldata. Before enabling live execution, separately compare compiler
output with fixed salts, then execute both plans on identical forks and
compare observations, reverts, emitted logs and state changes.
