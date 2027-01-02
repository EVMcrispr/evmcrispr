# EVML execution and EVM semantics

Part of the [language specification](README.md). The distinguishing question
for each expression is **when does it read state?** A script can read a
balance while building a transaction, check it after an earlier call inside
the same transaction, or inspect a log after the transaction completes.
These observations can differ.

| Form | Evaluation point | Result |
| --- | --- | --- |
| `@get(…)`, `$c::{f()(uint256)}` | While interpreting the command | Concrete decoded value |
| `$c::!{f()(uint256)}`, `@balance!(…)` | When the compiled operand is resolved | Typed live read |
| `set $x <live value>` in a smart block | At the assignment step | Snapshot usable later in that plan |
| `exec … -> [$x]` | When that smart call returns | Typed output reference |
| `exec … -> Event [$x]`, `$> $tx` | After dispatch and receipt collection | User binding for later script commands |

## 1. Run protocol

The host supplies the module registry, chain clients, account context,
optional action dispatcher, cancellation and output sinks. Keep a separate
channel for execution progress. An output message is emitted by `print`.
A status message, transaction hash or approval prompt must not be added to
script output merely because it was displayed to the user.

1. Parse the entire source. On any syntax error, stop before command one.
   Static analysis may separately report unresolved names, schema errors,
   unsupported captures and deprecations. The low-level interpreter does
   not require a successful editor analysis pass.
2. For each command, resolve its owner and check capture structure. Prepare
   declared error signatures if needed. Bind arguments and run its
   implementation. Handle a pre-dispatch failure at this boundary.
3. A command may produce no actions, forward actions from a block, or
   describe a task that requests an immediate result and/or yields actions
   for dispatch. Preserve the distinction between an internal request and
   the command's returned actions. Its captures observe the latter.
4. In **collection** mode, accumulate actions. Reads and evaluation still
   occur. In **dispatch** mode, stamp missing transaction chain IDs from
   the active client, then dispatch and await each action in order before
   continuing. Store results by action identity. A block can forward the
   very same action to an outer command. Reuse its receipt and never send
   it twice. Two distinct calls with equal bytes must both run.
5. Apply captures at the owning boundary. A line consuming receipts or a
   handled send failure returns no further actions. Commands without such
   captures may propagate their actions outward.
6. Stop on unhandled failure or cancellation. Restore scopes on all exits.
   Previously committed transactions remain committed. In a collecting
   context, track whether the outer command actually executes, proposes
   or schedules its inner calls. A successful proposal does not imply
   successful execution of the proposed calls.

A structural run has no dispatcher. A simulation supplies one backed by a
fork and can observe receipts. It can change time, balances or acting
accounts on that fork. It must not request a real signature. The `sim`
module owns fork setup and teardown. A live host must distinguish reads,
wallet requests, RPC actions, terminal actions, transactions and atomic
batches. If atomic execution is unavailable, fail rather than sending the
constituent calls individually.

### Acting context

`@me` reads the connected or simulated account. `@sender` reads the
effective sender override, falling back to `@me`. A derived context such
as a Safe can change `@sender` while leaving `@me` alone. An absent
required account fails.

`switch [chain] [--as address] [block]` needs a chain, an account or both.
Resolve a registered chain name or numeric chain ID. Outside simulation,
reject an account different from an already connected one. Naming an
account does not confer signing authority. Update context before executing
inner commands. A chain switch yields a wallet action
`wallet_switchEthereumChain` with a hexadecimal chain ID.

A bare switch lasts through the enclosing block, or to the end of the
script at top level. The block form switches on entry. If execution
continues on exiting a block, issue the necessary chain switch back,
including on break, continue and return. Restore interpreter context even
on failure and exit, without requiring the wallet to switch back after a
terminal stop.

## 2. ABI interaction

Use Ethereum ABI encoding. Canonicalize types, including implicit integer
widths, array suffixes and nested tuples. Compute the selector from the
first four bytes of Keccak-256 of `name(canonicalInputTypes)`. Names of
parameters, return types and mutability are excluded. Encode all arguments
as one tuple so dynamic offsets are relative to the correct enclosing
value. Preserve the actual ABI types in the plan even when the wire
transaction has only data.

### Reads

- `@get(target "f(inputs)(outputs)" args…)` specifies the result types.
  `target::{f(inputs)(outputs) args…}` carries the same information inline.
  `target::f(args…)` requires an ABI bound to the target. Resolve overloads
  from name and arguments. Fail on missing ABI, invalid target, failed
  read or decoding error.
- Evaluate the head and arguments, make a read-only contract call on the
  active chain and decode the outputs. A single return yields that value,
  multiple returns yield an ordered sequence. Preserve signed integer
  provenance recursively through tuples and arrays. Apply a lens before
  using a result as the next target. An ordinary evaluator rejects a chain
  containing any live hop.
- For a live `::!` call with one dynamic output, require the first word
  to be `0x20` before applying any lens, including one that selects the
  next call's target. Allow trailing data. With multiple outputs, the
  offset depends on the layout of the whole return tuple.
- A return lens selects exactly one `$` across all nesting levels. `_`
  skips one position. At most one `...` per level anchors subsequent
  positions at the end. For slot `i` after the marker in a list of `n`
  slots, use `length + i - n`. For example, `[_ [... $ _]]` takes the
  penultimate element of the second field. Off-chain, start from the
  decoded array itself or wrap a non-array in a one-element array. Fail
  on a non-array descent or out-of-range selection. For a live lens,
  navigate ABI output fields and their nested components, using runtime
  lengths for dynamic arrays.

### Hash inputs

`@hash(value [algorithm])` and `@hash!` take the same input bytes.
Use Keccak-256 by default. Accept only `keccak256` or `sha256` as a
constant algorithm. Hash UTF-8 for text, the payload for bytes, exactly
N bytes for `bytesN` and 20 bytes for addresses. Exclude ABI padding and
lengths unless an explicit encoder supplied them. Reject other kinds,
including integers, until the script converts them.

A whole-byte hex literal, even when quoted, denotes bytes or an address.
`@str(0x1234)` explicitly selects the spelling as text. An ABI string
retains its text kind even if it looks like hex. Hash both as UTF-8.

### Writes and host commands

| Form | Result |
| --- | --- |
| `exec target "f(inputs)" args…` | Typed call with `to`, selector and ABI data. A human-readable signature can include `function` and `returns (…)` |
| `send [to] [--data bytes] [--value wei]` | Raw call. Require a target or data. No target denotes creation. Omit empty data |
| `sign message => [$v]` or `sign --typed json => [$v]` | Require wallet dispatch, exactly one message form and no simulation. Request `personal_sign` or `eth_signTypedData_v4` and bind the returned signature |
| `wait duration` | Terminal wait action in seconds. A fork can advance its clock |

Both `exec` and `send` accept `--value`, `--gas`, `--max-fee-per-gas`,
`--max-priority-fee-per-gas`, `--nonce` and deprecated `--from`.
The transaction fields are `value`, `gas`, `maxFeePerGas`,
`maxPriorityFeePerGas`, `nonce` and `from`. Absent overrides are omitted.
Use `switch --as` for new scripts. Envelope amounts use integer conversion
separately from ABI input conversion.

For typed writes, validate array shapes including fixed lengths. Recurse
through tuples by position or named component. Reject missing integer
values and booleans in integer positions. Apply the [integer conversion
rule](README.md#numbers), then the ABI width check. For bytes inputs,
non-hex text is UTF-8 encoded and fixed bytes are right-padded to the
declared length. Validate the final encoded arguments.

**Compatibility note.** The current write encoder iterates over declared
inputs. In `exec @me "f(uint256)" 1 2` it encodes only `1`. The extra argument
is still evaluated. [Strict arity](proposals.md) would change this behavior.

## 3. Atomic collection

`batch (` … `)` interprets the block with a collecting context and no
inner dispatcher. It accepts transaction actions only. Reject incompatible
commands such as `switch`, `load`, `wait`, `sign`, `exit` and nested `batch`.
Reject a sender override different from the batch sender. An empty batch
produces no action. Otherwise emit one `batched` action with chain ID,
effective sender and the ordered transactions. The block itself makes no
intermediate state changes visible to ordinary reads.

Track a `hasActions` flag inherited by nested collecting contexts. After
the first contributed action, a plain inline call or a helper marked
`batchable: false` fails because a build-time read cannot see the earlier
writes. This gate also applies in smart blocks.

In an ordinary batch, a plain helper marked `batchable: false` is accepted
only in the consecutive `set` commands that the batch opens with. The first
other command ends this before its arguments are evaluated, also when it
makes no action or is refused, and a nested block does not start it again.
The body of a module's own command keeps the `hasActions` rule.

To retain an earlier observation, assign it in those first lines. For an
observation after a call, compile a live operand.

```evml
set $token 0x1111111111111111111111111111111111111111
batch (
  set $before $token::{balanceOf(address)(uint256) @me}
  exec $token "mint(address,uint256)" @me 1
  assert [$token::!{balanceOf(address)(uint256) @me} > $before]
)
```

This example assumes the target implements the two signatures. The read
of `$before` precedes collection of the mint. The assertion runs after
the mint inside the atomic transaction. A failed assertion reverts it.

## 4. Smart blocks

A block marked `!(` is accepted only by a block parameter explicitly
supporting smart execution. `batch !(` … `)` builds a typed plan for one
chain and account. Use a fresh 32-byte storage salt unless `--salt` is
given to reproduce a plan. The option fails on a plain batch. A nonempty
plan produces one `smartBatch` action. The standard batch route is
`executor`. Hosts may also support an authenticated `delegatecall` route.

```evml
batch !(
  exec @me "f() returns (uint256)" -> [$x]
  exec @me "g(uint256)" $x
)
```

For an account implementing these methods, the second call consumes word
zero of step zero. Neither evaluation nor simulation supplies a guessed
number when constructing the plan.

### Compilation rules

1. Retain each field's mode. Ordinary expressions become concrete values.
   In runtime-enabled fields compile `@helper!`, `::!` and references to
   earlier runtime values. Fold fully constant subexpressions. Retain
   ABI type, plan identity, operand and any producer step and word offset.
   Reject a foreign plan reference, a live value in a build-only field,
   or an unsupported command. A compile-only helper must accept live
   targets and arguments wherever the module supports them. Signatures,
   algorithms and other choices that determine code shape stay fixed.
2. For a live call chain every hop must be `::!{…}`. The head can itself
   be live. Validate that the resulting target is a clean address word.
   Construct calldata at resolution time from literal spans and live
   arguments. Rebuild offsets for dynamic inputs. Apply the ABI output
   selection before a later hop. Never silently evaluate a live target
   while building the plan.
3. Append typed calls, raw transactions or checks in order. Retain fixed
   selectors. Validate live ABI categories, narrow ranges and scaling before
   use. Reject sender or chain mismatch, per-call gas, nonce, fee or RPC
   overrides, plain CREATE, typed calls to zero, and dynamic delegatecalls.
   Runtime data for `send` needs a known selector, as with `@abi.encodeCall!`.
4. `set` of a live value snapshots it at that program point. Reuse of that
   binding must observe the snapshot across intervening writes. A direct
   read expression at a later step can see different state. For smart ABI
   arguments an all-named array literal builds a field object for tuple
   encoding. Ordinary off-chain records use ordered pairs.
5. `-> [slots]` selects the command's designated primary typed call, or
   its sole call if unambiguous. Require declared, nonempty, entirely
   static ABI outputs. Reject raw calls, delegatecalls, conditional
   output capture and excess slots. Nested slots require a static tuple
   or fixed array. Count the full ABI head widths of preceding fields,
   including skipped fields. Bind local typed references to the stored
   output words. Inside a user command, attach the capture to the
   underlying call. No inner transaction receipt exists.
6. Before composing each line, checkpoint plan lengths, local user bindings,
   loop flags and the earlier-action flag. On a composition failure restore
   them and invalidate the snapshot cache before resolving refusal captures.
   A handled refusal must leave no partial call in the plan.

### Runtime control flow

A build-time condition evaluates only its selected block. A live `if`
freezes its predicate once and compiles both branches guarded by that
predicate and its inverse, combined with enclosing guards. Skip inactive
calls and their reads. Branch-local bindings cannot escape. Static commands
with build-time effects cannot execute under a runtime predicate.

A fixed list is snapshotted before iteration. A fixed-size runtime array
may have at most 10,000 elements. A dynamic runtime array snapshots its
length, asserts it is within the limit and snapshots selected elements
before any iteration writes. For a live `until` loop, evaluate the
condition before each guarded body and require it to hold after the last
allowed iteration if the loop remains active. A live break disables the
rest of that loop. A live continue disables the rest of that iteration.
The runtime `--max-iterations` limit defaults to 32 and must be an integer
from 1 through 256. Exceeding it reverts the plan.

## 5. Assertions

`assert predicate` requires a live boolean. A condition is written in
brackets: `assert [left op right] [--because reason]`, or
comparisons joined with `and`, `or`, `xor` and prefix `not`. Values and
operators take turns, so the place of a word says what it is, with quotes
or without. A list inside the brackets is a list, never a condition. The
comparison without brackets is deprecated. Write arithmetic in `@calc!`.
Reject a plain `::` read in the compiled expression. To freeze an earlier
read, use an ordinary `set` first.

- For `==` and `!=`, apply [value equality](README.md#comparisons-and-branching)
  recursively. Check known values immediately without producing an action.
  Inside a live branch, enforce the check only if that branch runs. Lists
  can contain live scalar reads. Compare corresponding elements and require
  all to match, negating the combined result for `!=`.
- A fixed or dynamic ABI array can be compared with a list whose length
  is known when the script is built. The list can contain live values.
  Validate the array and compare lengths before indexing. A missing
  element makes the lists unequal. A malformed return fails the read,
  even for `!=`. Apply the same rules to nested arrays.
- Compare a tuple or multiple return values as a list in ABI order.
  For example, `assert [$vault::!{row()((int8,string,uint256[]))} == [5 "ok" [1 2]]]`
  checks all three fields, including the nested array. A different field
  count makes the lists unequal. Validate the entire return even when
  the lengths differ. Use a lens to compare just one field.
- Two live arrays support `==` and `!=`. Compare lengths, order and
  values at every depth. For example, `uint256[2][]` can equal
  `uint256[][]` if each corresponding row contains the same two values.
  An array and a scalar at the same position differ. Element types
  after removing all array dimensions must match, except that integers
  can differ in width and signedness. Reject incompatible types before
  execution, even if the two arrays might both be empty.
- Normalize fixed and dynamic arrays to a common encoding. Matching
  inner layouts need no conversion. Rebuilding rows where the layouts
  differ costs additional gas.
- Compare the validated encodings of two live arrays by digest. When
  comparing signed integers with `uint256`, matching digests also
  require every unsigned element to fit in `int256`. Otherwise a
  negative integer could match an unsigned integer with the same bits.
- When a known list fits the array layout, encode it at build time and
  compare its digest with the validated array in one read. This covers
  nested lists, strings and bytes.
- For lists of four or more single-word values with compatible encodings,
  read the array once even when some list elements are live. Check the
  length before resolving those elements and comparing the digests.
  Shorter live lists, scaled reads and mixed signed and unsigned reads
  can require a separate array read per element.
  Smart batches can capture a static array in a variable. Compare a
  dynamic array at the step where its value matters.
- A helper that returns packed words can compare its payload with constant
  bytes. This compares the exact byte sequence. A live ABI array cannot
  be compared as bytes. When `@ifElse!` or `@orElse!` chooses a collection
  at runtime, both branches must agree on element types and encoding.
- Mirror a comparison with a constant on the left so the live operand is
  the subject. Reverse ordering operators when swapping. Numbers support
  `== != > >= < <=`. Booleans, addresses, bytes32, strings and dynamic
  bytes support `== !=`. Check the expected category. Compare dynamic
  strings and bytes by the digest of their decoded payload. Two live
  operands use a typed comparison whose result must be true.
- For a scaled numeric subject multiply a constant bound by `10^scale`.
  Round fractional bounds for `>=` and `<` up, for `>` and `<=` down.
  Reject a fractional equality, inequality or approximate center after
  scaling. Check the range after rounding. Apply the same rules inside
  `@bool!`, reversing the comparison when the bound is on the left.
- Compare signed and unsigned integers by value for `== != < <= > >=`.
  A negative signed value is below every unsigned value. An unsigned
  value above `int256.max` exceeds every signed value. Even when a bound
  determines the result, resolve and validate the live operand.
- `@near!(a b delta)` means inclusive absolute difference at most `delta`. The
  older `a ~= b --delta d` is the same, and deprecated. Require a
  nonnegative whole tolerance in base units after scaling. The compiler
  also accepts two live numeric sides or a live tolerance, compiling an
  absolute difference and a comparison with a guarded tolerance.
- A standalone check normally uses a read-only call. A compiler hint may
  require a transaction. Inside an atomic batch, execute the check at its
  position and revert the transaction on failure. Preserve a supplied
  message for failure reporting.

### Wire boundary

The current backend targets the repository's ERC-8211 contracts. Its
`InputParam` is `(uint8 paramType, uint8 fetcherType, bytes paramData,
Constraint[] constraints)`. The routes 0, 1, 2 designate target, value,
calldata. Fetchers 0, 1, 2 designate raw bytes, static call
(ABI-encoded address and data), and balance (packed token and account,
zero token for native). Constraints are `(uint8,bytes)`. Kinds 0–3 are
equality, unsigned minimum, unsigned maximum and inclusive interval. Use
32-byte words, two for the interval. An assertion invokes `assertParam`
with the parameter and, only when nonempty, its message. More complex
checks can compute a boolean and constrain the result to one.

The full encoding is version-dependent. Use the pinned
[wire types](../../packages/sdk/src/onchain/erc8211.ts),
[judge](../../packages/sdk/src/onchain/judge.ts),
[plan lowering](../../packages/sdk/src/onchain/smart.ts) and
[deployment constants](../../packages/sdk/src/onchain/addresses.ts)
together. Preserve plan version, salt, chain, account, route, executor,
storage, steps, captures, dependencies and cross-chain marker. Verify the
selected chain's dependencies before dispatch. Plan equality alone does
not establish compatibility with deployed bytecode.

## 6. Captures

Arrows are attached to a command, including after a closing block
parenthesis. Textual order across families does not change phase order.

| Clause | Observation |
| --- | --- |
| `-> [$x _]` | Smart return words, described above |
| `-> [emitter:]Event[(types)][#n] [slots]` | Decoded log at zero-based occurrence `n`, default first |
| `$> $id`, `$*> $ids` | Last available transaction hash, or all in dispatch order |
| `=!> failure`, `=?!> failure` | Required or optional refusal while composing the line |
| `-!> failure`, `-?!> failure` | Required or optional on-chain revert during dispatch |

### Structural checks

Reject duplicate transaction captures of the same form, any combination
of hash and error captures, and a required refusal plus a required revert.
Reject error captures on inline-running `if`, `loop`, block `switch` and
local command definitions. Attach them to the inner line. Collecting and
smart blocks reject inner revert captures. Smart blocks also reject inner
event and hash captures. Observe the outer transaction instead.

For receipt captures require transaction-like actions and dispatch.
A structural run can clear optional revert flags to false without sending,
but cannot satisfy a required revert or obtain events or hashes. A command
producing no actions fails a required revert and clears optional flags.

### Failure matching

A failure clause is generic (`$flag` or `[slots]`), or named with optional
ABI types and optionally either a flag or slots. A name alone asserts a
match without binding. Split the clauses into refusal and revert lists,
preserving order in each. For each list apply these rules.

1. Validate inline signatures before running the line. A bare refusal
   name resolves among declared errors of the command and its argument
   helpers. Deduplicate identical signatures. Multiple distinct signatures
   for a bare name are ambiguous. A bare revert name selects a Solidity
   builtin or matching overloads in the **failing action's** ABI. Explicit
   types select the exact signature directly.
2. A refusal observes an eligible command failure before dispatch or a
   declared helper failure. Ordinary located script errors, unknown names
   and control transfers escape. A refusal caught at an inner command
   cannot be caught again outside it. A successful composition fails a
   required refusal before dispatch of the returned actions. Otherwise
   clear optional refusal flags. A handled refusal produces no actions
   and clears revert flags.
3. For revert handling dispatch in order until the first failure. Only
   chain failures qualify. A wallet rejection or transport error escapes.
   Success fails a required revert **after** the actions ran. It clears
   optional flags otherwise. Do not retry or undo earlier transactions.
4. Evaluate all clauses of the applicable family. A named clause requires
   matching selector and decodable arguments. A generic clause accepts
   any eligible failure, exposing a declared message, ordinary reason,
   decoded `Error(string)` or `Panic(uint256)` argument, or raw revert data.
   On zero matches propagate the original error without binding anything.
   Otherwise set every flag to its own boolean result and destructure
   every matching clause. Any required member makes success fail for
   that family. Optional means success is allowed, never that an unrelated
   failure can be swallowed.

**Compatibility note.** The dispatcher currently takes the receipt path
when an event capture coexists with a revert capture. The revert clauses
then do not run. Avoid this combination. A stricter rule is proposed
[separately](proposals.md).

### Receipts and binding conversion

Concatenate receipt logs in action order. Resolve event clauses in order,
then hash clauses. Match emitters case-insensitively. A zero-address token
filter selects native logs from `0xfffffffffffffffffffffffffffffffffffffffe`.
A nonempty inline signature specifies the event directly. Otherwise use
the emitter's ABI with the first transaction target's ABI as fallback.
Native logs use their known Transfer and Burn layouts. Decode fields in
declaration order, including indexed positions. Reject ambiguous native
and contract matches. A missing event or occurrence fails. For explicit
`#n` reject uncertain counts when an earlier unknown log could change
the index. Hash captures require at least one receipt hash.

Receipt and failure bindings write global user variables with replacement.
Flags remain booleans. A hash list remains an array. Event and error
destructuring converts selected values to text, including integers and
booleans. Selected arrays serialize as JSON with big integers as decimal
strings. Use `@num` or `@bool` for subsequent typed operations. This is
different from `set` destructuring and smart return capture.

## Reference implementation map

| Concern | Source |
| --- | --- |
| Parse and name lookup | [Parsers](../../packages/core/src/parsers), [resolution](../../packages/core/src/interpreter/resolution.ts) |
| State and dispatch | [Run state](../../packages/core/src/interpreter/Interpreter.ts), [node evaluation](../../packages/core/src/interpreter/index.ts), [execution](../../packages/core/src/evml/execute.ts) |
| Binding and numeric rules | [SDK utilities](../../packages/sdk/src/utils), [standard commands](../../modules/std/src/commands), [expression helpers](../../modules/std/src/helpers/_expr.ts) |
| Capture validation and matching | [Structure](../../packages/core/src/errors/captureStructure.ts), [failures](../../packages/sdk/src/utils/error-capture.ts), [events](../../packages/sdk/src/utils/events.ts) |
| On-chain evaluation | [Expressions](../../packages/sdk/src/onchain/compile.ts), [assertions](../../packages/sdk/src/onchain/assertion.ts), [runtime control](../../packages/sdk/src/onchain/smart-control.ts) |
