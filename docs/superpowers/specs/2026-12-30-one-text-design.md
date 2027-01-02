# One way to write what a box says

Approved and built on 2026-12-30. It replaces `words` (TypeScript) and the
separate reading of titles (EVML) with one text, written the same in both.

## Why

There are two systems for the same thing. A title in EVML is a comment with `$names` and
helpers; in TypeScript it is a template with `words`. Each cleans values, waits for tokens
and stands in for what is not known yet, with its own code and its own words for it.

`words` has 351 texts in our code, with 462 values in them:

| What goes in a text | Times | In the one text |
|---|---|---|
| a value, or the result of a function | 309 | `$name` |
| `words.or(who, "an account")` | 49 | `$who` (T5) |
| `words.amount`, `words.token`, `words.chain` | 53 | `$name`, of a value that says what it is (T4) |
| a choice between words or texts | 31 | two texts, or a text as a value (T6, T7) |
| a sum or a default (`i + 1`, `a ?? b`) | 10 | `$name`, worked out in the code |
| `lower`, `url`, `join`, `script` | 10 | `$name` (T8) |

## The text

```ts
report.task(
  phrase("Bridge $amount to $chain", {
    amount: tokenAmount(token, value),
    chain: chainName(chainId),
  }),
);
```

```evml
# Bridge $amount to $chain.
def bridge [amount: uint256 of $token  token: address  to chain: chain] ( ... )
```

- **T1** A text is written whole, with `$name` where a value goes. It is the same in a
  comment of EVML and in `task`, `note`, `warn`, `busy`, `ask`, `work`, `send`, `wait`,
  `done` and the `detail` of a stage.
- **T2** What is written is its author's; every value is cleaned, as now. In TypeScript a
  text that is put together (`` `Upgrade ${x}` ``, or a `string`) does not compile.
- **T3** In TypeScript the values follow the text, by name. One that is missing, wrong or
  left over does not compile. In EVML they are the parameters of the definition.
- **T4** How a value is shown belongs to the value and not to the text. In EVML its type
  says it (`uint256 of $token`, and the `chain` that commands already have, which `def`
  has to accept from any module); in TypeScript `tokenAmount(token, n)`, `tokenSymbol(address)`
  and `chainName(id)` do.
- **T5** A value known only when it runs is shown by its name: `$role` is "a role",
  `$newOwner` "a new owner". An amount is shown as its token, "USDC". Nobody writes a
  stand-in. The name in a text is of its author, who picks one that reads well:
  `{ account: who }` for "an account".
- **T6** Two texts for two cases are two whole texts:
  `on ? "Use $token as collateral" : "Stop using $token as collateral"`.
- **T7** A value may be another text, `phrase("Add owner $owner", { owner })`, and one that
  is `undefined` leaves nothing. That is for parts that may be missing.
- **T8** A list is shown as "a, b and c", and a text
  after a colon keeps its capital.
- **T8a** A link is asked for, `webLink(url, label)`: a value is never one by itself, as
  someone else may have written it.
- **T5a** A value known only when it runs is not said twice after its own noun: "Connect to
  the pool (known when it runs)", not "Connect to the pool a pool".
- **T5b** In a title in EVML the name is that of the parameter, which the calls use.
  `@orElse($who "an account")` says it in other words: there, and only there, a parameter
  that nobody knows yet counts as a read that failed. TypeScript picks the name instead.
- **T9** Helpers are for EVML, where nothing can be worked out before the text:
  `@token:symbol($token)`, `@ifElse(...)`. What they may do does not change (EM23 to EM29).
  In TypeScript that is code, so `@name(...)` in a text there is an error.
- **T10** `@token:symbol`, `@token:format` and the values of T4 are the same code.

## How it is made

- `packages/sdk/src/utils/phrase.ts`: splits a text at its names, and shows it with its
  values. It is all there is: `CommandBox` gives it the parameters of a definition and the
  results of its helpers, and `report` what the command wrote.
- The names in a text are read by its type (`NamesIn<T>`). It was tried: the texts above
  compile, eight kinds of mistake do not, and 400 texts add less than 0.1 s.
- `words`, `Words` and `readWords` are deleted. No alias stays: they are from
  2026-12-18, after the last release (0.11.1).

## The order

1. The text and its tests, with `CommandBox` and `report` on it. `words` gives texts of it
   meanwhile, so everything goes on working.
2. The modules, one after another, by a script that rewrites the plain cases and lists the
   others to be written by hand. What each box says is compared with before.
3. `words` is deleted, and the documentation of modules is rewritten.

## What changes for whoever reads a box

- Stand-ins in smart batches: "an account" becomes the name of the parameter. Some are
  worse if copied as they are ("a who"), so the 49 are read one by one when rewritten.
- `lower` goes: "Signature: Waiting for wallet…" keeps its capital.

## Considered instead

- *Only `words`*: a comment cannot hold a template of TypeScript, and whoever writes a
  module in EVML would have no title.
- *Only helpers, in TypeScript too*: `"Bridge @token:format($token $n)"`. A module would
  need the `token` module to be there to name a token, nothing would check at compile time
  what is in the parentheses, and most values are worked out in code anyway.
- *Take the names from the arguments of the command*, without writing the values: it cannot
  be checked at compile time in `defineCommand<Token>({ ... })`, and half of the texts are
  not in the body of a command.

## What was found when building it

- A text with values is a `phrase("...", { ... })` wherever it goes, also as the first
  argument of `task`: the values could not follow the text in the methods that take more
  arguments (`send`, `ask`, `wait`), and two ways of writing it would be two again.
- The box of a smart batch did not say its commands, so no stand-in was ever seen there.
  It does now, in its detail: the title goes on saying that it is a smart batch.
- A plain value longer than 200 characters is cut, in EVML too, where it was 66.
