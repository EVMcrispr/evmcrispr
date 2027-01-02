# EVML in the modules we ship

Status: built on `evml-v1`, 2026-12-30, the trial with `acl` included. Whether more
modules follow, and the merge into `next`, wait for the owner.

## Why

- Modules by other people will be written in EVML. Writing part of ours in it first
  shows what is missing, while it is still cheap to add.
- A simple read or a command with one call says the same in EVML as in TypeScript,
  with less around it.

Fewer lines is not the reason: the 33 helpers made with `defineReadHelper` are 900
lines in all, and much of that is their descriptions.

**Not a goal:** moving everything. What talks to services, waits for something, picks
a contract's kind or converts token amounts stays in TypeScript. Nothing here needs
Rust or workers.

Three things are missing: a place for the EVML, a title for what a command does, and
`@x` from `@x!`.

## What it looks like

`modules/acl/src/helpers/owner.evml`:

```evml
def module acl (
  # Current owner of an Ownable contract.
  def @owner! [
    contract!: address    # Ownable contract address
  ] address $contract!::{owner()(address)}
)
```

`modules/acl/src/commands/accept-ownership.evml`:

```evml
def module acl (
  # Accept the ownership of $contract.
  # Must be sent by the pending owner.
  def accept-ownership [
    contract!: address    # Ownable2Step contract address
  ] (
    exec $contract! "acceptOwnership()"
  )
)
```

They replace `owner.ts` and `accept-ownership.ts` in the same folders. The other
commands and helpers of `acl` stay where they are, and whoever uses the module sees no
difference:

```evml
load acl
print @acl:owner($token)
acl:accept-ownership $token
```

## 1. EVML files in a module

- **EM1** A command is `src/commands/<name>.evml` and a helper `src/helpers/<name>.evml`,
  beside its `.md`, as in TypeScript. The file has one `def module <module> ( ... )` with
  one definition, whose name is that of the file: `owner.evml` defines `@owner!`, or
  `@owner`, or both when they differ. Another module or another name is an error of the
  build.
- **EM2** Each name is in one language: `owner.ts` beside `owner.evml` is an error of the
  build.
- **EM3** Codegen reads the files and writes their commands and helpers in
  `_generated.ts` like the others: arguments, types, defaults and descriptions, taken
  from the signature and its comments. The docs, the suggestions, the hover cards and
  the checks of a script need nothing new.
- **EM4** Codegen checks the shape of each file: a syntax error, an unknown type, or a
  definition or parameter without a description stops the build. The other checks of the
  editor need the built modules, so a test makes them, warnings included
  (`scripts/test/evml-files.test.ts`).
- **EM5** The text of each file goes in the build, and is parsed the first time a script
  uses its name. Parsing 40 definitions took 2.4 ms the first time and 0.7 ms after.
- **EM6** In a body, a name without a module is one of the same module, in whichever
  file and language, and then one of `std`. A body does not use other modules at first.
- **EM7** An error in a body is shown where the script calls the definition, and says
  the name that was called.

Each file is a module on its own, so it can be opened in the terminal and tried as it is,
unless its body uses another file. Only the build joins several files into one module. In
a script, a second `def module acl` is still an error. A module to publish is still one
file.

The parser is in `packages/core`, which the modules do not depend on. It imports only
the SDK, so codegen can read its source once the SDK is built.

## 2. A title for what a command does

Today `accept-ownership` shows "Accept the ownership of 0x2222…". In EVML it shows
"Call acceptOwnership on 0x2222…", and a command with two calls shows two boxes.

**The comment above the `def` is the title.** It is already the description that the
editor and the docs show, so there is nothing else to write:

```evml
# Transfer the ownership of $contract to $newOwner.
# On Ownable2Step contracts the new owner must then accept it.
def transfer-ownership [
  contract!: address    # Ownable contract address
  newOwner!: address    # New owner address
] (
  exec $contract! "transferOwnership(address)" $newOwner!
)
```

`acl:transfer-ownership 0x2222… 0x3333…` shows:

```
Transfer the ownership of 0x2222… to 0x3333…
  1. call transferOwnership on 0x2222…
```

This is how NatSpec does it in Solidity, where `@notice` may name a parameter between
backticks. In EVML `$newOwner` is already how a parameter is written.

- **EM8** The title is the first line of the description (DS14), without its last full
  stop. A definition without one has its name: "acl:transfer-ownership".
- **EM9** `$name` in it is the value of that parameter or option: an address is a chip, a
  long value is cut, and a live one is "a value known when it runs". The only other
  thing evaluated in it is a helper (EM23). A token is read to show an amount (EM18).
- **EM9a** The parameters that the title does not name are listed below it with their
  values, so each value is seen once.
- **EM10** The `exec` and `send` of the body that follow each other share this box, each
  a step. Another command in the body keeps its own box and its own words.
- **EM11** **The title never hides what is sent.** The values and the steps are always
  shown, and are written by EVMcrispr. A module can come from anybody, and its comment
  could say "Claim your reward" over a transfer. For one loaded with `--from`, the box
  names the module, and the title is plain text (DS17).
- **EM12** Where there are no values, in the docs, the suggestions and the hover cards,
  `$newOwner` is shown as "newOwner". A `$name` that is no parameter stays as it is
  written, and the editor warns of it: it is a slip, or was left after a rename.
- **EM13** Only the comment above a `def` counts. One above an `exec` stays a note, so
  a "TODO" in a script never appears in a box.
- **EM14** Comments still change nothing that is sent (DS16). Without them the calls are
  the same, in the same order and in the same boxes. In a `batch` or another block that
  sends its calls together, the box is that block's.

What is lost against TypeScript: a revert is "The call reverted" instead of "The
transfer reverted".

This holds for the commands a script defines too. One with several calls shows one box
where it showed several.

A new command, `task "Transfer the ownership to " $newOwner ( ... )`, was the first
proposal. It is one more thing to learn, and says again what the comment says.

### Helpers in a title

The first version evaluated nothing in a comment, and two titles were worse for it: `delegate` showed an address where it had shown a symbol, and
`set-approval-for-all` said "to false" for "Revoke".

```evml
# Delegate the votes of @token:symbol($token) to $delegatee.

# @ifElse($approved ? Approve : Revoke) $operator for all of @token:symbol($token).
```

- **EM23** A helper in the title, `@name(...)`, is replaced by its result, written as
  `print` writes it. What is given to it are the parameters and options of the
  definition, and literals: the variables of the script are not seen.
- **EM24** It is of `std`, of the same module, or of another module that the application
  has, with its name in full. That is for titles only (EM6 stays for bodies), and the
  script does not need to load it.
- **EM25** It may calculate and read the chain. One that makes a web request, asks the
  wallet or draws a random number is an error of the build, and in a script a warning: a
  title must not send anywhere what a user is about to sign. A helper is refused unless
  its definition says `inTitles: true`, as every `defineReadHelper` does, or it is written
  in EVML with only such helpers. The one request left is for the public list of tokens,
  when a token is given by its symbol, and it does not say which.
- **EM26** A title never stops or delays a command. A helper that fails, takes longer than
  the read of a token (EM19), or is given a value known only when it runs, is replaced by
  the values of the parameters inside it.
- **EM27** A parameter that is only inside a helper is not shown by the title, so it is
  listed below with its value (EM9a). A token can say it is "USDC": its address is there.
- **EM28** Without values, in the docs and the hover cards, a helper reads as the names of
  its parameters ("token"), and `@ifElse` as its branches ("Approve or Revoke").
- **EM29** The result is text: cleaned, cut when long, and without links (DS17).

Considered instead: a type `token` for addresses, which solves only the first title, and a
ternary for comments alone, `($approved ? Approve : Revoke)`, which is what `@ifElse` is.

### The titles there are today

165 commands and shared pieces make a box. What their titles need, by how the code is
written (a rough count):

| Needs | Titles | Example |
|---|---|---|
| Nothing | 7 | Claim GIV rewards |
| The values of parameters | 55 | Set the resolver of vitalik.eth to 0x2222… |
| An amount or the name of a token | 28 | Approve 100 USDC for 0x2222… |
| Something calculated | 75 | Swap 100 USDC → 0.03 WETH |

- `$name` covers the first two, and all that the trial in `acl` needs.
- Amounts need to know their token: see the next section.
- The last group stays in TypeScript: routes, predicted addresses, names of proposals.

### Amounts of a token

```evml
# Transfer $amount to $recipient.
def transfer [
  amount!: uint256 of $token!    # in base units
  token!: address                # the token to transfer
  to recipient!: address         # who receives it
] (
  exec $token! "transfer(address,uint256)" $recipient! $amount!
)
```

`token:transfer 100e6 $usdc to $bob` shows "Transfer 100 USDC to 0x3333…".

- **EM18** `of <token>` after a type says what the number is an amount of. It is for
  showing only: it checks and changes nothing that is sent. It works wherever the value
  is shown, in the title and in the list below it.
- **EM19** The token is a parameter, or a read: a vault's is
  `assets: uint256 of $vault::{asset()(address)}`. It is read only to show the box, with
  the time limit there is today. The zero address is the currency of the chain.
- **EM20** If the token cannot be read, the number is shown as it is, with the address:
  "100000000 of 0x2222…". What is known only when it runs is "tokens". A symbol is
  written by the token's author: it is cleaned, and the address is always in the box.
- **EM21** From 2^255 up it is "unlimited USDC". Today an unlimited approval says
  "Approve USDC for 0x2222…", which does not say that it is unlimited.
- **EM21a** A type that does not exist is an error. Today `[a: nonsense]` is accepted.
- **EM22** A word before a parameter is part of the call: `to recipient!: address`. It
  must be written, and the editor completes it. Today `to: keyword` takes any word.

Other places for `of` that were considered:

- *In the comment*, `Transfer @token:format($token $amount)`: it can be written since
  EM23, but the list below would still have the bare number, and the docs no amount.
- *Guessed*, a number beside a token in the sentence: a wrong guess is a wrong amount.

With this, 6 of the 9 commands of `token` can move: `approve`, `burn`, `burn-from`,
`mint`, `transfer`, `transfer-from`. The other three sign, loop, or have a title that
depends on a value. In `vault` the titles can be written, but its 9 commands stay in
TypeScript: they check the kind of vault, take "max", approve only what is missing, or
wait for a request.

### Clear signing (ERC-7730)

ERC-7730 is a draft. A JSON file, a descriptor, tells a wallet how to show the calls of
a contract. Read on 2026-12-30:

| ERC-7730 | Here |
|---|---|
| `interpolatedIntent`: "Send {value} to {to}" | the title: "Transfer $amount to $recipient" |
| `intent`: "Send" | the name of the command |
| a field, `tokenAmount` with `tokenPath` | a parameter with `of $token` |
| a field, `addressName` | an address |
| `threshold` and `message` | "unlimited" (EM21) |
| calls of a batch joined with "and" | the steps of a box |

It also puts the format in the field and not in the sentence, lets the sentence name
only fields that are always shown, and evaluates nothing. EM18 is the same, and EM27 keeps
the second: what a helper is given is always shown.

What does not match:

- **It describes a function of a contract, at an address on a chain.** A command can
  make several calls, on any contract.
- **It reads nothing from the chain** but names of tokens. The token of a vault has to be
  a constant, so each vault needs its own file.
- **The wallet takes descriptors from its registry.** No way was found for an app to
  give one when it asks for a signature. Our titles stay in EVMcrispr.

So there are two uses, both separate from this design:

- **CS1 Reading them**, for a box of its own beside the one of the command, optional and
  experimental. See `2026-12-30-clear-signing-design.md`.
- **CS2 Writing them.** From a command with one `exec`, whose arguments are its
  parameters, the author of a module can get a draft for the addresses given. A
  command that does not fit is refused, not described halfway. It is of no use to `acl`
  or `token`: they work on any contract, and wallets already describe plain tokens.

A sentence of ours never replaces what the wallet shows. If they differ, the wallet's
is about what is signed.

## 3. `@x` from `@x!`

A live read and the same read now are written twice today, differing only in the `!`:

```evml
def @owner! [contract!: address] address $contract!::{owner()(address)}
def @owner [contract: address] address $contract::{owner()(address)}
```

- **EM15** When only `@x!` is defined, `@x(...)` is its body without the `!`: `$c!::{` is
  `$c::{`, `@calc!` is `@calc`, `$c!` is `$c`. It is evaluated now, off-chain, and reads
  the chain only where the body does: `@acl:owner($token)` is one `eth_call`.
- **EM16** It exists only if every `@y!` in the body has a `@y` that means the same. A
  helper of a module says when its two forms do not: `@receipts:tx.from` is the sender of a
  past transaction and `@receipts:tx.from!` that of the one running. There, `@x(...)` is
  an error that names the helper in the way.
- **EM17** A `def @x` always comes first, and so does an imported name or one of `std`:
  with `def @num!`, `@num` is still the one of `std`. Until now `@x` was "not found" in
  all other cases, so no script changes its meaning.

It holds for every definition, in a script too. A parameter keeps its declared type,
and a live value is still refused by `@x`, with the advice to write `@x!`.

The other way round, `@x!` from `@x`, is not offered: whoever writes `@x!` promises that
it can run on-chain.

## In what order

1. `@x` from `@x!`, in EVMcrispr and in the Rust reference, with shared cases.
2. The description as the title of the box.
3. The EVML files, and `acl` with them.

Each is useful without the ones after it.

## The trial: `acl`

| Moves to EVML | Stays in TypeScript |
|---|---|
| **6 helpers:** `owner`, `pendingOwner`, `defaultAdmin`, `pendingDefaultAdmin`, `defaultAdminDelay`, `operationSchedule` | `hasRole`, `roleAdmin`, `canCall`, `operationId`: they choose between two systems, or build a call |
| **7 commands:** `accept-ownership`, `renounce-ownership`, `transfer-ownership`, `accept-default-admin-transfer`, `cancel-default-admin-transfer`, `rollback-default-admin-delay`, `set-target-closed` | The 12 others: they resolve roles, wait for a date, or take a signature with its arguments |

It is done when:

- the tests of `acl` pass with no change but the words of the boxes;
- the generated metadata and docs of the 13 names say the same as before, but for the
  first line of the commands, which is now their title;
- each helper makes the same reads, and compiles to the same bytes in an assertion;
- a live contract is read, as in `live-target.test.ts`;
- the first use of `acl` in a script is not noticeably slower.

Then we compare the two versions and decide about `vault`, `superfluid` and the others.
If the EVML is not easier to read and change, we stop there: the three pieces are still
what modules by others need.

## Decided

- **One file per command or helper**, each with its `def module`, and not one per module.
- **The comment is the title**, with the values of its parameters as in NatSpec, and not
  a new command `task`.
- **A title may use helpers**, and there is no type or ternary only for titles.
- **`amount: uint256 of $token`** says what a number is an amount of, for showing only.
- **`to recipient: address`** makes `to` a word of the call.
- **`@x` from `@x!` in every script**, not only in modules.
- **The trial is made on `evml-v1`**, before it is merged into `next`.

## Built

On `evml-v1`, 2026-12-30: EM8 to EM22. Some details that were decided while building:

- `set`, `if` and `loop` do not end a box: the calls around and inside them share it.
- A box has up to 100 steps, and then another one follows.
- In a dry run and inside `sim:fork` there are no boxes, as for any other command.
- An amount whose token cannot be found is its bare number.

EM1 to EM7 and the trial, the same day:

- A name in a body is tied to its module when the file is read, so a `def` or an import
  of the script with the same name does not take its place.
- `-!>` and `-?!>` work on the line of these commands, although the call is sent inside.
- In a smart batch, a live argument that only the first line reads, once, is read in
  place. Any other is kept first, as for every definition.

### What the trial showed

| | TypeScript | EVML |
|---|---|---|
| Lines of the 13 files | 351 | 104 |
| A command, first use and then | 5 to 8 ms, 2.0 ms | 15 to 18 ms, 2.4 ms |
| A helper, first use and then | 5 to 12 ms, 2.1 ms | 8 ms, 2.3 ms |

The same: what is sent, in a batch and in a smart batch too; the bytes of an assertion
over a fixed contract; the options, the arguments and their descriptions.

Different:

- The box has the call as its step, and names the contract in its title.
- An assertion over a live contract makes the same call with 64 bytes more, because a
  definition resolves its parameter by itself.
- Several of these reads in one line are made one after another, not at once.
- An argument that is not an address is refused with the words of definitions:
  "<newOwner> is not a value for address". One test of `acl` changed for this.
- The descriptions of the commands start with their title.

Afterwards the definitions of a module were kept between runs. A command in EVML then
takes 0.2 ms more than in TypeScript, and a helper the same. The first use in a process
still takes 5 to 10 ms more: about 3.5 to read the file and its signature, and the rest
is the code of definitions running for the first time.

It found an error that every `def @x!` had: a live value declared as a narrow integer
(`uint48`) lost the check that it is in range.

### The commands converted after it

A survey of the 175 commands and 254 helpers that were left in TypeScript found 10 more
commands worth converting, and they are: the 7 of `token` that make one call, `delegate`
and `timelock-cancel` of `governor`, and `upgrade-beacon` of `proxies`.

- What they send is the same, compared with the old ones in 144 cases: alone, in a
  `batch` and in a smart one.
- `-> [$ok]` in a smart batch works on a module's command written in EVML when its body
  makes one call. With more it is refused, as in the commands of a script. The bodies of
  `approve`, `transfer` and `transfer-from` say `returns (bool)` for it.
- `delegate` and `set-approval-for-all` say the symbol of the token, and the second
  "Approve" or "Revoke", with helpers in their titles (EM23).

The rest stays in TypeScript: it waits, uses a service, decides between contracts, takes a
symbol or a role by name, or is already a short declaration (`defineReadHelper`).
