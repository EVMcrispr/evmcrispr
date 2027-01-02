# One live definition: what is left

Status: approach approved by the owner on 2026-12-30.

## Why

`def @x!` already gives `@x` (rule S31, `046477c08`), so a read is written once. Three
things are missing: some helpers that mean something else without `!` are not marked, no
test holds the number of requests, and `docs/evml/module-design.md` still calls the rule
a proposal.

## When the two forms differ

- **OL1** `@x!` is marked (`facesDiffer`) when, for the same arguments, both forms can
  succeed with a different answer. A definition that uses it gives no `@x`.
- **OL2** It is not marked when one form fails and the other says "nothing": `@ens:owner`
  is an error for a name without owner, and `@ens:owner!` is the zero address. The page
  of the helper says so.
- **OL3** A parity test that declares a different answer (`diverges`) fails if the helper
  is not marked.

By OL1 these are marked now. The 12 that were marked stay.

| Helper | Without `!` | With `!` |
|---|---|---|
| `@proxies:admin`, `beacon`, `implementation` | reads the storage of the proxy | asks the contracts |
| `@sigValid` | checks the key of the signer only | asks a signer that is a contract |
| `@safe:modules` | all the modules | the first page |
| `@bytes` | hex text, as wide as the value | a number of 256 bits |
| `@receipts:block.hash` | the hash of any block | 0 before the last 256 |
| `@lang:lookup` | the value with its type | a number of 256 bits |
| `@abi.decodeCall` | the whole call | one of its arguments, and takes other arguments |

`@ens:name!` does not check that the name leads back to the address. `@ens:name` does,
and fails if not, so by OL2 it is not marked.

## Requests

- **OL4** Measured on 2026-12-30, with nothing read before:

| Script | Requests |
|---|---|
| Local math, also through a definition | 0 |
| An assertion over `@acl:owner!` of a known contract, in a smart batch | 0 |
| `@acl:owner`, or `@acl:pendingDefaultAdmin` compared with `@me` | 1 for the block, 1 `eth_call` |

The block is asked once for each chain, until the script sends something or waits.

## Approaches

- **Marks by hand, held by the parity tests** (chosen). Small, and the reason is written
  beside the helper.
- **Marking also what fails in one form.** Stricter, but whoever uses `@ens:owner!` would
  write the definition twice.
- **Evaluating `@x` by simulating `@x!`.** They could not differ, but local math would
  need the chain.

## Not in this

- Moving more helpers to EVML: 15 reads of `vault`, `superfluid` and `governor` would
  fit, but they are already written once, with better errors.
- Sharing equal reads. `@acl:owner($c)` twice in a run makes two `eth_call` today.
  `module-design.md` asks for one, which belongs with the host of the workers.
