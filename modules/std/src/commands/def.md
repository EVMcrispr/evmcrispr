---
title: "def"
---

Define a user command, helper, on-chain helper (`def @name!`), or module (`def module <name> ( ...defs )`), or return early from a command body (`def return`).

Smart blocks: build-time inputs only. Definitions and signatures are build-time operations; command bodies expand inside smart blocks.

## Syntax

```evml
def <name> [params] [body]
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `name` | `command \| helper` | Build time |  |
| `[params]` | `string` | Build time | The signature: `[x: number  fee: number = 1] number` |
| `[body]` | `expression \| block` | Build time |  |

## Examples

```evml
# Constant helper - returns a fixed address
def @myAddr [] address 0x44fA8E6f47987339850636F88629646662444217
set $result @myAddr

# Helper with typed parameters
def @double [n: number] number @num($n * 2)
set $result @double(5)

# Boolean helper
def @isPositive [n: number] bool @bool($n > 0)
set $result @isPositive(5)

# Composition
def @twice [n: number] number @num($n * 2)
def @quadruple [n: number] number @twice(@twice($n))
set $result @quadruple(3)

# Inline module - a def of defs, used as if the module was loaded
def module math (
  def @double [n: number] number @num($n * 2)
)
set $result @math:double(21)

# Guard clause - def return exits the command body early
def maybe-print [n: number] (
  if @bool($n == 0) (
    def return
  )
  print $n
)
maybe-print 0
maybe-print 5
```

<!-- HAND-WRITTEN -->

## Syntax

```evml
# Define a constant helper
def @name [] type <value>

# Define a helper with parameters
def @name [param1: type  param2: type] returnType <expression>

# Define a command
def commandName [param1: type  param2: type] (
  ...
)

# Define an inline module (block may only contain defs)
def module moduleName (
  def @helperName [n: type] type <expression>
  def commandName [param: type] (
    ...
  )
)

# Return early from a command body
def return
```

## The signature

What is between the brackets are the parameters, each with its type, on one
line or several:

```evml
# Deposit into a vault.
def deposit [
  vault: address
  amount: uint256              # in base units
  --receiver: address = @me    # who gets the shares
] (
  exec $vault "deposit(uint256,address)" $amount $receiver
)

# A percentage of an amount.
def @share [amount: number  percent: number = 10] number @num($amount * $percent / 100)

deposit 0x44fA8E6f47987339850636F88629646662444217 100e6
print @share(200) @share(200 25) @share(200 percent: 50)
```

| Written | Means |
|---|---|
| `x: number` | a parameter, `$x` in the body |
| `x!: number` | one that accepts a live value, `$x!` in the body |
| `x: number = 1` | one that may be left out, and what it is then |
| `--o: number = 1` | an option of a command, `$o` in the body |
| `...xs: address` | all the remaining arguments, as a list |
| `to x: address` | the word `to` in the call, and then a parameter |
| `x: uint256 of $t` | an amount of the token `$t`, for showing it |
| `f: helper` | a helper, called `@f(...)` in the body |

- The type of the result of a helper follows the brackets. When it is left out,
  it is inferred from the body, except in a `def @name!`.
- `number` accepts any number, with decimals or not. An EVM type such as
  `uint256` or `address[]` accepts what a contract call with that type does:
  `-1` for a `uint256` is an error. `any` accepts everything. A type that does not
  exist is an error.
- A default is evaluated at each call that leaves its parameter out. It can use
  the variables of the script, and not the other parameters.

### Descriptions

The comment lines directly above a `def` describe it: the editor shows the first
one beside its suggestion, and all of them when you hover over its name. A
comment beside a parameter describes that parameter. Comments never change what a
script does. A blank line separates one that is not a description.

The first line is also the title of the box that a command shows while it runs. A
parameter named in it is shown with its value:

```evml
# Transfer the ownership of $contract to $newOwner.
def give [contract: address  newOwner: address  memo: string = none] (
  exec $contract "transferOwnership(address)" $newOwner
)

give 0x44fA8E6f47987339850636F88629646662444217 0x000000000000000000000000000000000000dEaD
```

The box says "Transfer the ownership of 0x44fA…4217 to 0x0000…dEaD". Below it are
the other values (`memo`), and each `exec` and `send` of the body as a step. Another
command in the body has its own box. The editor warns of a `$name` that is no parameter.

A helper in the title is replaced by its result. It is given the parameters, and sees
no variable of the script:

```evml
# @ifElse($approved ? Approve : Revoke) $operator for all of @token:symbol($token).
def set-operator [token: address  operator: address  approved: bool] (
  exec $token "setApprovalForAll(address,bool)" $operator $approved
)
```

The box says "Revoke 0x44fA…4217 for all of PUNK", and lists `token` and `approved`
below. A helper of a module is written with its full name, and the script does not need
to load the module. Only helpers that calculate or read the chain can be used, not
those that use the wallet or a web service. If one fails or takes more than three
seconds, the title shows the values it was given.

### Amounts of a token

`of` after the type of a number says which token it is an amount of, so the box shows
"100 USDC" in place of `100000000`. The token is another parameter, or a read:

```evml
# Transfer $amount to $recipient.
def pay [
  amount: uint256 of $token    # in base units
  token: address
  to recipient: address
] (
  exec $token "transfer(address,uint256)" $recipient $amount
)

# Deposit $assets into $vault.
def put [assets: uint256 of $vault::{asset()(address)}  vault: address] (
  exec $vault "deposit(uint256,address)" $assets @me
)

pay 100e6 0xDDAfbb505ad214D7b80b1f830fcCc89B60fb7A83 to 0x000000000000000000000000000000000000dEaD
```

It is only for showing: it changes nothing that is sent, and a token that cannot be
read does not stop the script. The amount stays in base units.

A parameter of type `chain` is shown by the name of the chain, "Base" for `8453`. In a
smart batch, a value that only the chain knows is shown by the name of its parameter:
"a new owner" for `$newOwner`.
`@orElse` says it in other words, when the name does not read well:

```evml
# Pay @orElse($to "an account").
def pay-one [to!: address  token: address] (
  exec $token "transfer(address,uint256)" $to! 1
)
```

### Words in the call

A word before a parameter, as in `to recipient: address`, is part of the call. It is
written there without quotes, and nothing else is accepted in its place. Only commands
have them.

### Between quotes

A signature can also be written as a text, `def @double "$n: number -> number"`.
It works as before, with `[$x: number]` for a parameter that may be left out,
without a default. The editor offers to write it as a list.

## Notes

- The body sees its own parameters and the variables of the script. What the caller has in a loop variable, a parameter or a live variable is passed as an argument
- What a command sets with `set` can be read by the rest of the script after the call
- Helpers defined inside blocks (e.g. `if`) are scoped to that block

## On-chain definitions (`def @name!`)

A name ending in `!` defines an ON-CHAIN helper: one that compiles into an
assertion instead of running when the script is built.

```evml
load lang

set $vault 0x44fA8E6f47987339850636F88629646662444217

def @ge100! [x!: number] bool @bool!($x! >= 100)
assert @lang:all!($vault::!{caps()(uint256[])} @ge100!)
```

This is the only way to write the predicate, transform or reducer that
`@all!`, `@any!`, `@filter!`, `@find!`, `@map!` and `@reduce!` apply. The
face takes the definition by NAME and supplies the arguments it declares.

Four things follow from a body that compiles rather than runs:

- **It gives `@name` too.** Off-chain, `@name` is the same definition without
  its `!`, so it is written once:

```evml
def @double! [x!: number] number @calc!($x! * 2)
print @double(21)   # 42
```

  A `def @name` of your own comes first, and so do an import and a helper of
  `std` with that name. `@name` is refused when the body uses a helper that means
  something else off-chain: `@governor:proposalState!` is a number, and
  `@governor:proposalState` is a name. Then define both.
- **It must be fully typed.** Return-type inference reads the body
  expecting helpers it can reason about off-chain, and an on-chain body is
  made of compile-only ones, so the signature has to say what inference
  otherwise would.
- **A parameter says whether it can be live.** `$x!` accepts a live value, and
  `$x` only a known one, such as a percentage that is fixed when you sign. A
  definition given to `@map!`, `@filter!` and the like gets live items, so its
  parameters are marked.
- **It is inlined, not called.** The body is compiled with the caller's
  argument expressions substituted for its parameters — which is why
  naming a parameter more than once is meaningful:

```evml
def @sq! [x!: number] number @calc!($x! * $x!)
```

  `$x!` appears twice, so the element is stamped at two places in one
  call rather than being read twice.

A call to a parameter that is live needs no other mark, `$target!::{…}`:

```evml
def @owner! [target!: address] address $target!::{owner()(address)}
assert [@owner!(0x44fA8E6f47987339850636F88629646662444217) == @me]
```

Two limits come from the same place. **Rest parameters** are refused,
because the calldata layout is fixed when the assertion is built and the
argument count has to be known then. **Recursion** is refused, directly or
mutually, because inlining a definition that reaches itself would never
terminate. Nesting is fine: `def @quad! [x!: number] number
@dbl!(@dbl!($x!))` calls `@dbl!` twice and neither call is recursive.

## Early return

Inside a command body, `def return` stops executing the body — typically as
a guard clause:

```evml
def approve-if-any [amount: number] (
  if @bool($amount == 0) (
    def return
  )
  print "approving" $amount
)
approve-if-any 0
```

Actions produced before the `def return` still execute. `return` and
`module` are reserved def names. A `def return` also exits from inside a
loop within the body; use [`loop break`](loop.md) to leave only the loop,
or [`exit`](exit.md) to stop the whole script.

In a smart batch it cannot depend on a condition decided on-chain: write what
follows it in the other block of the `if` instead.

## Modules

`def module <name> ( ...defs )` groups defs into an inline module — using it
is exactly like loading a module: its defs are available qualified as
`name:cmd` and `@name:helper`, and never leak unqualified into the script.
Inside the block, sibling defs resolve unqualified (shadowing same-named
caller defs). Module defs run isolated: their `set` bindings are scope-local
and they cannot read or write `$mod:key` config variables. On-chain
definitions work the same way, as `@name:helper!`. `module` is a
reserved def name — nested module definitions are not allowed.

Module names shadow registered-but-unloaded modules (the editor warns, but
the script still runs — so a name you pick today keeps working even if a
future built-in module takes it). Only `std` is reserved, and defining a
name that is actually loaded in the script is an error.

A file containing exactly one `def module` command can be published to IPFS
and loaded remotely — see [load](load.md#external-evml-modules---from).

## See Also

- [set](set.md) — assign values to variables
- [loop](loop.md) — `loop break` / `loop continue`
- [exit](exit.md) — stop the whole script

## Definitions given to `@map!` and the like

Generic collection callbacks validate the EVM types of a signature against their direct ABI call. They must
return one ABI value; use a single tuple return for a dynamic struct.
