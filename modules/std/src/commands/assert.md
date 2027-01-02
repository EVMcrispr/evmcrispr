---
title: "assert"
---

Check a condition, written in brackets: `assert [$a == $b]`. It is known now or read on-chain.

Supports runtime fields inside smart blocks. Use explicit `@helper!` expressions or captured outputs; other fields are evaluated at build time.

## Syntax

```evml
assert <call> [operator] [expected] [message] [...extra]
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `call` | `expression` | Runtime in smart blocks | The condition, in brackets: `[$a == $b]`, with `==`, `!=`, `>`, `<`, `>=`, `<=`, `and`, `or`, `xor` and `not`. Or a boolean by itself |
| `[operator]` | `string` | Build time | Without brackets, the comparison operator. After a condition, its message, now `--because` |
| `[expected]` | `expression` | Runtime in smart blocks | Without brackets, the other side of the comparison |
| `[message]` | `string` | Build time | Without brackets, the message when it fails, now `--because` |
| `[...extra]` | `any` | Build time | (invalid) trailing tokens — infix expressions must be wrapped in @calc!/@bool! |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--because` | `string` | Build time | Why it must hold, said after the condition when it does not |
| `--delta` | `expression` | Runtime in smart blocks | With `~=`, without brackets: now `assert @near!($a $b <delta>)` |

<!-- HAND-WRITTEN -->

## Examples

Equality checks every level of a list. A known comparison runs immediately
and creates no transaction. A list can include live reads. Compare a
whole array returned by a contract with a list of the expected length.
The list can go on either side of `==` or `!=`. For example, if
`$pool` exposes a `values()` view, use
`assert [$pool::!{values()(uint256[])} == [3 5]]`. You can also compare
the results of two views directly, for example
`assert [$old::!{values()(int256[])} == $new::!{values()(uint256[])}]`.
Both views must return the same values in the same order.
Fixed and dynamic lengths can differ in the declarations at any depth.
For example, `assert [$old::!{rows()(uint256[2][])} == $new::!{rows()(uint256[][])}]`
passes when both views return the same rows and each row has two elements.

```evml
assert [[1 [2 3]] == [1 [2 3]]]
assert [[1 [2 3]] != [1 [3 2]]] --because "the order of a list counts"
```

```evml
load lang
load token

# Compare a view return against a value: a ::! read is fetched when the
# assertion is judged, and carries its signature inline
assert [@token(WETH)::!{balanceOf(address)(uint256) @me} >= @token:amount(WETH 10)] --because "the payment takes 10 WETH"

# int256 returns compare signed
set $oracle 0x0102030405060708090a0b0c0d0e0f1011121314
assert [$oracle::!{drift()(int256)} <= -5] --because "above it there is nothing to correct"

# Check a whole tuple, or several outputs in their declared order
set $vault 0x44fA8E6f47987339850636F88629646662444216
assert [$vault::!{row()((int8,string,uint256[]))} == [5 "ok" [1 2]]]
assert [$vault::!{pair()(int256,uint256)} == [-1 5]]

# Select a tuple element with a destructure lens ($ marks the element)
set $pool 0x44fA8E6f47987339850636F88629646662444217
assert [$pool::!{getReserves()(uint112,uint112,uint32)}[_ $ _] >= 1000] --because "a swap in a small pool moves the price"

# A nested lens navigates the return: each level steps into an array
# (element by position, bounds-checked against the live length on-chain)
# or a struct (field by position) — to any depth
set $safe 0xc0dbDcA66a0636236fAbe1B3C16B1bD4C84bB1E2
assert [$safe::!{getOwners()(address[])}[[_ $]] == @me] --because "the second owner signs next"
assert [$safe::!{proposals()((address,uint256,bool)[])}[[_ [_ _ $]]] == true]
assert [@lang:len!($safe::!{matrix()(address[][])}[[$]]) >= 3]

# Approximate comparison with an allowed delta
assert @near!($oracle::!{price()(uint256)} 2000e8 50e8) --because "a price this far from 2000 is a mistake"

# Bare boolean assertion (asserts the return is true)
set $gov 0xc0dbDcA66a0636236fAbe1B3C16B1bD4C84bB1E1
assert $gov::!{paused()(bool)}

# Chain calls: every hop but the last must return an address —
# or select one from a multi-value return with a destructure lens
assert [$pool::!{token()(address)}::!{symbol()(string)} == "WETH"]
assert [$pool::!{poolInfo()(uint112,uint112,address)}[_ _ $]::!{symbol()(string)} == "WETH"]

# On-chain composition: ! helpers evaluate at assertion time via the
# core read primitive splicing operands into Operations calls
assert [@calc!(@balance!(ETH @me) + @token(WETH)::!{balanceOf(address)(uint256) @me}) > @token(WETH)::!{balanceOf(address)(uint256) @ens(evmcrispr.eth)}]
assert [$gov::!{quorum()(uint256)} > 0 or $gov::!{paused()(bool)} == false]
assert [@lang:len!($gov::!{voters()(address[])}) >= 3] --because "a vote takes at least three voters"
assert [@lang:str.split!($pool::!{name()(string)} " " 1) == "LP"]

# Nested live calls as arguments: inner calls resolve at assertion time and
# splice into the enclosing call's calldata (any nesting depth)
set $a 0x0102030405060708090a0b0c0d0e0f1011121315
set $b 0x0102030405060708090a0b0c0d0e0f1011121316
set $c 0x0102030405060708090a0b0c0d0e0f1011121317
set $d 0x0102030405060708090a0b0c0d0e0f1011121318
assert [$a::!{a(address)(uint256,uint256[]) $b::!{b(uint256,uint256)(address) $c::!{c(address)(uint256) @me} $d::!{d()(uint256)}}}[_ [$]] == 7]

# A lens on a nested call argument selects the value to splice — including
# dynamic values (arrays) navigated at runtime
assert [$a::!{a(address[])(uint256) $b::!{b()(address,address[][])}[_ [_ $]]} == 5]
```

## Notes

- Each side of the comparison is either **live** (a `::!` read hop or a
  `!`-suffixed on-chain helper — read at assertion time) or a **build-time
  constant** (literals, `$vars`, and every ordinary helper such as
  `@token:balance`, which is frozen into calldata when the script builds).
- A plain `::{…}` call is a build-time read and is refused inside an
  assertion, at any depth: `assert [$c::{…} == 1]` is an error, and so is
  `@len!($c::{…})`. The `!` is what says the value is fetched when the
  assertion is judged rather than frozen when the script builds; to compare
  against a value read at build time, `set` it to a variable first.
- The command compiles to the ERC-8211 judge: the live expression becomes an
  `InputParam` (a staticcall, balance read, or nested core/operator
  expression) validated by inline constraints (`EQ`/`GTE`/`LTE`/`IN`) via
  `assertParam`. Comparisons the constraints can't express directly (`!=`,
  signed and two-live-side comparisons) route through the core's `read`
  splicing the operands into an Operations comparison, judged `EQ 1`.
- The brackets hold one comparison, or several joined with `and`, `or`, `xor`
  and prefix `not`. Group with `@bool(…)` or `@bool!(…)`, and write arithmetic
  in `@calc!(…)` or `@num(…)`. Constant subtrees fold at build time. Two
  `assert` lines are better than one with `and`: the error says which failed.
- Values and operators take turns in the brackets, so the place of a word says
  what it is, not its quotes: `[1 "==" 1]` is `[1 == 1]`, and `[$op == "=="]`
  compares a variable with a text. A list inside the brackets is always a list:
  `[[< >] == [< >]]` compares two. Put a space on both sides of an operator.
- What is known while the script is prepared is checked at once and sends
  nothing: `assert [$a > 1]`.
- `--because` says why the condition must hold, not what went wrong: the error
  already has the condition, as in
  `Assertion failed: 1 > 2, because the payment takes 2`. Inside a batch the
  call carries the reason alone, which is what an explorer shows.
- `assert $a == $b`, without brackets, and a message without `--because` still
  work, with a warning.
- Operations map by return type: `uint`/`int` support `== != > < >= <=`;
  `address`/`bool`/`bytes32`/`string`/`bytes` support `== !=`. Bool `!=`
  folds into the `EQ 0`/`EQ 1` constraint bound.
- Signed and unsigned integers compare by value. For example, a live
  `uint256` always exceeds `-1`, even when its bits match the encoding
  of signed `-1`. The assertion still checks that the read succeeds.
- `@near!(a b delta)` holds when two numbers differ by at most `delta`. A
  constant must fit the live side's range. For two live numbers the assertion
  compares their absolute difference with the delta. `a ~= b --delta d`, the
  older form, still works, with a warning.
- `<head>::!{sig(argTypes)(returnTypes) args}` constructs a whole call at
  assertion time via the core's `read`: the head may be any expression (an
  earlier `::!` hop, an on-chain helper, a computed word — e.g.
  `@bytes!($reg::!{packedPool()(uint256)} ">>" 96)::!{fee()(uint24)}`), and
  the arguments splice like nested live calls. The head must still resolve
  to a clean address word on-chain, and the inline ABI form is mandatory:
  a `::!` hop has no composition-time address to fetch an ABI from.
- A `!` is on one side of the `::`. After a name that already ends in `!`,
  that one is enough: `$owner!::{…}` in a smart batch or a definition, and
  `@name!::{…}`. What is read from a live address is live. Anything else
  takes `::!{…}`: `$vault::!{…}`, `@name!(…)::!{…}`, and every later hop of a
  chain.
- Nested live calls as call arguments compile to the core's `read`
  primitive: the enclosing call becomes an on-chain-constructed operand
  whose calldata segments (literal spans + live values) the judge
  concatenates at assertion time, so the judged value always flows through
  a plain `assertParam`. Word-typed arguments (uint, int, address, bool,
  bytes32) splice anywhere at any nesting depth. Dynamic-typed arguments
  (array/string/bytes selected by a lens) splice too, up to four per call:
  their envelopes go at the end and each offset after the first is
  computed on-chain from the earlier payloads' lengths. Four is a hard
  limit because each live value is re-resolved by every offset that
  follows it, so the cost grows with the square.
- Inside a `batch`, a failed live assertion reverts the whole transaction.
  Standalone checks that support `eth_call` run without consuming a nonce,
  including on simulation forks. Before running these checks or sending a
  regular batch containing them, the runtime checks for code at the core
  address. A call to an empty address would otherwise appear to pass.
- The two contracts an assertion is built against — the ERC-8211 core that
  judges and the Operations periphery that computes — sit at deterministic
  CREATE2 addresses, identical on every chain, so there is nothing to
  configure. A fork that wants different code there installs it at those
  addresses, which keeps the compiled calldata unchanged.

## See Also

- `@calc!`, `@bool!`
- `@balance!`, `@len!`, `@str.split!`
