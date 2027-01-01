# Proposed EVML improvements

These are design suggestions for a future revision. The
[current specification](README.md) and [fixtures](conformance.json)
describe today's behavior. Each example in the first two sections has a
fixture that demonstrates the issue in the current interpreter.

## 1. Reject instructions that would be silently ignored

I would start here. These changes can be checked before dispatch and
prevent a script from doing something different from what its author
wrote.

| Source | Current behavior | Proposed diagnostic |
| --- | --- | --- |
| `send @me --value 1 --value 2` | Sends 1 wei if dispatched | Point to both occurrences and require one value |
| `set $x 1 --bogus 2` | The option is ignored | Reject unknown options even when the schema has none |
| `exec @me "f(uint256)" 1 2` | Evaluates both arguments and encodes only the first | Require exactly one ABI input and highlight the extra argument |
| `send @me -> Amount(uint256) [$amount] -!> $failed` | A matching event on success bypasses the required revert | Reject event and revert captures on the same command before dispatch |

Check the resolved schema and ABI before evaluating unnecessary arguments.
Apply the same checks to the editor, interpreter, smart compiler and
user-defined commands. Require an exact positional tuple length recursively.
For a command with multiple actions, validate the entire command before
dispatching its first action.

**Migration.** Warn on existing scripts first. In the next strict version,
fail these examples and assert that the host received zero actions. Never
automatically choose between conflicting amounts or drop an extra argument
that may have an effect. Keep event plus hash captures valid. If there is a
need to process both success and failure, design explicit branches with
separate bindings.

## 2. Evaluate arguments in the caller's scope

```evml
set $x 10
def @second "$x: number $y: number -> number" $y
print @second(1 $x)
```

Today this prints `1` because the first parameter is already bound when the
second argument is read. Renaming the first parameter can change the result.
I would make this print `10`. Resolve supplied value arguments against the
caller, then install all parameter bindings together. Keep callbacks and
lazy arguments unevaluated with their caller context. Introduce a distinct
missing binding for omitted optional parameters so an outer variable cannot
supply the value by accident.

Also enforce declared argument and result types at ordinary `def` boundaries.
For example, `def @id "$x: number -> number" $x` currently returns text for
`@id(hello)`. Reject this call at the argument and point back to the
declaration. Validate the entire signature string and report any unparsed
text. Define command options as accessible local variables, e.g. a declared
`[--limit: number]` binds `$limit`, and reject parameter name collisions.

**Migration.** Flag calls where an earlier formal shadows a free name in a
later argument. Require an explicit rewrite for callers relying on that
binding. Test positional, named, rest and callback cases in both languages.
Keep the existing global behavior of `set` during this change. Local
assignment can be considered independently.

## 3. Preserve ABI types in captures

Today an event's `uint256` becomes text while a smart return stays typed.
This makes `@bool($amount == 42)` fail after an event capture, even when
the event emitted 42. Preserve numbers, booleans and arrays during event
and error destructuring. Keep hashes, addresses, bytes and reason strings
in their existing representations. An indexed dynamic field exposes only
its topic hash, so type it as such.

**Migration.** Start by warning on comparisons of captured numeric text
with numeric literals. Keep `@num($amount)` working across versions.
For callers that need text, provide explicit formatting and test the
output of large integers and nested arrays. This change can alter both
comparisons and printed tables, so it needs an explicit version boundary.

## 4. Make the parser easier to implement consistently

- Parse a bracket list once and interpret it as a binding pattern only
  where the schema expects a target. Preserve the separate return-lens
  grammar. Specify whether `[_]` in a value position is text, a missing
  element or an error. I recommend an error with a suggestion to quote
  a literal underscore.
- Accept CRLF on heredoc opening and closing lines. Preserve internal
  line endings in raw content. Accept tabs as horizontal separators
  outside literals. Define spans as UTF-8 byte ranges for all source
  forms, with one shared conversion for editor coordinates.
- Give diagnostics stable codes, primary spans and optional related spans.
  Compare those in shared fixtures so localized messages and different
  error renderers can coexist.

**Migration.** For bracket lists, first compare evaluation results on
existing sources. Pay particular attention to `[]`, holes, config keys and
lists used as assignment targets. New whitespace support is additive for
previously invalid inputs. Preserve raw payload bytes in scripts that
already parse.

## Adoption

Pin the compatibility suite to the existing revision. Add separate expected
results for the proposed revision with explicit version selection by the
host. Keep historical scripts on their original semantics. Run both
implementations against both sets of fixtures before changing defaults.
Prioritize the dispatch checks, then binding semantics. Typed captures and
new syntax can follow independently.
