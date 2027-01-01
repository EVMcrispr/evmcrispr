# Where EVML needs to distinguish text, bytes and addresses

This audit covers the generated declarations of all 27 bundled modules, their
implementations and the SDK paths they share. There are 182 commands and 261
distinct helpers, including 156 with an on-chain form. Each pair of helper
forms counts once. The findings combine source review with selected interpreter
and compiler probes. Only the changes in the following section have new
regression tests. A successful compilation alone says nothing about whether
a contract would accept the call.

## What changes with hashing

[Hashing](execution.md#hash-inputs) follows the input kind in both implementations.
For example, `@hash("0x1234")` hashes two bytes. `@hash(@str(0x1234))` hashes
six characters. A binary producer declared as a string now changes what a
caller hashes. The reverse problem occurs when a string result loses its kind.
For explicit UTF-8 decoding, both implementations require whole bytes with
a `0x` prefix. This avoids silently padding a missing digit or ignoring the
first two characters of unprefixed input.

The TypeScript changes also keep hex-looking segments of `@lang:str.split` as
text, including the indexed form. Previously, splitting `"0xAA,0xaa"` and
passing the parts to `@lang:unique` produced one element. It now produces two.
Live ABI decoders and conditional branches retain fixed byte widths for
`@hash!`. Branches with different fixed byte widths are refused. An equality
between two known digests is checked locally.

## Corrections covered by regression tests

The [module boundary tests](../../scripts/test/value-kinds.test.ts) exercise the
original failures below. Safe classifies numeric nonces separately from
messages. DAO and compiled address arguments reject byte payloads. Compiled
math helpers reject incompatible operands. Short hex mapping keys keep
their existing left padding. ENS names, JSON paths, field inputs and
proposal calldata accept the appropriate tagged values.

Noir returns and consumes verification keys as bytes. The [integration
test](../../modules/noir/test/integration/helpers/noir.test.ts) compares both
`@hash($key)` and `@hash(@str($key))` with viem. Existing scripts that intend
to hash the spelling need the explicit conversion.

### Original observations

Use these bindings and load the module named by each example.

```evml
set $b @abi.encodePacked("uint160" 1)
set $t @str(0x01)
```

| Probe | Observed behavior |
| --- | --- |
| `aragonos:connect $b` or `aragonosx:connect $b` | Address validation calls `toLowerCase` on an object. |
| `ens:renew "0xabc" 1y` | A quoted odd-length hex string is text. The command calls `includes` on the wrapper. |
| `@governor:proposalId(@me [@me] [0] [$b] hello)` | Rejects a valid 20-byte calldata entry. |
| `@contracts:slot.mapping(1 $b)` | Fails to encode the key. Its storage layout also needs an explicit choice between a value key and dynamic bytes. |
| `@circom:field(@bytes("abcdefghijklmnopqrst"))` | Rejects a 20-byte input where the same path accepts 19 bytes. |
| `@http:json('{"0x1":3}' "0x1")` | Rejects the tagged text key. |
| `safe:propose-offline $p @me "0xabc"` | Reports a nonce for a tagged text argument. This command rejects the nonce. Other users of the classifier can use a nonce for a service lookup. |
| `assert @contracts:codeAt!($t) == "0x"` | Compiles with text in the address position. |
| `assert @ens:name!($b) == "a"` | Compiles with a byte payload in the address position. |
| `assert @crypto:merkle.verify!($t $t @me::!{p()(bytes32[])})` | The compiler accepts text in the word positions. |

## Where to handle the kind

The [SDK representation](../../packages/sdk/src/utils/stringValue.ts) uses
ordinary strings when their spelling is sufficient. It tags hex-looking text
as `String` and 20-byte payloads as `Bytes` because those could be mistaken for
addresses. The tags are internal to evaluation. They disappear at the host
boundary.

- Prefer precise argument and return declarations. [Scalar coercion](../../packages/sdk/src/utils/schema.ts)
  supplies primitive values for a declared string or matching bytes argument.
  [Helper returns](../../packages/sdk/src/utils/defineHelper.ts) and
  [ABI decoding](../../packages/sdk/src/utils/abiNumbers.ts) already preserve
  the kind of typed results.
- For `any`, unions, nested arrays and custom validators, a value may still be
  tagged. `isString` accepts both kinds. `isHexString` respects the text tag
  but also accepts a raw address. Check the domain first, then call `String`
  for a library. A new string result in an array or union can use
  `stringValue("String", part)`. Forward existing values unchanged.
- For on-chain code, keep the operand category and the exact ABI type when
  width matters. The same 32-byte word can hold an address aligned to the
  right or fixed bytes aligned to the left. Arrays and tuples also have their
  own ABI layout, even when the carrier category is `Bytes`.

## Module inventory

The counts come from `packages/modules/scripts/declarations.ts`. Paths in
the last column are relative to each module's `src` directory. Recommendations
in this table are follow-up work unless listed as changed above.

| Module | Commands | Helpers | With `!` | Findings and recommended checks |
| --- | ---: | ---: | ---: | --- |
| acl | 19 | 10 | 10 | Role IDs use `bytes32`. The plain path rejects tagged text. |
| aragonos | 9 | 3 | 0 | Guard DAO and app address checks in `argTypes.ts`, including `connect` and `forward`. |
| aragonosx | 12 | 4 | 0 | Guard `argTypes.ts` in `connect`. Keep intentional address parsing in `@repo`. |
| bridges | 2 | 2 | 0 | `status` and `claim` parse textual transaction IDs with `assertTxHash`. A generic `bytes32` argument also accepts integers. Keep the explicit check. |
| circom | 1 | 16 | 0 | Align `utils/field.ts` and nested `utils/snarkjs.ts` with field hashing for byte inputs. Specify when numeric text is accepted. |
| contracts | 3 | 10 | 5 | Check `codeAt!` targets, `deploy` bytecode and salts, linked libraries, and mapping and array slots. Preserve bytes in compilation result arrays. |
| cow | 4 | 3 | 0 | Transaction hashes already use typed words. |
| crypto | 0 | 3 | 1 | Check the root and leaf in `helpers/merkle.verify.ts` before integer conversion. |
| eez | 3 | 3 | 3 | `@on` forwards the inner value and its category. |
| ens | 14 | 18 | 9 | Validate `name!` targets and handle text in the scalar and list forms of `renew`. Scalar text reads already keep their kind. |
| giveth | 8 | 11 | 0 | Preserve text for slugs from `boostedBy`. Check slug arguments in `boost` and `donate`. |
| governor | 9 | 4 | 4 | Validate each `proposalId` calldata element as bytes before calling viem. |
| http | 0 | 3 | 0 | Accept tagged keys in `argTypes.ts`. Decide how JSON strings represent addresses before tagging all nested JSON output. Fetch and formatted JSON are text. |
| lang | 0 | 41 | 41 | Split results now preserve text. Check compiled `str.charset`, `bytes.not` and integer arguments in `reduce`. |
| lending | 6 | 4 | 4 | Typed market reads cover the inspected values. |
| math | 0 | 8 | 8 | Require unsigned numbers in `log2!` and `pow!`. Check constant text coercion in the SDK paths for `min!`, `max!` and `absDiff!`. Keep intentional decimal parsing. |
| noir | 1 | 5 | 0 | Change the verification key declarations together. Handle tagged byte leaves in `utils/inputs.ts`. |
| proxies | 3 | 4 | 4 | Validate implementation, deployer and salt in `predictClone!` before converting them to strings. |
| receipts | 0 | 22 | 12 | Transaction calldata uses bytes. Serialized transaction JSON is text. |
| safe | 22 | 14 | 8 | Fix nonce selection in `utils/index.ts`. Check page size in `modules!` and address and hash lists in `utils/assess.ts`. |
| semaphore | 6 | 6 | 4 | Exercise the shared Circom field conversion in proof, nullifier and member inputs. |
| sim | 5 | 0 | 0 | Review RPC fields in `set-code` and `set-storage-at` for exact address, bytes and storage word requirements. |
| std | 14 | 34 | 16 | Hash and live width handling changed. Check `sigValid!` signer and signature validation, packed string and bytes arguments in `utils/abiParts.ts`, and which blob inputs the two ABI decoders allow. Signing a text message is intentional. |
| superfluid | 19 | 12 | 11 | User data arguments already declare bytes. |
| swaps | 4 | 3 | 0 | Existing address checks cover the reviewed paths. |
| token | 9 | 7 | 5 | Typed reads preserve symbol text. |
| vault | 9 | 11 | 11 | Typed read helpers cover the inspected values. |
| **Total** | **182** | **261** | **156** | |
