# EVML: the language, defined

Version 1 of the language.

Approved by the owner on 2026-12-30. It includes the findings of `docs/evml/`.

## 0. About this document

### 0.1 Why

A signer should be able to check that a script means exactly what gets sent.
Today the meaning of EVML is whatever the TypeScript implementation does. This
document defines it on its own, so that:

1. the TypeScript implementation can be corrected against it, starting right
   after approval;
2. a second implementation in Rust, the **reference**, can be written from it
   and compared with the first;
3. the reference can later be moved to Rattle and proved to follow it.

It also changes the language. The main change is that **when** a value is known
becomes visible in the script and is checked before anything runs. The others are
smaller, and most close a case where a script did something other than it said.
Section 6 lists them all.

### 0.2 Goals, non-goals, and what would make it a failure

Goals:

- One meaning for every accepted script, given the same answers from outside.
- A small core that carries the meaning, and a translation of the rest into it.
- Rules that can be tested by running scripts, with no TypeScript involved.

Non-goals:

- Protocol modules (`vault`, `safe`, `ens`...). They appear as declared
  commands and helpers whose results come from outside (4.9).
- How a live value is encoded on chain. ERC-8211 is one way to do it.
- Wallets, RPC, fees, retries, what the console shows, completions, error
  recovery in the editor, and the wording of errors.

It has failed if a reader must open the TypeScript code to know what a script
does, or if a script the two implementations treat differently cannot be judged
by a numbered rule here.

### 0.3 Approaches considered

| | What | Trade-off |
|---|---|---|
| **A, chosen** | A value's time is part of its type. `!` marks every live thing, variables included. | One rule to learn and prove. Scripts that name live values need a `!`. |
| B | Everything in a batch is live; `@now(...)` fixes a value. | Shortest to write. Changes the meaning of existing scripts, and many helpers cannot run on chain. |
| C | Today's syntax, with timing defined only in the core. | Nothing changes for users. The confusion stays, and the translation is harder. |

The owner chose A, and kept `!(` on the block: it tells the reader that the
account must support smart batches, which few do yet.

### 0.4 How to read it

- Rules have a number, such as **T3**. Tests and bug reports cite them.
- **(call N)** marks a choice made while writing, not one the owner made.
  They are listed in section 8.
- **(new)** marks a difference from the TypeScript implementation of today.
  They are listed in section 6.
- "Refused" means the script stops with an error at that point, and nothing
  more is sent. "Rejected" means the script never starts.

### 0.5 Its companion

[`docs/evml/`](../../evml/README.md) describes the language **as it is today**,
at commit `0e0e01f5`, with 81 test cases that run against the TypeScript
implementation. This document describes the language **as it should be**. They
are used together:

- Where the two differ, the difference is listed in section 6. Any other
  difference is a mistake in one of them.
- Details that do not change are there and not repeated here: the table that
  `print` draws, how ABIs of events are found, the library helpers, and the
  ERC-8211 encoding.

### 0.6 The three stages

```
text --parse--> tree --translate and check--> core --prepare--> actions
                                                                   |
                                              live values are read while
                                              an action executes on chain
```

**Preparing** is everything done off chain: computing, reading a block, building
calldata. **Executing** is what a chain does with one transaction. A script
alternates between the two: prepare a line, send its transactions, prepare the
next line.

---

## 1. Grammar

### 1.1 Characters and lines

- **G1** A script is Unicode text. A line ends with `\n`, `\r\n`, or the end of
  the script, in a heredoc too (new). Positions are for messages only: lines from
  1, columns from 0, counted in UTF-8 bytes.
- **G2** The blank characters are the space, the tab and the non-breaking space
  (U+00A0), and mean the same. (new) Any other Unicode space is an error outside
  strings, heredocs and comments.
- **G2a** Characters that cannot be seen, or that change the order in which text is
  shown, are an error anywhere in a script, comments and strings included: a
  reviewer could read something else than what runs. `\u{...}` writes one in a
  string. They are: U+0000 to U+001F except tab and line ends, U+007F to U+009F,
  U+00AD, U+034F, U+061C, U+115F, U+1160, U+17B4, U+17B5, U+180B to U+180F, U+200B
  to U+200F, U+2028 to U+202E, U+2060 to U+206F, U+3164, U+FE00 to U+FE0F, U+FEFF,
  U+FFA0, U+FFF9 to U+FFFB, and U+E0000 to U+E0FFF. In strings, heredocs and
  comments U+200D and U+FE0F are accepted, since emoji are made with them. A
  U+FEFF that starts the script is ignored. (new) A tool should warn of a name
  that mixes alphabets.
- **G3** A command is one line. There is no continuation character. A line break
  is accepted only inside the parentheses of a helper or of a call, inside the
  braces of a call, inside a list, inside a string or heredoc, and between the
  commands of a block. It is not accepted in a return lens, in the slots of a
  capture, or in a list that has `_`.
- **G4** A comment is `#` and the rest of the line. It is accepted at the end of any
  line, after a blank or at its start: after a command, after the `(` that opens a
  block, and between the items of a list, a helper or a call that spans lines.
  (new) `#` right after a word is an error, not a comment. In a string or a heredoc
  it is a character.
- **G5** A script with any syntax error is **rejected** whole. How a parser goes
  on after an error, and the text of the error, are not part of the language.

### 1.2 Notation

`"x"` literal, `?` optional, `*` zero or more, `+` one or more, `|` choice,
`SP` one or more blanks, `NL` a line end, `WS` any mix of blanks and line ends,
with a comment allowed before each line end.
`/.../` is a regular expression matched at the current position, longest match.

### 1.3 Script, commands and blocks

```
script     = ( line ( NL line )* )?
line       = SP? ( command SP? )? comment?
comment    = "#" /[^\r\n]*/
command    = name ( SP part )* ( SP capture )*
name       = ( word ":" )? word "!"?
word       = /[a-zA-Z-]{1,63}/        ; does not end with "-"
part       = option | block | expr
option     = "--" optname SP expr
optname    = /[a-zA-Z0-9-]+/          ; does not start or end with "-"
block      = "!"? "(" SP? comment? NL ( line NL )* SP? ")"
```

- **G6** `!(` is one token: `! (` is an error.
- **G7** A `(` that opens a block ends its line. `batch (print 1)` is an error.
- **G8** Options may be written among the arguments, in any order. Every option
  takes a value, which is not a block. Repeating an option is an error. (new) (call 1)
- **G9** `part` is tried in the order written, and `expr` in the order of 1.4.
- **G10** After a part there is a space, a line end, the end of the script, or
  the character that closes what surrounds it.

`else` and `if` after a block are ordinary words to the grammar; X6a gives them
their meaning. They are on the line that closes the block before them:

```
if @bool($chain == 1) (
  print one
) else if @bool($chain == 100) (
  print hundred
) else (
  print other
)
```

### 1.4 Expressions

```
expr       = call | helper | list | primary | variable | bareword

helper     = "@" ( word ":" )? hname "!"? rename? args?
hname      = /[a-zA-Z0-9_.-]+/        ; does not start or end with "-" or "."
rename     = ">@" hname               ; only in the list of a load
args       = "(" WS? ( arg ( WS arg )* )? WS? ")"   ; no WS needed inside a lone "(" or ")"
arg        = named | "(" | ")" | expr
named      = key ":" SP? expr
signature  = "[" WS? ( sitem ( WS sitem )* )? WS? "]" ( SP type )?
sitem      = ( key SP )? pname ":" SP? type ( SP "of" SP expr )? ( SP? "=" SP? expr )?
pname      = key "!"? | "--" key | "..." key "!"?
key        = /[a-zA-Z][a-zA-Z0-9-]*/  ; does not end with "-"

list       = "[" WS? ( item ( WS item )* )? WS? "]"
item       = named | "_" | expr

call       = ctarget hop+
ctarget    = address | variable | helper | bareword
hop        = ( "::" | "::!" ) "{" method types types ( WS expr )* WS? "}" lens?
           | "::" method "(" WS? ( expr ( WS expr )* )? WS? ")" lens?
method     = /[a-zA-Z_][a-zA-Z0-9_]*/
types      = "(" balanced text ")"
lens       = "[" SP? ( lslot ( SP lslot )* )? SP? "]"
lslot      = "$" | "_" | "..." | lens
```

- **G11** In a helper or a list, `a:b` and `a: b` are the same named argument.
  What follows the colon is on its line, and when it touches the colon it is no
  `/` nor `:`, so `https://x` stays a word. Elsewhere, `a:b` is a bareword and
  `a: b` is two. (new)
- **G12** In `args`, a lone `(` or `)` is a token of the expression the helper
  evaluates, and they balance: `@num((1 + 2) * 3)`.
- **G13** `args` directly follows the name. `@h` and `@h()` mean the same.
- **G14** A list is a **pattern** where a command expects variables to assign
  (`set`, the slots of captures) and a **value** elsewhere. A pattern holds
  variables, `_`, and patterns. `_` in a value is an error, unless the list has a
  `$` in it: it is then a lens, given to a helper such as `@abi.decode`. (new)
  (call 2)
- **G15** A list is a **record** when all its items are named. Mixing named and
  other items is an error.
- **G16** The named form of a hop, `x::method(...)`, takes the types from the
  published ABI. It does not exist for a live call (G16a).
- **G16a** A call is **live** when a `!` is on either side of its `::`: `::!`, or
  a target that ends in `!`, as in `$x!::{...}` and `@name!::{...}`. What is read
  from a live address is live, so the mark is not written twice: `$x!::!{...}` is
  an error. A target that ends in another way, as a hop or `@name!(...)` does,
  takes `::!`. (new)
- **G17** `...` appears at most once in a lens level. A lens has exactly one `$`,
  counting its inner levels.

### 1.5 Primaries

```
primary    = address | bytes | boolean | number | string | heredoc
address    = /0x[0-9a-fA-F]{40}/
bytes      = /0x[0-9a-fA-F]+/
boolean    = "true" | "false"
number     = "-"? digits ( "." digits )? scale? ( unit | "/" unit )?
digits     = /[0-9]+(_[0-9]+)*/        ; a "_" only between two digits
scale      = "e" "-"? /[0-9]+/ | "eth" | "gwei" | "wei"
unit       = "mo" | "s" | "m" | "h" | "d" | "w" | "y"
string     = "'" ... "'" | '"' ... '"'
heredoc    = "<<<" TAG SP? NL text TAG
TAG        = /[A-Z][A-Z0-9]*/
```

- **G18** A primary counts only if G10 holds after it. Otherwise the text is
  tried as a bareword: `5x`, `.5`, `0x`, `0.8.28`, `2025-01-01` and `1INCH` are
  barewords, not numbers. `1e-3` and `1_000_000` are numbers, and a `_` in one
  has no meaning. (new)
- **G19** In a string, `\\`, `\'`, `\"`, `\n`, `\r`, `\t` and `\u{HEX}` are
  replaced. Any other backslash stays as it is. A string may span lines.
- **G20** A heredoc holds the lines between its first line and the first later
  line that starts with `TAG` followed by a character that cannot continue a
  word. The line end before the closing tag is dropped. Nothing is replaced.
- **G21** `bytes` with an odd number of digits is an error. (new) (call 3)

### 1.6 Names of variables, and barewords

```
variable   = "$" vname "!"?
vname      = characters other than  : ( ) [ ] { } , ! blank ; no "--"
config     = "$" word ":" key
bareword   = characters other than  " ' # , ( ) [ ] { } @ blank ;
             no "--", "::" or "<<<" ; and balanced groups, ( ) or [ ], that may
             hold commas and braces too, but none of - + / *
```

- **G22** A `!` ends a variable name and marks it live (T2). It is not part of
  the name. (new)
- **G23** Variables in captures are narrower: `/\$[a-zA-Z_][a-zA-Z0-9_-]*/`, with
  an optional `!` after `>` only (T9).
- **G24** `$module:key` is a setting of a module, not a variable (S9).

### 1.7 Captures

```
capture    = ">" ( SP slot )+                        ; what the command gives
           | "->" SP emitter? Event types? index? SP slots   ; event
           | arrow ( SP Error types? )? ( SP ( slots | variable ) )?   ; error
           | "->" SP variable | "-*>" SP variable   ; transactions
slots      = "[" SP? ( slot ( SP slot )* )? SP? "]"
slot       = variable | "_" | slots
emitter    = ( variable | address | helper | bareword ) ":"
index      = "#" /[0-9]+/                             ; counted from 0
arrow      = "!>" | "?!>" | "-!>" | "-?!>"
Event, Error = /[a-zA-Z_$][a-zA-Z0-9_$]*/
```

- **G25** Captures come after all arguments, in any order. A line has at most
  one `>`, one `-> $tx` and one `-*>`. `$>` and `$*>` are the older forms of the
  last two. `-> $c:Event` is an event, not a transaction.
- **G26** A bareword emitter `SYM:` means `@token(SYM):`.
- **G26a** A `>` between spaces starts a capture in every command, so a
  comparison is written inside an expression: `assert [a > b]`.
- **G27** An error arrow must be followed by a name, slots or a variable.

---

### 1.8 Signatures of contract functions

- **G28** A signature is written as in Solidity's human-readable ABI:
  `name(types)`, with optional parameter names, modifiers and
  `returns (types)`. A tuple is `(type, type)`, optionally followed by `[]` or
  `[n]`. In a hop, `types` after the method are first its inputs, then its
  outputs. `exec` takes such a signature, never a bare name.
- **G29** `x::name(args)` looks `name` up in the published ABI of `x`, following
  a proxy to the ABI of its implementation. Among functions of that name, the
  one with as many inputs as arguments is called. If none or several fit, it is
  refused, with the advice to write `::{...}`. (new) (call 14)
- **G30** `signature` is the second argument of `def`, and is nothing elsewhere: in
  any other list, `--a:b` is rejected, and `a!:b` and `...a:b` are words. A `type` is a word or a
  tuple, with lists: `number`, `uint256[]`, `(address,uint256)[2]`. The one after
  the `]` is the result, when the body follows it: in `def @f [] foo`, `foo` is the
  body. The expression after `of` starts with `$`, `@` or `0`, so in
  `[n: number of b: number]`, `of` is the word before `b`. (new)

---

## 2. Values

- **V1** A known value is one of:

  | Kind | What it is |
  |---|---|
  | Number | an exact fraction of two integers, plus the mark "signed" (V3) |
  | Boolean | `true` or `false` |
  | Text | Unicode text |
  | Address | 20 bytes |
  | Bytes | a sequence of bytes |
  | List | a sequence of values |

- **V2** Hexadecimal text is what it looks like, quoted or not: `0x` and 40
  digits is an Address, `0x` and any other even number of digits is Bytes. The
  case of the digits carries no meaning. A mixed-case address that fails its
  checksum is refused where an address is required.
- **V2a** As text, an Address or Bytes is written the way the script writes it,
  capital letters included. One that comes from elsewhere is in lower case, and
  an Address has the capitals of its checksum (ERC-55). (call 23)
- **V3** The mark "signed" is set on what a contract returned as `intN`, and on
  results of `@calc` with a signed operand. Only `@calc` looks at it.
- **V4** A record is the list of its `[name value]` pairs:
  `[a:1 b:2]` is `[["a" 1] ["b" 2]]`.
- **V5** A bareword evaluates to its Text (or to an Address or Bytes, by V2).
- **V6** A number literal is `decimal × 10^scale`, where the scale may be negative, with `eth` 18, `gwei` 9 and
  `wei` 0. A unit multiplies by its seconds, and `/unit` divides by them. The
  units are s 1, m 60, h 3600, d 86400, w 604800, mo 2592000, y 31536000.
- **V7** As text, a number is written in decimal, cut (not rounded) after 18
  decimals, without trailing zeros. The value itself is never cut.

### 2.1 Comparing

- **V8** `==` and `!=` accept two values of the same kind, and also a Number
  with Bytes, and an Address with exactly 32 Bytes. In those two cases, and when
  only one of two Bytes is 32 long, both sides are read as unsigned integers.
  Any other two Bytes are compared byte by byte. Any other pair is refused, such
  as a Number with Text, or an Address with a Number.
- **V9** `<`, `<=`, `>`, `>=` accept Numbers. One of the two sides may be Bytes
  shorter than 32 bytes, read as a number, but not both.
- **V9a** Empty Bytes (`0x`) are not a number, so they are only compared with
  Bytes that are not 32 long. (call 21)
- **V10** Lists are not compared.
- **V11** A condition is a Boolean. Text such as `"true"` is refused.

### 2.2 Arithmetic and logic

- **V12** `@num(...)` is exact. Operators, from the tightest: unary `-`; `^`
  (right to left); `*` `/` `//` `%`; `+` `-`. So `-2 ^ 2` is 4 and `2 ^ 3 ^ 2`
  is 512. `//` and `%` need integers; `//` cuts towards zero and `%` takes the
  sign of the left side. The exponent of `^` is an integer, and may be negative.
  Bytes are read as numbers, and Text is converted if it is written as one.
- **V12a** Only an operator written in the expression, without quotes, is an
  operator. A Text that reads `+`, quoted or from a variable, is a value, and
  here a refused one. (new) (call 18)
- **V13** `@calc(...)` works on integers of 256 bits: unsigned, or signed when
  an operand is signed or negative. A result out of range is refused. It has
  `//`, `%`, `^`, `xor` (the loosest), and no `/`. Text is refused. `^` is signed
  when its base is, and its exponent is not negative. `@calcFloor` and
  `@calcCeil` also accept one division, `a / b` or `a * b / c`, as the whole
  expression, and round it down or up without losing digits of `a * b`.
- **V14** In both, `(a ^ b) % m` is computed as one operation, so `a ^ b` may be
  larger than any limit. In `@calc` this holds for `+` and `*` too. It uses the size of `m`
  without its sign, and a negative `b` needs an `a` that has an inverse.
- **V15** Dividing by zero is refused.
- **V16** `@bool(...)` has the comparisons, then `not`, `and`, `or`, from the
  tightest. All operands are evaluated. `and`, `or` and `not` take Booleans.
  `@bool("true")` and `@bool("false")` convert one text.
- **V16a** `@ifElse(c ? a : b)` evaluates `c`, then only the side it chooses.
  `@orElse(read other)` evaluates `other` only if `read` fails on the chain; an
  error of the script is not caught.
- **V17** An operator has spaces around it. `@num(1+2)` is refused.

### 2.3 Into a contract call

- **V18** A value becomes an ABI argument by the argument's type:

  | Type | Accepts |
  |---|---|
  | `uintN`, `intN` | a Number (V19, V20), or Text that writes a whole one, in range |
  | `address` | an Address |
  | `bool` | a Boolean |
  | `string` | Text, or a Number, an Address or Bytes as text (V2a) |
  | `bytes`, `bytesN` | Bytes; `bytes32` also an integer, as 32 bytes |
  | `T[]`, `T[n]`, tuple | a List of the right length; a tuple by position |

- **V18a** The list of arguments, each tuple, and each `T[n]` have exactly the
  length the signature says. One value too many is refused, never dropped. (new)
- **V18b** The table holds in the same way inside lists and tuples. So an Address
  or Bytes is never an integer there, and Text is never `bytes`. (new) (call 19)
- **V19** **A Number is exact until a contract needs it, and is truncated there.**
  Where a whole number is required (an integer argument, an amount of the native
  token, an argument a command declares as whole), decimals are cut towards zero,
  whatever the size of the number. Nothing is cut before. (new) So
  `@num($balance * 2 / 3)` sends 666666666 for a balance of 1000e6, and 666 for
  one of 1000.
- **V20** **A number written with decimals is rejected where a whole number is
  required.** It is most likely an amount without its unit: `2.5` meant as
  2.5 tokens would send 2 base units. The message says to write
  `@token:amount(<token> 2.5)`. This is decided from the text, so a Number carries
  no mark, and `2.5`, `123456.78` and `1000000.1` are treated alike. (new)
- **V21** For V20, a number is written with decimals when it is, in the text:
  - a number literal that is not whole after its scale and unit. `1.5e18` and
    `0.5h` are whole. A rate such as `1000e18/mo` is a calculation, not this;
  - `@num` of just one such number, or of one Text that writes one;
  - a variable whose last `set` before that point, in the same block or in one
    around it, gives it one of these;
  - an item of a list that is one of these, for the item's own type.

  The result of an operator is a calculation, and V19 truncates it. The check does
  not follow a value into a definition, and cannot see one that arrives while
  preparing, such as a price from a web service. The preview shows amounts in
  their unit, which is where those are noticed. (call 20)

  ```evml
  set $c 0x2222222222222222222222222222222222222222
  set $balance 1000
  exec $c "transfer(address,uint256)" @me @num($balance * 2 / 3)
  exec $c "transfer(address,uint256)" @me 1.5e18
  ```

### 2.4 Out of a contract call

- **V22** `uintN` and `intN` give a Number, the latter signed. `bool`, `address`,
  `string` and `bytes` give their kinds, `bytesN` gives Bytes, and arrays and
  tuples give Lists, in order and without names. Data that is not of the declared
  types is refused, and never cut to fit: an `address` with anything in the 12
  bytes before it, a `uint8` of 300, a `bool` of 2, a `string` that is not UTF-8,
  or data that ends too early. Data after the last value is allowed. (new) A live
  value is checked where it is used: only the one that the lens selects has to be.
- **V23** A function with one output gives that value. With several, it gives a
  List of them. With none, using its value is refused. A lens picks one position
  of that List, or of the single output when it is a tuple or an array.

---

## 3. Time

This part is what the language gains. It is decided from the text alone, before
the script runs.

- **T1** Every expression is **known** (its value exists while preparing) or
  **live** (its value exists only while a transaction executes).
- **T2** These are live, and nothing else is:
  - a variable written with `!`: `$assets!`;
  - an on-chain helper: `@balance!(...)`;
  - a call whose last hop is live: `::!`, or `$x!::` (G16a);
  - a list with a live item.
- **T3** **A known value may be used where a live one is accepted. A live value
  is never used where a known one is required.** A plain helper or a plain `::`
  with a live argument is rejected: write its `!` form.
- **T3a** A plain `::` call is not written inside a live expression or an
  `assert`, since it would look like it is read there. Assign it with `set`
  first, and use the variable. Plain helpers may be written there.
- **T4** `$x` and `$x!` are one name. Using it in a scope where the other form
  is visible is rejected. (new)
- **T5** `set $x! e` accepts a known or a live `e`. `set $x e` needs a known
  one: with a live `e` it is rejected, with the advice to write `$x!`. (new)
- **T6** In a pattern, a live list needs a `!` on every variable. (new) (call 4)
- **T7** Live values reach a command only inside a smart block `!( )`, and only
  in the arguments the command declares as accepting them. In a plain `( )` or
  outside any block they are rejected, with the advice to write `!(`.
- **T8** `assert` accepts live expressions everywhere. Outside a smart block
  they cannot contain a live variable, since none exists there.
- **T9** In a smart block, `>` after a call that gives nothing by itself is a
  return capture: it names what the call returns. It binds live variables, so
  each is written with `!`: `> $assets!`. Event, error and transaction captures bind known variables,
  and a `!` in them is an error. (new)
- **T10** A live variable exists until the end of the smart block it was
  assigned in, also when that happened inside a known `if` or `loop`. In a
  definition of a module it ends with the call. (new)
- **T11** `!(` always makes a smart batch, also with nothing live in it. A tool
  should then suggest `(`, which more accounts can run.
- **T12** The blocks of `if` and `loop` are written with `( )` and
  take the mode of what surrounds them. `!(` is accepted only by commands that
  declare it, such as `batch`.

```evml
load vault

set $old 0x1111111111111111111111111111111111111111
set $new 0x2222222222222222222222222222222222222222
batch !(
  vault:redeem max of $old > $assets!
  vault:deposit $assets! into $new
)
```

- **T13** Inside a **live branch**, meaning a block whose execution depends on a
  live condition or a live loop, `set` may only introduce a new name, which ends
  with the branch. Assigning a name that already exists outside is rejected.
  (new) (call 5)

  Today the assignment is kept inside the branch without a word, so this sends
  `1` whatever `ok()` answers:

  ```evml
  set $c 0x2222222222222222222222222222222222222222
  batch !(
    set $yes @bool!($c::!{ok()(bool)} == true)
    set $n 1
    if $yes (
      set $n 2
    )
    exec $c "f(uint256)" $n
  )
  ```

  The value that depends on the condition is written as one expression instead:
  `set $n! @ifElse!(...)`.

### 3.1 What "exists" means, and definitions

- **T14** Sections 3 and 5 are checked from the text. A name exists at a point if
  a line before it assigns it in a scope that is visible there, whether or not
  that line will run. If it did not run, reading the variable is refused when it
  happens (S4). (call 15)
- **T15** The body of a definition is checked **once**, where it is written, with
  its own parameters and variables. Any other name in it is a variable of the
  script, so it is known. A live name must be a parameter or be assigned in the
  body, and otherwise is rejected. (call 15)
- **T16** A definition whose body uses live values, outside a smart block of its
  own, can only be called in a smart block. What T7 and C11 say of its lines is
  checked at each call, against the mode of the call. Definitions may call
  themselves, except `def @name!`, which is written out in full where it is used
  and may not, directly or through others. The check does not follow calls, so
  it always ends.

---

## 4. The core

### 4.1 Its programs

After translation (section 5) a script is a list of core commands. Names are
resolved, and each expression carries its time.

```
expression  e ::= constant | variable | list of e
                | builtin(e...)              @num @bool @calc @ifElse @orElse @me @sender
                | read(contract, method, e...)       one or more hops, a lens
                | ask(helper, e...)          a declared helper
                | live forms of the last three
command     c ::= set pattern e
                | if e B B
                | each variable e B          loop of
                | until e B                  loop until
                | break | continue | return | exit
                | enter d (e...)             the body of a definition
                | call e method e... opts    exec
                | do command (e...) B?       a declared command
                | batch B | smart B
                | switch chain? account? B?
                | assert e op e message
                | print e...
                | c with captures
block       B ::= list of c
```

### 4.2 State

- **S1** Preparing has a state: the scopes of variables, the definitions, the
  current chain, the wallet account (`@me`), the account of the current block (`@sender`), the
  open windows (4.5), and the mode: **direct**, **collecting** (in a plain block
  that makes one transaction or proposal) or **smart**.
- **S2** The result of a command is a list of actions and one of: done, break,
  continue, return, exit, or a failure. A result other than done keeps the
  actions made before it.
- **S3** Commands run in order. The parts of one command are evaluated from left
  to right, options after arguments. If several would fail, which failure is
  reported is not part of the language.

### 4.3 Scopes

- **S4** A block, a loop and the body of a definition each open a scope. Reading
  a variable looks from the innermost scope outwards. Reading one that does not
  exist is refused. A definition written in a block ends with it.
- **S5** `set` with known variables assigns in the **script's** scope, wherever it
  is written: in a block of any command (`if`, `loop`, `batch`, `switch`,
  `sim:fork`, a proposal) or in the body of a definition. So what is found out
  there can be used after it, such as the address of a contract deployed in a
  fork. Only the definitions of a module differ: a `set` in one, live or not,
  assigns in the scope of that call and ends with it. A live branch is stricter:
  T13. A tool should show, where a
  definition of the script is called, which variables it changes.
- **S6** The variable of `loop $x of` and the parameters of a definition live in
  the scope they open. A `set` of a name that a scope between here and the one it
  assigns in already holds is rejected, since the new value would be hidden.
  (new) (call 6)
- **S7** Known variables bound by captures follow S5.
- **S8** A pattern takes items by position. A value that is not a List counts as
  a List of one. A pattern longer than its list is
  refused; a shorter one ignores the rest. `_` takes nothing.
- **S9** `set $module:key e` assigns a setting the module declares, with a known
  value of its type. A script may use any declared setting, a module only its
  own. One that is not set has the default that the module declares, and without
  one, reading it is refused. It is refused inside a live branch.

### 4.4 Actions, and sending

- **S10** An action is a **call** (from, to, data, value, chain), a **batch** (a
  list of calls that succeed or revert together), a **smart batch** (4.7), a
  **check** (an assertion by itself), or a **request** a declared command makes
  (a signature, a proposal).
- **S11** In direct mode, the actions of a command are sent, one after another,
  before the next command starts. Each waits until the previous one is included
  in a block. The first to revert stops the script; the ones before stay sent.
- **S12** In collecting mode, actions are added to the block that collects them,
  and nothing is sent until it ends.
- **S13** Every action is sent once.
- **S14** After a collecting or smart block holds an action, a known read in it
  is refused: it could not show what that action does. The arguments of the
  first command with an action may still read. A value read earlier may be used.
- **S15** An empty batch sends nothing. A batch in a batch is refused. All calls
  of a batch come from one account on one chain.

### 4.5 One block for all known reads

- **W1** Known reads on a chain happen in a **window**. It opens at the first
  known read after the script starts, or after the previous window closed. Its
  block is the chain's latest at that moment, and not older than the block of
  the script's last transaction there. (new)
- **W2** Every known read in the window asks for that block, by its hash. (new)
- **W3** A window closes when an action is sent on its chain, when the script
  waits for time to pass, and when a fork's state is changed by a command. (new)
- **W4** So the known reads made for one transaction come from one block. A
  value kept in a variable from before an earlier transaction is older, on
  purpose: "the balance before". (new) (call 7)
- **W5** Withdrawn on 2027-01-02: the preview does not show those blocks. Nobody
  could decide anything with them.
- **W6** If the chain can no longer answer for the window's block, or the block
  is no longer part of the chain, the read is refused. It is never answered from
  another block without notice. (new) (call 8)
- **W7** What does not come from a chain's state (a web page, a price service)
  has no block. The preview may say so; this document does not.

```evml
set $c 0x2222222222222222222222222222222222222222
set $before @num($c::{total()(uint256)})
set $rate @num($c::{rate()(uint256)})
exec $c "sync(uint256)" @num($before * $rate)
set $after @num($c::{total()(uint256)})
exec $c "report(uint256)" @num($after - $before)
```

`$before` and `$rate` share one block. `$after` comes from a later window, so
the last transaction shows two blocks.

### 4.6 Control flow

- **S16** `if e A B` evaluates `e` once and runs one block.
- **S17** `loop $x of e` needs a List, evaluated once.
- **S18** `loop until e` evaluates `e` before each pass and stops when it is
  true.
- **S19** `loop break` and `loop continue` act on the innermost loop of the same
  body. In the body of a definition, outside a loop of that body, they are an
  error, also when the definition is called from a loop.
- **S19a** Neither `loop break` nor `loop continue` leaves a block that collects,
  such as a `batch`: that is an error, since the block would end half made.
  (call 22)
- **S20** `def return` ends the body of the command it is in.
- **S21** `exit` ends the script, and that is not a failure. It is refused in a
  collecting or smart block.
- **S22** `switch` changes the chain, the wallet account (`--as`), or both: for
  its block, or without one until the end of the block it is in. Leaving a block
  restores both, except by `exit`. It is refused in a collecting or smart block.
  Outside a simulation, `--as` accepts only the connected account. `@sender` is
  the account whose calls a block makes, such as a Safe, and otherwise `@me`.
- **S23** The body of a definition is run when it is called. It sees its own
  parameters and variables, and the variables of the script as they are at that
  moment. It does not see the parameters, loop variables or live variables of
  whoever calls it: those are passed as arguments. (new) The bodies of a module
  see the module's definitions too, before the script's; the arguments of a call
  keep the names of the caller, also in `@module:name!`. (new)
- **S24** A parameter `$n!: type` accepts a known or a live value and is live in
  the body. A parameter `$n: type` accepts only a known one, in every definition,
  `def @name!` too. A definition given as a callback to an on-chain helper gets
  live items, so the parameters that receive them are marked. (new) (call 9)
- **S25** An option `[--o: type]` is `$o` in the body. (new) A parameter or option
  that was not given does not exist, so reading it is refused, even if the caller
  has a variable of that name. (new)
- **S26** The arguments of a call are all evaluated in the scope of the caller,
  and then the parameters are bound together. (new) A live argument is read
  once, there, as `set` does (M4). (new) Today each parameter is
  already visible to the next argument, so this prints `1` instead of `10`:

  ```evml
  set $x 10
  def @second "$x: number $y: number -> number" $y
  print @second(1 $x)
  ```

- **S27** The arguments and the result of a definition have the types its
  signature declares, by the rules for declared commands. (new) Today
  `@id(hello)` accepts text for a `number`. In a signature written as a list, a
  type that is not of the language, of the EVM or of a loaded module is rejected.
- **S27a** One that declares an EVM type, such as `uint256`, takes what a call to a
  contract takes (V18), lists and tuples included. A known number is cut (V19), and
  one written with decimals is rejected (V20), also in `def @f "uint256" 2.5`. A
  live integer whose type may hold more than the declared one is checked when it
  is read, and reverts if it does not fit; so is each integer of a live list or
  tuple, or it is refused when the script is read. A live value of another kind,
  such as a number for an `address`, is refused. `number` is exact, with decimals and
  sign. (new)
- **S28** A signature is read whole. Text in it that is not a parameter, and two
  parameters or options of the same name, are rejected. (new)
- **S29** A parameter `@f` receives a helper with the arguments already written
  on it. Calling `@f(x)` puts `x` before those.
- **S30** A **default**, `n: number = 10`, is the value of a parameter or an option
  that was not given. It is evaluated at each call that needs it, before the
  parameters are bound, with the names of the definition: the variables of the
  script and the definitions of its module, and no parameter. It is of the
  declared type (S27), known, and not live. (new)
- **S31** `def @x!` also gives `@x`: the same definition without its `!`, in the
  signature and in the body, evaluated as any other (S24). It comes last: a
  `def @x`, an imported `@x` and a helper of `std` called `@x` are found before it,
  wherever they are written. In a definition of a module, the `@x!` of that module
  comes before what the script defines and imports. `@x` is rejected if a helper `@y!` of the body has no
  `@y`, or has one that means something else, such as a state that is a number on
  chain and a name off it. It means something else when both can succeed with a
  different answer, not when one fails where the other says that there is nothing.
  (new)

```evml
def @double! [x!: number] number @calc!($x! * 2)
print @double(21)
```

- **S32** `n: uint256 of $token` says of which token a number is an amount: an
  address or a read, with the parameters and options of the definition in scope. It
  is only for those who show the call. It changes nothing that is sent, and what
  goes wrong with it does not stop the script. Only one number can have it. (new)
- **S33** A word before a parameter, `to who: address`, is part of the call: it is
  written there, `pay 5 to $you`, without quotes. It is the same as a parameter
  `to: keyword`, which takes no other word. It is no name of the body. Only commands
  have them, and only before a parameter without a default. (new)

### 4.7 Smart batches

A smart block is prepared into a **plan**, and the plan is executed on chain in
one transaction.

- **M1** A plan is a list of steps. A step is a condition, then either a call
  whose target, value and arguments may be live, or the assignment of a live
  variable, or a check.
- **M2** Executing a plan goes through its steps in order. A step whose condition
  is false is skipped whole: none of its reads happen.
- **M3** The live expressions of a step are read when the step is reached, after
  everything the earlier steps did and before its own call.
- **M4** `set $x! e` reads `e` once, when it is reached. Later uses of `$x!` give
  that value, whatever has changed since.
- **M5** A return capture assigns what the call returned. For a command that
  makes several calls, the declaration says which one. All the outputs of that
  call have a fixed size: no `string`, `bytes` or `T[]`.
- **M6** If a step reverts, a check fails, or a live read fails, the whole
  transaction reverts, and no step has had any effect.
- **M7** `if` with a live condition reads it once and gives the steps of each
  block that condition, or its opposite, joined with the condition around it.
- **M8** `loop $x! of` a live list reads the list once. `loop until` a live
  condition reads it before each pass. Both have a limit, `--max-iterations`
  (32, at most 256). A list longer than the limit, or a condition still false
  after it, reverts. A list whose type fixes its length is written out in full
  and has the limit of L3 instead. (new: the `!` on `$x!`)
- **M9** `loop break` and `loop continue` in a live branch skip the remaining
  steps of the loop or of the pass.
- **M9a** `def return` in a live branch of its definition is rejected: what
  follows it is written in the other block. A live branch around the call does
  not count, since the return ends only the definition. (new)
- **M10** In a live branch, a command that does something while preparing other
  than making steps is refused, and so is a return capture.
- **M10a** A step cannot set gas, fees or a nonce, create a contract, come from
  another account or chain, or be a delegatecall with a live target. The live
  data of a step is written with `@abi.encodeCall!`, so the function it calls is
  known. Anything else is refused while preparing.
- **M11** Live values have ABI types: what the call or helper returns, or what a
  parameter declares. A known value given to a live variable gets one from its
  kind: `uint256`, or `int256` when negative or signed; `bool`; `address`;
  `string`; `bytes32` for 32 Bytes and `bytes` for any others. The two sides of
  `@ifElse!` and `@orElse!` have the same type, so a signed and an unsigned
  number are refused together, except that a known one is converted to the type
  of the other if it fits. (new) A live list keeps
  a type per item. As an array argument, each item is converted to the array's
  type by V18.
- **M12** Live arithmetic is that of `@calc`. Live comparisons follow V8 to V11,
  where a kind comes from the ABI type. What V13 refuses, reverts. The two sides
  of `and` and `or` are both read.
- **M13** An on-chain helper that does not exist, or a type the implementation
  cannot carry between steps, is refused while preparing. An implementation says
  so and never falls back to a known value. The result of a test is then
  `unsupported`, which is not a disagreement (K3).

### 4.8 Assertions

- **A1** `assert [a op b]` compares with `==`, `!=`, `<`, `<=`, `>` or `>=`. The brackets
  take what `@bool` takes, without inner parentheses: comparisons joined with
  `and`, `or`, `xor` and `not`. To the grammar they are a list.
  `assert a` alone needs a Boolean. `assert a op b`, without brackets, is
  accepted with a warning. `@near(a b d)` holds when two numbers differ by at
  most `d`, and replaces `assert a ~= b --delta d`, accepted in the same way.
- **A1b** In the brackets, values and operators take turns: the place of a word
  says what it is, not its quotes, so `[== == "=="]` holds. `not` is the operator
  wherever what follows it reads as a condition. A list in them is a list:
  `[[1 == 1] == [1 == 1]]` compares two lists of three.
- **A1a** A live side in token units is compared in base units, so a known bound
  is scaled first. If decimals remain, `>=` and `<` round the bound up, `>` and
  `<=` round it down, and the others are refused: the meaning never changes.
  The `d` of `@near!` is a whole number of base units, not negative.
- **A1c** `--because "<reason>"` says why the condition must hold. When it does
  not, the error is the condition and the reason: `1 > 2, because …`. The call
  on-chain carries the reason alone. A text after the condition, without the
  option, is accepted with a warning, and is then the whole error.
- **A2** A condition with no live side is decided while preparing: it holds, or
  the script stops there. One with a live side whose known part already decides
  it, such as `[true or $c::!{ok()(bool)}]`, may be refused: it would check
  nothing on chain. `assert a` alone follows the same rule.
- **A3** The live sides are read when the assertion executes. The known sides
  were fixed while preparing, by W1.
- **A4** Alone, an assertion is checked against the newest block, sends no
  transaction, and stops the script if it does not hold. In a batch, smart or
  not, it is a step of the transaction, which reverts if it does not hold.
- **A5** So `assert` is also how a script guards a value it read earlier, and
  there is no other command for it. Before a transaction it stops the script
  before anything is signed. Inside a batch or a proposal it is checked again
  when that executes, which may be days later.

### 4.9 What comes from outside

- **H1** Preparing does no input or output itself. When it needs something it
  stops with a **request**, and goes on with the answer:

  | Request | Answer |
  |---|---|
  | `block chain` | number, hash, time |
  | `read chain block to data` | bytes, or a revert with its data |
  | `abi chain address` | functions, events and errors, or none |
  | `helper name values`, with context | a value, a refusal, or values for which it first needs the result of a helper it was given |
  | `command name values`, with context | actions, or a refusal |
  | `sender command name values`, with context | the account that makes the calls of its block, and the chain when it is another |
  | `send action` | hashes, success or revert data, logs |
  | `check assertion` | holds, or revert data |
  | `file address` | the text of a module file |
  | `enter command name values`, `leave` | for a command whose block runs apart, such as `sim:fork`: the chain and account it runs with |

- **H1a** The context is the chain, the window's block, `@me`, `@sender`
  and the settings of the script (S9).
  Whatever a declared helper or command reads from a chain, it reads from that
  block. So `@token:balance(...)` and the same `::` call on the next line agree.
  One that cannot declares that it reads outside the window, and the preview
  names it. (new) (call 16)
- **H2** Given the same script and answers, every implementation makes the same
  requests that matter, in the same order: `send`, `check`, `command`, and
  prints. `block`, `read`, `abi`, `helper` and `file` may be made in any order,
  together, or once for several uses **in the same window**.
- **H3** A declared command or helper states: its arguments and options with
  their types; which numbers must be whole; which accept live values; whether it reads a chain while
  preparing; its declared refusals; whether it accepts `( )` or `!( )`, and
  whether that block collects; which call a return capture reads.
- **H4** Declarations come as a data file, not as code: one text file per module,
  written out from the TypeScript definitions, `std` included. It is kept with
  the test cases, and is the only thing an implementation needs to know about a
  module. (call 17)
- **H5** `print` gives its values, not a text. A host that shows them writes them
  one after another with nothing between, a Number by V7, and a List as it likes.
  `--headers` gives one name per column, and the values are then the columns, or
  one List of them.
- **H6** The options of `exec` are `value` (which may be live), `gas`, `nonce`,
  `max-fee-per-gas`, `max-priority-fee-per-gas`, and `from`, which is deprecated
  for `switch --as`.

### 4.10 Captures

- **C1** A line fails either **before sending** (a refusal) or **by reverting**.
  `!>` and `?!>` look at the first; `-!>` and `-?!>` at the second.
- **C2** `!>` and `-!>` require the failure: without it, the line fails. The
  forms with `?` accept both outcomes. A line that was required to revert and did
  not has already been sent.
- **C3** An error arrow with a name matches that error only. For a refusal it is
  one that the command or a helper of the line declares. For a revert it is the
  error's signature, or its name in the ABI of the contract called, or `Error` or
  `Panic`. For a refusal, a name with several
  signatures needs its types. For a revert it does not: the data says which of
  them it is. Without a name it
  matches any failure of its moment. A wallet or network that fails is not a
  revert, and is not captured.
- **C4** Errors in the script itself (a missing variable, a wrong type in the
  text, an unknown name) and undeclared failures of helpers cannot be captured.
- **C5** Several error captures on one line are alternatives. If one matches, the
  line has not failed. If none does, the failure goes on and no variable changes.
- **C6** `$flag` after an error arrow becomes true if that capture matched, false
  if it did not or the line succeeded. `[...]` takes the arguments of the error;
  without a name, one Text with the reason.
- **C7** A refused line that is captured produces no actions. A line that
  reverted keeps what it sent before.
- **C8** An event capture reads the logs of the line's transactions, in order. It
  takes the occurrence `#N`, from the first, among those that match its name,
  types and emitter. If there is none, the script fails. It also fails if `#N`
  cannot be counted for certain, because an earlier log is of unknown type. An
  indexed `string`, `bytes`, list or tuple gives its hash, as 32 Bytes.
- **C9** `-> $h` is the hash of the line's last transaction, and `-*> $h` the
  list of all of them.
- **C10** Captured values keep their kind: a `uint256` is a Number. (new)
  (call 10)
- **C11** Where captures are allowed:

  | | direct | in a collecting block | in a smart block |
  |---|---|---|---|
  | return `> ...` | no | no | yes, outside live branches |
  | event | yes | no | no |
  | refusal | yes | yes | yes |
  | revert | yes | no | no |
  | transactions | yes | no | no |

  A return capture reads one call, so the call of a definition has none.
  Error captures are not allowed on `if`, `loop`, `switch` with a block, or the
  call of a definition. Transaction captures and error captures do not go
  together, and neither do `!>` and `-!>`. An event capture does not go with a
  revert capture or with `!>`. (new) Today, with an event and `-!>` on one line,
  the required revert is not checked when the event is there. An event capture in a collecting
  block belongs on the command of the block. (call 11)
- **C12** When a refusal is captured in a smart block, everything the line had
  added to the plan is removed.

### 4.11 Limits

- **L1** An implementation may stop with **out of limits**. That is a third
  outcome, neither success nor a failure of the script, and cannot be captured.
- **L2** It must accept at least: 64 levels of nesting, 1 MB of script, 10,000
  passes of a known loop, 256 of a live one, and integers of 4096 bits. (call 12)
- **L3** More than 10,000 passes of a known loop is refused everywhere, also of
  `loop $x of`. (new)

---

## 5. From the full language to the core

- **X1 Names.** An unqualified command or helper is, in order: a definition of
  the script, a name imported by `load`, a name of `std`. A qualified one,
  `module:name` or `@module:name`, needs the module loaded. A block such as a
  Safe's or a DAO's adds no names. A name that is not found is rejected before the script runs. (call 13)
- **X2 Load.** `load m` makes `m:` available.
  `load m [a b>c @d>@e]` also imports `a`, `b` as `c`, and `@d` as `@e`.
  `--from "ipfs://..."` takes the module from a file of definitions, and only
  then may it be renamed: `load m>n --from ...` makes it `n:`. The address of `--from` is written in the
  script, never computed: the files are part of it, so they are read, and
  checked with it, before anything runs. (new)
- **X3 Definitions.** `def name "signature" ( )`, `def @name "signature" expr`,
  `def @name! "signature" expr`, and `def module name ( )`, which groups others.
  A definition is visible after its line. Two of the same name in one place, or
  one that takes an imported name, is rejected.
- **X4 Signature.** Parameters in order, separated by spaces: `$a: type`
  required, `[$a: type]` optional, `...$a: type` the rest and last, `$a` of any
  type, `@f` a helper by name, `[--o: type]` an option, and `-> type` the result.
  A `!` may follow the name of a `$` parameter (S24). The same as a list (G30) is
  `[a: type  b: type = 1  ...c: type  f: helper  --o: type = 2] type`: names have
  no `$`, every parameter has a type, `helper` is `@f`, and one may be left out
  when it has a default, which an option always has. Both forms mean the same,
  and in a list every type is checked, `number` and `address` too (S27). (new)
- **X5 Arguments.** Named arguments fill the parameters of their name, and the
  others fill the rest in order. A missing required argument, one too many, an
  unknown option or a wrong connector word is rejected, whatever the command
  declares and before any argument is evaluated. (new) In a helper, positional
  arguments come before named ones, and none is given twice.
- **X6** Each command of `std` that is language and not library becomes a core
  command:

  | Written | Core |
  |---|---|
  | `set p e` | `set` |
  | `if e (A) (B)` | `if`, with an empty B when absent |
  | `loop $x of e (B)` | `each` |
  | `loop until e (B)` | `until` |
  | `loop break`, `loop continue` | `break`, `continue` |
  | `def return`, `exit` | `return`, `exit` |
  | a call of a definition | `enter`, with one `set` per parameter in its scope |
  | `exec to signature args` | `call` |
  | `batch (B)`, `batch !(B)` | `batch`, `smart` |
  | `switch ...` | `switch` |
  | `assert ...`, `print ...` | `assert`, `print` |
  | anything else | `do`, with its declaration |

- **X6a** After the first block of `if`, `else (B)` gives the second block, and
  `else if e (B) ...` is the same as `else` with a block that holds only
  `if e (B) ...`. Two blocks without a word between them mean `else` too, and a
  tool should suggest the word. An `else` that starts a line is an error that says
  where it goes. (new)
- **X7** The other commands of `std` (`send`, `sign`, `wait`) and its helpers,
  except `@num`, `@bool`, `@calc` and its two roundings, `@ifElse`, `@orElse`, `@me` and
  `@sender`, are declared ones.
- **X8** A record becomes the list of its pairs, `SYM:` in an event capture
  becomes `@token(SYM):`, and a lens becomes the path to the position it keeps. After
  `...`, positions count from the end.
- **X9 Checks.** The rules of section 3, V20, S6, X1, X3, X5, C11 and the use of `break`,
  `continue` and `return` are checked on the whole script, all branches included,
  before anything is prepared. A script that breaks one is rejected. A variable
  that no line assigns is not among them: it is refused when it is read, so a
  branch that does not run may mention it. T15 and T16
  say what is left for the moment of a call.

---

## 6. What changes from today

For the TypeScript implementation. "Warn" means the old form keeps its meaning
for one minor release, with a warning that says what to write.

| | Rule | Today | From now on | How |
|---|---|---|---|---|
| D1 | T5, T9 | `set $x @balance!(...)`, `> $x` | `$x!` | warn |
| D2 | T4 | `$x` and `$x!` are two variables | one name | rejected at once |
| D3 | M8, S24 | live loop variable and parameter unmarked | `$x!` | warn |
| D4 | T10 | a live variable ends with the innermost block | with the `!( )` | at once; accepts more |
| D5 | T13 | assigning an outer name in a live branch is lost | rejected | at once; it hid a mistake |
| D6 | S6 | a `set` hidden by a loop variable or parameter | rejected | at once; it hid a mistake |
| D7 | W1 to W6 | each read asks for the latest block | one block per window | at once |
| D8 | C10 | captured values become text | keep their kind | at once; see below |
| D9 | G14 | `set $x [1 _]` keeps an empty item | rejected | at once |
| D10 | G21 | `0x123` is accepted | rejected | at once |
| D11 | G8 | the first of two equal options wins, silently | rejected | at once |
| D12 | S25 | an option of a definition cannot be read | it is `$o` | at once |
| D13 | G29 | an overloaded name is chosen by the types of the arguments | by their number, or refused | at once |
| D14 | L3 | `loop $x of` has no limit | 10,000 passes | at once |
| D15 | H1a | each helper reads the latest block | the window's block | with D7 |
| D16 | X9 | some mistakes appear only when a line runs | before anything is sent | at once |
| D17 | V18a | `exec c "f(uint256)" 1 2` sends `f(1)`; tuples too | rejected or refused | at once |
| D18 | X5 | an option is ignored by commands and definitions that have none | rejected | at once |
| D19 | C11 | an event capture hides a required revert | rejected | at once |
| D20 | S26, S25 | a parameter is visible to later arguments, and an outer variable stands in for a missing one | caller's scope | warn, then change; in a signature written as a list, at once |
| D21 | S27, S28 | types and stray text of a definition's signature are not checked | checked | warn, then reject; EVM types (S27a) at once |
| D22 | V12a | text that reads as an operator acts as one | a value | at once |
| D23 | V18b | inside a list or tuple, an address becomes a `uint256`, and text becomes `bytes` | refused, as outside one | at once |
| D24 | G1 | a heredoc cannot open on a `\r\n` line | it can | at once |
| D25 | V19 | decimals are dropped below one part in 100,000, and refused above | always truncated | with D26 |
| D26 | V20 | `123456.78` is sent as 123456 base units, `2.5` is refused | both rejected, from the text | at once |
| D27 | S23 | a definition reads the parameters and loop variables of its caller | an error | warn, then reject |
| D28 | G18 | `1e-3` and `1_000_000` are text | numbers | warn, then change |
| D29 | X6a | `) else (` and `) else if` are errors | accepted, and suggested | at once |
| D30 | G2, G4 | a tab, and a comment after `(` or inside a list, are errors | accepted | at once |
| D31 | G2a | invisible characters are accepted, also in names | rejected | at once |
| D32 | X1 | `@len!(...)` finds the on-chain helper of any loaded module | `@lang:len!(...)`, as `@lang:len(...)` | warn, then reject |
| D33 | G17, G27 | a lens may have several `$`, and `-!>` with nothing after it is a word | rejected | at once |
| D34 | G16a | `@name!::!{...}`, and `$x!` had no calls | `$x!::{...}`, `@name!::{...}` | rejected at once |
| D35 | G11 | `[a: 1]` is a list of two words | `[a:1]` | at once |
| D36 | G30, S30, X4 | a signature is a text, and what may be left out has no default | also a list, with defaults | at once |
| D37 | V22 | `@abi.decode` and `@abi.decodeCall` ignore what does not fit the types: the bytes before an address, the top of a `uint8` | refused | at once |
| D38 | S31 | `def @x!` gives only `@x!`, and `@x` is written again | gives both | at once |
| D39 | S27, S32, S33 | a type that does not exist is accepted, and `to: keyword` takes any word | both are errors; words and tokens are written in the signature | at once |

- **D11, D17 to D19, D23, D25 and D26** come first. They need nothing else from this document,
  and each closes a case where what is sent is not what was written. They are
  checked before the first action of the script is sent.
- **D25 without D26** would send 2 base units for `2.5`, so they go together.
- **D1 and D3** rewrite mechanically. The editor should offer it as a fix.
- **D8** can break a script that compares a captured number with text, such as
  `$n == "5"`. It repairs `$n > 0`, which is refused today.
- **D7** needs nodes that answer for a recent block by hash. A window lasts from
  one transaction to the next, so ordinary nodes suffice.
- **D15** is the largest piece of work: every module's reads must go through a
  client fixed to the window's block.

### 6.1 Versions

- **R1** The language has a version, a whole number. This document defines version
  1, the first. What came before it was never defined, and has no number. It goes up only when a script could be rejected or mean
  something else, and is not the version of a package.
- **R2** A new version never changes what a script means without saying so. A form
  whose meaning changes first gives a warning or an error for one minor release.
  D7 and D15 are the exception, once: a known read may be answered from a block
  that is slightly older. The release notes say so.
- **R3** A script does not say its version. A shared link carries the version its
  author's EVMcrispr had. One that is newer than the host's is not run. For an
  older one, the script runs by the rules of today, and the host points at each
  line whose meaning has changed since. A link without a version was
  written before version 1, and is treated as an older one.
- **R4** No implementation keeps old rules to run old scripts.

### 6.2 Considered, and left out

| Idea | Why not |
|---|---|
| A command that rechecks known values | `assert` does it (A5). |
| Variables that end with their block, or with a definition | What is set in one has to be readable after it, such as an address deployed in a fork (S5). |
| Never dropping decimals without `@floor` | A reviewer would need `@floor` explained. V19 and V20 took its place. |
| An error for any word that starts with a digit | `0.8.28`, `2025-01-01` and `1INCH` are such words (G18). |
| Refusing text as a contract's number | Only text that is exactly a whole number passes, so nothing is guessed. |
| A version line in the script | The link carries it (R3). |

---

## 7. How conformance is tested

- **K1** A case is one text file: the script, the answers from outside, and the
  expected result. It is named after the rule it tests, such as `T5-1.case`.
- **K2** The format is made of lines, so that a reader for it is a few lines in
  any language and needs no library.
- **K2a** The 81 cases of `docs/evml/conformance.json` are the first suite, and stay
  as the record of today. Each case whose result changes gets a second expected
  result, for version 1, and both are kept. They are:

  | Case | Because of |
  |---|---|
  | the parse of `print ... 0x1 1e-2 ... [$x _ [$y]]` | G21, G18, G14 |
  | the two valid `batch !(` with `> $x`, one parsed and one run | T9: a warning, then an error |
  | `set $x 1 --bogus 2` | X5 |
  | `send @me --value 1 --value 2` | G8 |
  | `exec @me "f(uint256)" 1 2` | V18a |
  | `exec @me "transfer(address,uint256)" @me 1000000.1` | V20 |
  | `-> Amount(uint256) [$amount] -!> $failed` | C11 |
  | `$amount == "42"` after an event capture | C10 |
  | `@second(1 $x)` | S26 |
  | `@id(hello)` | S27 |
  | `print<tab>1`, a syntax error | G2: accepted |
  | the case with `reads` | W2: a block's hash in place of `latest` |

- **K3** The result is `rejected`, `refused`, `reverted`, `unsupported`, `limits`
  or `done`,
  with the prints and the sends that came before it, in order. Error texts and
  positions are not compared. A rejection and a refusal give the number of the
  rule as their code, which stays the same whatever the message says or in which
  language. What the grammar does not read has the code `G`.

  ```
  === script
  set $c 0x2222222222222222222222222222222222222222
  set $n $c::{total()(uint256)}
  exec $c "f(uint256)" @num($n + 1)
  === answers
  block 1 = 100 0xaa..aa 1700000000
  read 1 100 0x2222222222222222222222222222222222222222 0x2ddbd13a = 0x00..05
  send 1 = ok 0xbb..bb 101
  === result
  send call 1 0x2222222222222222222222222222222222222222 0xb3de648b00..06 0
  done
  ```

  Shortened with `..` for reading. A real case writes all the digits.
- **K4** A plan is tested by executing it. The answers of a smart batch give what
  each live read returns at each step, and the result is the list of concrete
  calls, or a revert. So two implementations that encode plans differently can
  still be compared.
- **K5** Other sources of cases: at least one accepted and one refused script per
  rule, written by hand; every EVML example in the documentation, for the
  grammar; and generated scripts, run on both implementations.
- **K6** For the grammar, both implementations print the tree in one form,
  without positions, and the forms are compared.
- **K7** When the implementations differ, the rule decides. If no rule does, the
  owner decides, a rule is added, and then the code is corrected.

---

## 8. Choices made while writing

Any of them can be changed without touching the rest.

| | Rule | Choice |
|---|---|---|
| 1 | G8 | Writing an option twice is an error. |
| 2 | G14 | `_` is only for patterns. |
| 3 | G21 | Bytes with an odd number of digits are an error. |
| 4 | T6 | Taking apart a list with a live item needs `!` on every variable. |
| 5 | T13 | In a live branch, an outer variable cannot be assigned. |
| 6 | S6 | `set` cannot assign a name hidden by a loop variable or parameter. |
| 7 | W4 | Older values stay allowed. |
| 8 | W6 | A block that is gone stops the script instead of reading a newer one. |
| 9 | S24 | A definition marks which parameters may be live. |
| 10 | C10 | Captured numbers stay numbers. |
| 11 | C11 | An event capture in a collecting block is rejected. |
| 12 | L2 | The minimum limits. |
| 13 | X1 | Unknown names are found before the script starts. |
| 14 | G29 | A call by name picks the function by the number of arguments. |
| 15 | T14, T15 | Names are checked from the text, and a definition once, not per call. |
| 16 | H1a | Helpers and commands read the window's block too. |
| 17 | H4 | Declarations are exported from TypeScript to a data file. |
| 18 | V12a | Quoted text is never an operator. |
| 19 | V18b | Arguments are checked the same inside lists and tuples. |
| 20 | V21 | The check for written decimals follows variables, not calls of definitions. |
| 21 | V9a | Empty bytes are not zero. Found by comparing the two implementations, as TypeScript had it. |
| 22 | S19a | A loop is not left from inside a batch, as TypeScript had it. |
| 23 | V2a, V18 | Hexadecimal text can be given to a `string`, letter by letter as it is written. |

## 9. What is left to the builder

- Of the TypeScript change: how blocks are remembered along with values, where
  the preview shows them, and the wording of warnings.
- Of the reference: its internal shapes, how a stopped evaluation is resumed, and
  the exact spelling of the case format within K1 to K4. It is written in safe
  Rust with no dependencies, no `async`, no `dyn`, no panics and explicit limits,
  in a repository of its own, so that it can go to Rattle.
- Order: approval, then the TypeScript change, then the reference (grammar first,
  then checks, then preparing, then plans), then Rattle. Each gets its own plan.
