# One Value model for EVML

## Intent and scope

Use the same value from evaluation through module calls, compilation and
resolution. A contract string containing `0x01` stays text through a binding,
callback and conditional. A 20-byte payload stays bytes even when its spelling
is also a valid address. A number keeps its fraction, signedness and unit.
Module authors should be able to rely on these facts without guessing from a
JavaScript primitive.

The chosen scope covers the TypeScript SDK, core, all 27 bundled modules,
the parity harness, consumers of the affected SDK APIs and the corresponding
Rust value names. This is a breaking change for module authors and Rust
callers matching the reorganized variants. Keep EVML syntax, valid scripts, host
binding output and transaction formats stable, subject to the corrections
below. Use Rust to check language semantics alongside viem and EVM execution.
Preserve Rust's scalar payloads and evaluation rules during the migration.
Update shared fixtures and the reference where an agreed language rule needs it.

## Approaches

Keeping primitive scalar arguments in modules would reduce the number of
edits. It would leave forwarding, union arguments and callbacks exposed to
reclassification. We chose the wider migration. Modules receive typed values
even for arguments with a single declared type. Native conversions belong at
library, host and transaction boundaries.

Using one universal representation for values, syntax, ABI declarations and
executor bytes would discard necessary distinctions. Empty `bytes[]` and
`uint256[]` have identical encodings. A live call has a declared return type
before its result exists. Preserve that information once, where it is known.

## Data model

Data consists of five scalar kinds and recursive arrays. A read of
`balanceOf(address)(uint256)` has type `Live<Num>` once its signature is
known. Execution supplies the actual balance. A numeric parameter that accepts
both a literal and a live read takes `Num | Live<Num>`. A parameter that
controls what gets compiled and needs a number immediately takes `Num`.

```ts
type Bool = boolean
type Data = Num | Bool | Text | Address | Bytes | Data[]
type Value = Data | Live<Data> | Value[]
```

`Data` is fully resolved at every depth. `Value` is the non-generic type for
bindings and heterogeneous expressions. Use a narrower type where the
declaration gives one. Check fixed lengths and tuple positions in the ABI
validator. Keep the existing type and source of a live read together.

| Type | Meaning |
| --- | --- |
| `Num[]` | All numbers are known. |
| `(Num | Live<Num>)[]` | The array exists and individual numbers may be live. |
| `Live<Num[]>` | Execution supplies the entire array. |

Use the same vocabulary and semantics in Rust. Keep its existing typed
`Live` and `Source` for heterogeneous script expressions, including a vector
of values with live children. Use `Num` and `Array` for the number and
sequence variants in the value enum. A resolved array corresponds to a
vector whose elements are recursively resolved. Check that invariant at
the resolution boundary. Use Rust's type and source checks for dynamic
ABIs. Avoid adding generic wrappers just to reproduce TypeScript syntax.
Keep AST and ABI names, diagnostics and serialized formats unchanged.

- Keep the existing `Num`, including its exact fraction, signedness and
  independent unit. Normalize native integers recursively, including small
  unsigned ABI integers and nested bigints. `Bool` is a primitive boolean.
- `Text`, `Address` and `Bytes` have distinct tags for every spelling. Keep
  the spelling used by printing and explicit text conversion. Reserve the
  base SDK's `Address` export for the EVML value. Import the native type as
  `Address as ViemAddress` from viem wherever both types occur. Update existing
  imports of the SDK's viem re-export and document this change. Expose checked
  conversions for libraries. Only an address may serve as a contract target.
  Preserve existing checksum checks and whole-byte validation at consumers.
  Plain `@bytes(2)` currently prints `0x2`. Preserve this hex spelling on
  Bytes and reject it wherever complete bytes are required. Do not silently
  pad it. An explicit ABI width comes from a declaration, never from counting
  hex digits.
- An EVML record stays an ordered array of name-value
  pairs with duplicate keys and order preserved. A named ABI tuple carries
  ordered field names alongside the items. Match named tuples by field name,
  preserve ABI order for encoding and reconstruct the named object for hosts.
  Positional tuples and ordinary lists compare by position. Keep the existing
  distinction between a named object and a positional list. Reject a bare
  comparison between those two shapes and treat them as unequal inside a list.
  Keep different keys for them in collections. At a live tuple read or
  multiple-output comparison, project the return into ABI order before
  comparing to a positional list, as specified by
  [assertion execution](../../evml/execution.md). This contextual projection
  never changes the identity of a stored named object.
- `Live<T>` describes how to produce a T. Keep its exact ABI parameter,
  source and any numeric unit. For instance, `uint8` and `int256` can both
  produce a Num but use different range checks. A known-only consumer must
  reject unresolved values anywhere in an array. Never substitute a
  simulated result.

The generic parameter must affect assignability. Create runtime values only
through checked constructors tying the type to the result of the operation.
Use a type witness or typed decoder where necessary. Never require a sample
value to construct a read. For ABIs loaded dynamically, validate and narrow
the result during script preparation. An unknown result type is an error
when a specific kind is required. Validate the returned bytes at execution
even when the signature was known at build time.

Interpret literal syntax once. Whole-byte hex, including quoted hex, keeps
the current bytes or address interpretation. Quoted odd-length hex is text.
Use explicit ABI types and declared helper results before considering any
spelling. Untyped external strings, including JSON string leaves, keep the
existing EVML spelling rules at that entry point. Forwarding a value never
classifies it again. Keep the literal-only exception for `0x01 == 1` in the
expression parser or comparison context. A binding or list element does not
inherit that exception.

## How values travel

### Helpers, commands and bindings

Replace `Param` and the ambiguity-only `StringValue` with Value throughout
user bindings, caches, helper arguments and returns, command arguments and
options, lists, callbacks, captures, destructuring and definitions. Infer
the types of evaluated arguments and options from their declarations. Remove
the `Record<string, any>` escape in both authoring APIs. Check return values
against the declared alternatives. The erased registry still validates input
at runtime. A custom type validates a Value and states any narrowing.

Argument declarations describe accepted inputs. Preserve the documented
coercions in [EVML binding and dispatch](../../evml/README.md), including
decimal text accepted in number positions and integers converted to bytes32.
For broad declarations retain the actual kind through dispatch. In particular
a string-or-bytes union must never convert a byte input to text just because
string appears first. Expose every accepted kind to the implementation or
apply an explicitly declared conversion. For example, a numeric argument
that accepts decimal text receives `Num | Text` with that spelling validated.
An address argument receives `Address`, and a bytes32 argument receives
Bytes after the existing integer conversion and length check. A helper
declaring a number result must return Num. Keep command whole-number rules,
fractional options and written-decimal diagnostics. Preserve absent arguments,
keywords, blocks, lazy nodes and helper references as call syntax. Commands
still return tasks or actions through the current reporting API.

Use Value in the plain helper face and the compiled result. Preserve intentional
differences declared by `facesDiffer`. For example, `@bytes!` yields a word
interpreted as a number, while `@bytes` yields hex bytes. The plain return
declaration must never override the live result type. Rename the
on-chain SDK's existing `Value` builder to `Expression`. It describes how
to compute a value, including lazy fallback, with one definition for both
faces. Evaluate a chosen branch only when needed. Preserve the distinction
between a chain failure and a script error. Keep `defineReadHelper` and
`defineValueHelper` as authoring conveniences.

### Comparisons, calculations and caching

Use one set of operator rules for known and live expressions. Derive
compatibility from the value or the live result's declared shape. Preserve
checked integer operation rules, exact rational calculations, mixed-signed
comparisons, boolean conditions and deep equality. A fixed byte width
controls encoding. Equal byte payloads compare equally across dynamic and
fixed representations. Keep text case-sensitive. Share the rules between
assertions, `@bool`, membership, lookup and deduplication.

Keep evaluation cache keys separate from equality keys. Signed and unsigned
five compare equal. A helper may still observe signedness, unit, byte width
or original spelling. Include all observable distinctions in cache keys.

### Live execution

Absorb constant operands directly into known values. Merge call operands and
runtime captures into `Live<T>`. A captured output carries its batch identifier
and producer step and position. Verify scope whenever it is used. Assertion
reads may exist outside a batch. Preserve constraints, calldata selectors,
packed-word versus ABI collection layout, element and lane types, and the
compiler's fusion opportunities. Keep these details on the source or in
compiler state. A source may already contain an encoded read, including
handwritten module operations. The live result type is authoritative. Derive word shape,
signedness and contract overload at lowering time. Eliminate stored
`Category` and its fallback mappings.

Share branch compatibility across expressions and standard helpers. Verify
units, signedness, fixed widths, collection shapes and layouts before joining
live branches. Preserve narrowing checks, first-word cuts and selected return
positions. A multiply followed by division must retain the existing full
precision path. Keep executor inputs inside compilation and emission.

### Resolution and external interfaces

Decode calls, ABI selections and resolved live values through the same
typed conversion rules. Decode fixed bytes using the declared width. Retain
meaningful trailing zero bytes. Decode a packed word collection according
to its transport. Remove `ResolvedValue`, test `Norm` and the recursive
`ComparisonInput` parallel representation. Compare typed results before
host conversion in parity tests. Independent expected bytes and kinds remain
essential because both faces share code.

Keep `Interpreter.getBinding` as the existing native projection, including
nested shapes and numeric representations. Retain any needed origin information
at the projection boundary without changing numeric equality. Provide typed
access for the interpreter and tests. Preserve worker messages, public actions,
clear signing, smart plan version and exact calldata. Keep the serializable
plan schema at its boundary. Use native viem values, JSON and service payloads
only where those APIs require them.

## Corrections and exclusions

Fix the SDK preview padding and the parity harness's loss of kinds. Address
the [module audit](../../evml/value-kinds-audit.md) where typed values are
misclassified. In particular check Safe nonce dispatch, DAO and contract
targets, binary calldata, ENS text, and field inputs. Require the same kinds
for equivalent plain and compiled arguments. Declare Noir verification keys
as bytes in both producer and verifier. Hashing that key will then use the
binary payload. Explicit `@str` requests its spelling. Document changes that
affect accepted inputs or digests.

The following compatibility choices follow the existing contract and
language tests.

- Honor each destination ABI type. A known address written as `bytes20`
  contributes its twenty bytes in the fixed-bytes layout. Known bytes written
  as `string` use the spelling accepted by today's encoder. For a live value,
  require a supported conversion with identical output. If lowering cannot
  produce that result, reject the argument with a specific diagnostic and
  document the live limitation. Never reinterpret incompatible layouts or
  resolve a live input at build time to make it work.
- [Mapping slots](../../../modules/contracts/src/helpers/slot.mapping.md)
  have their own key convention. The two-argument helper treats known hex
  up to 32 bytes as a number or address and left-pads it, including a key
  obtained from `bytesN`. Preserve the existing algorithm for longer inputs.
  Keep the live word path equivalent and refuse unsupported live key forms.
  A read's return type cannot tell us a different contract's mapping key
  type. For other layouts document explicit encoding of the key and slot
  together. Do not silently change which storage slot an existing script reads.

Keep deliberate protocol conversions, present JSON behavior, literal syntax,
the hash algorithms, public reporting and executor contracts. Avoid new numeric
subtypes, a second public value hierarchy, persistent compatibility aliases,
and blanket stringification. No new parser grammar or protocol features.

## Acceptance

1. Establish failing cases for preview and parity before sharing code. Exercise
   `bytes4` ending in zeroes, `bytes20`, `bytes32`, address, dynamic bytes and
   hex-looking text. Run actual Anvil calls with known responses and viem
   expectations. Deliberately change just the kind and require parity to fail.
2. Round-trip typed values through literals, reads, bindings, callbacks,
   definitions, collections, comparisons, hashing and encoding. Cover empty
   arrays, duplicate record keys, named tuples, signed integers, scaled
   fractions and nested live values. Check ordinary results, errors and host
   projections independently.
3. Check live branches, revert fallback, stale batch references, malformed and
   overlong replies, caller and chain context, snapshots and compiler
   optimizations. Compare representative calldata, plan fields and signing
   output to the baseline. Explain every intentional difference.
4. Type-test helper and command declarations, including invalid uses, unions,
   rest parameters, custom validators, options and callbacks. Regenerate
   metadata and docs, verify all 27 modules and run the project's type,
   lint, unit and integration checks. Run shared conformance and Rust checks.
   Verify that both languages accept a live number in a numeric input
   and reject a live boolean there, including after a heterogeneous binding.
   Reject live leaves inside nested `Data[]`. Check mixed arrays separately
   from runtime array reads and preserve tuple positions. Verify that the SDK
   distinguishes EVML addresses from native ones.
   Measure runtime and code size against the baseline before claiming savings.
5. Remove obsolete imports and temporary adapters. Publish a module-author
   migration guide in the repository. Do not push or release as part of this work.
