# Migrating modules to typed EVML values

This is a breaking change for TypeScript modules and Rust code that matches EVML values. EVML scripts keep their syntax. The parser, executor input format and host binding API stay the same.

## Choose a value type

Import `Data`, `Value`, `Num`, `Bool`, `Text`, `Address` and `Bytes` from `@evmcrispr/sdk`. Import `Live` and `isRuntimeValue` from `@evmcrispr/sdk/onchain`.

```ts
type Data = Num | Bool | Text | Address | Bytes | Data[]
type Value = Data | Live<Data> | Value[]
```

Use `Data` when every leaf is known. A `Live<Num>` promises a number when the transaction runs. A `Live<Data[]>` is a whole array to be read later. A `Value[]` can contain both known and live items. A check on the outer array alone cannot establish that every item is known.

| Previous use | Replacement |
| --- | --- |
| `Param` in interpreter results or bindings | `Value`, or `Data` for known inputs |
| `StringValue` or a string returned from a helper | `text(s)`, `address(s)` or `bytes(s)` according to the meaning of the result |
| Native `Address` from the SDK | `import type { Address as ViemAddress } from "viem"` |
| A number or a boolean returned as text | `Num(n)` or a boolean |
| An on-chain expression builder called `Value` | `Expression` in the on-chain SDK |
| A separate operand with a category | The value itself, with `abiType` on live reads |
| Rust value variants for numbers and lists | `Value::Num` and `Value::Array`. ABI lists still use `Type::List` |

## Write and consume helpers

The SDK infers evaluated arguments, rest items, options and results from their declarations. Keep declarations literal. Lazy parameters still receive syntax nodes. Read and write signatures are strings. An omitted option may be undefined.

```ts
import { defineHelper, text } from "@evmcrispr/sdk"

export default defineHelper({
  name: "checksum",
  description: "Return the checksummed spelling of an address as text.",
  args: [{ name: "account", type: "address" }],
  returnType: "string",
  async run(_module, { account }) {
    return text(account.checksum)
  },
})
```

Return the typed result directly and pass typed values to `module.setVariable`. In `defineValueHelper`, each ordinary argument becomes an `Expression`. A name in `fixed` retains its declared type, or `Data` if a resolver changes it. Optional inputs can be absent. Keep `args` literal and let the factory infer the names in `fixed`, `resolve` and the callback. The same applies to the target and argument names of `defineReadHelper`. A dynamically selected ABI still needs a runtime check. Use `isTagged(value)` and `value.kind` to distinguish text, addresses and bytes in a union. Read `.value` or call `unwrap` only when a service needs a primitive. `unwrap` acts on a single scalar.

At a native input boundary, `dataOf` converts supported JavaScript values recursively and rejects unresolved reads. It infers the kind of native strings from their spelling. Use `text("0xab")` for the four characters and `bytes("0xab")` for the single byte. This distinction determines the input to `@hash` and `@hash!`. Addresses contribute 20 bytes. Noir verification keys are bytes, so hashing a key uses its binary payload. Use `@str` to hash its spelling. In EVML, quoting a whole-byte hex literal still leaves it binary. See the [module audit](value-kinds-audit.md) for examples.

An address-looking `Text` is rejected as a token address or governor target. Use an address literal or an address-valued helper. A hex role in ACL must be a bytes32 value. A live boolean cannot fill an integer parameter just because both occupy a word.

An address preserves its original spelling in `.value`. Its `.key` is lowercase. Its `.checksum` validates the spelling and uses viem's `getAddress` to return the checksummed address. Use `valueEq` for EVML equality, including nested arrays. Numeric equality compares values even when their signedness differs.

`Num(4).scale(10n ** 18n)` still represents four. Its `toScaledBigInt()` is `4n * 10n ** 18n`. The scale specifies the encoding unit independently of the reduced fraction. Inexact scaled encoding throws.

## Preserve ABI shape and live inputs

A record is an ordered array of key and value pairs. A named ABI tuple stores its fields in ABI order with names available through `tupleNames`. Let the ABI encoder match fields to the destination signature. Converting either representation to a plain array or object too early can change field order or drop duplicate keys.

Use `defineReadHelper` for a single contract read and `defineValueHelper` for composed reads. A custom compile face can declare `compileType` when it accepts different inputs. For example, the plain `@str.len` takes a string and its compiled face measures either a string or a byte payload. Regenerate the shared declarations after changing these inputs.

Hosts can continue to use `Interpreter.getBinding` for native values. The interpreter, helper callbacks and completion resolvers now carry typed values internally. Keep the existing worker and smart-plan serializers at the boundary.

### How the ABI determines the layout

The [shape helpers](../../packages/sdk/src/utils/abiShape.ts) process one dimension at a time. In `uint256[2][]` every inner list has exactly two elements. A named tuple supplied as `{ b: 2, a: 1 }` goes into `(uint256 a,uint256 b)` as `[1, 2]`. Missing or extra fields fail. An unnamed list keeps its original order. Both ordinary encoding and smart calls follow these rules. Known numbers can be checked immediately. A live word needs a guard that runs with the transaction.

The [boundary tests](../../modules/std/test/integration/helpers/abi-boundaries.test.ts) compare EVML with viem and execute the compiled form through the assertions core. With a sibling `evml-reference` checkout they also check the fixture used by Rust and Alloy. To regenerate it, run `bun modules/std/test/abi-boundaries.ts > ../evml-reference/checks/tests/abi-boundaries.tsv` and run `./check.sh` there.

### Which inputs can change during execution

| Helper | Evaluated at execution | Chosen when building the script |
| --- | --- | --- |
| `@crypto:merkle.verify!` | Root, leaf and proof | Sorted pairs only. Positional proofs use the plain helper. |
| `@semaphore:verify!` | Group ID and current group state | Proof JSON and verifier deployment |
| `@lending:apy!` and `@lending:debt!` | A live token selects a listed reserve or a CompoundV3 base market. A missing market fails the read. | Adapter, deployment list and rate side |
| `@lending:maxBorrow!` | Live token, reserve check, token decimals, price and headroom | Aave or Spark. A fixed token keeps its build-time listing and decimals checks. CompoundV3 collateral traversal remains plain-only. |
| `@token:amount!` | ERC-20 decimals, live token address and unsigned amount with its scale | Native currency decimals and any literal amount |

A raw unsigned amount counts whole tokens. For a live word with 18 decimal places and a six-decimal token, the conversion is `floor(word × 10^6 / 10^18)`. The compiler uses a full-precision multiply and divide, so the intermediate product may exceed one word. It discards only the final fraction of a base unit.
