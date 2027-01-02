# EVMcrispr

## What This Project Is

A TypeScript monorepo for a DSL that encodes and executes batched EVM
transactions. Targets DAOs (especially Aragon), DeFi protocols, and
general smart contract interaction. Scripts run in a web terminal
(evmcrispr.com) or programmatically via `@evmcrispr/core`.

## Architecture

- `packages/core`: Parser, interpreter, AST, completions, hover docs
- `packages/sdk`: Module SDK (`defineCommand`, `defineHelper`, `defineModule`).
  Four entries: `@evmcrispr/sdk` (what a module is written with), `/onchain`
  (what gives it on-chain faces), `/onchain/compiler` (the compiler itself,
  for lang, std, math, crypto and hosts) and `/host` (what only the programs
  that run scripts use; a module never imports it). A name is exported by
  listing it in its entry's file, once, and only when something outside the
  SDK uses it; the SDK's own tests import from the source files
- `packages/space`: Space model — document layout, timeline entries,
  merge/revision/review rules (pure, no DOM)
- `modules/std`: Default module — always loaded
- `modules/aragonos`: Aragon DAO operations
- `modules/sim`: Chain fork simulation — anvil, hardhat, tenderly, ethereumjs
- `modules/ens`: ENS domain operations
- `modules/giveth`: Giveth protocol
- `modules/http`: HTTP + JSON helpers
- `packages/space`: The space model shared by hosts (pure, no DOM): the
  Yjs document layout, timeline entries, and the rules for merging,
  recording, reviewing and importing them
- `packages/editor`: Monaco language support, the read-only viewer, the
  run console
- `packages/ai`: The assistant's agent loop and tools
- `apps/evmcrispr-terminal`: React + Monaco + Wagmi terminal app. A script
  lives in a space (`@evmcrispr/space`); `src/` is laid out by
  responsibility, each directory importing only from those before it:
  - `storage/`: IndexedDB records, tab channel, locks, migration
  - `space/`: loaded spaces. `live-space.ts` is the only writer of a
    space and the only place that decides whether its script is
    reviewed; `links.ts` (share), `export.ts` (export, restore),
    `cleaning.ts`
  - `editor/`: the script on screen (Monaco binding, viewer)
  - `runs/`: the run manager, one worker per run
  - `assistant/`: the built-in agent's host on spaces
  - `review/`: review before signing
  - `panel/`: the side panel (Spaces, Agents, Docs)
  - `mobile/`, `app/` (composition, routing), `wallet/`
- `apps/evmcrispr-website`: Astro landing page + docs

## Key Patterns

- Commands: `modules/<mod>/src/commands/<name>.ts` using `defineCommand`
- Helpers: `modules/<mod>/src/helpers/<name>.ts` using `defineHelper`
- Either can be written in EVML instead, `<name>.evml` in the same folder (see
  `modules/acl`): one `def module` with one definition, whose comment is its
  description and the title of its box. For plain calls and reads only; what
  waits, asks a service or chooses between contracts stays in TypeScript
- Events: `modules/<mod>/src/events/<name>.ts` using `defineEvent`. An event
  suggests assertions after a simulation (`simulate({ suggest: true })`); its
  `suggest` returns a candidate only when the companion view it reads through
  `env.read` confirms the event. A candidate is written over references, never
  over address strings: `account(address, role)`, `await contract(env,
  address, role)`, `await token(env, address)`, and an amount by how it is asserted
  (`atLeast(token, value)` for a `>=`, `exactly` for an `==`, `atMost` for an
  upper bound; a floor is asserted at the precision it is said, rounded
  down, so `atLeast` already carries that number and a declaration skips a
  floor whose `value` is zero; an equality keeps every digit; and
  the engine alone decides between the token's units and base units, for
  the line and the sentence together, and ends a line that holds base
  units with the comment that says so, `  # base units of $weth`; `nativeCurrency(env)` is the token of
  a native amount), used
  in both `` line`assert [@acl:owner!(${target}) == ${owner}]` `` and
  `` say`${target} is owned by ${owner}` ``. The engine turns them into the
  `$variables` and `@token:amount(...)` of the line and into the mentions of
  the sentence; `description` is derived from the sentence. A line holds no
  token symbol and no name a contract gives itself: a symbol is resolved
  again whenever the script runs, against a list that can change, and
  `$usdc` reads as USDC, so a token is a variable set to its address and
  only the token list (`TokenInfo.listed`) may name it.
  A role names a variable, so it is lower camel case and neutral (`contract`,
  `proxy`, `spender`; never `safe` or `timelock`: nothing checked that).
  An address the run gives two roles is named for neither but by whether it
  has code on the fork (`SuggestEnv.hasCode`, read through the run's budget):
  `account`, `contract`, or `address` when that could not be read.
- **What a command shows goes through `report`**, the third argument of
  `run` beside `opts`. Which part of it:
  1. Already final when it is said: `report.note(text)`, or `report.warn`
     when the user may have to act on it. Text to be read or copied to the
     letter (a signed JSON): `report.exact(title, text)`.
  2. Happening now, and nobody will ask how it ended (compiling,
     fetching): `report.busy("Compiling with solc 0.8.30")`, gone when the
     call ends. A library takes `report` in its context; a download reports
     its bytes through `downloadProgress(report, "Fetching the circuit")`.
  3. Someone will ask how it ended: `report.task(title)`.
  4. Why the script stopped: throw. What it asked to print: `output`.

  Helpers have the first two only.
- A task is one box, with a step for each thing it does, in the order they
  are written: `ask` (a wallet request, or a transaction the command waits
  for), `work` (slow work that leaves something), `until` (something to
  wait for before going on), then `send` (the transactions) and `wait` (what
  comes after them). The command returns it when it has a `send` or a
  `wait`. The runtime counts the steps, says where each stands, and ends the
  box, also when the command throws or the run is cancelled.
  - The title and the steps are in the imperative: "Swap 100 USDC → WETH",
    "approve 100 USDC". `noun` is the step as a thing ("The approval
    reverted"), `leaves` what stays on chain if a later one fails.
  - `plan` declares the steps when the first one starts before the last is
    known. `listed: true` draws them as a list (what is saved on Giveth).
  - What others would have done on the chain (an attester, a manager) is
    done on the fork with `task.prepare(does, declare)`, in a simulation
    only. `declare` says what it is made of and reads nothing: `capture`
    keeps a value, `onFork` gives actions, `when` and `forEach` choose and
    repeat them. All of it is done or nothing. Its values are `read(...)`
    expressions and `task.compute`, whose callback only calculates: no RPC,
    wallet, service, log or shared state, and it gives data. Keep
    `task.work` for immediate work. A `forEach` names its items, so a
    failure says which one. See `modules/bridges/src/adapters/cctp.ts`.
  - A reading of `wait` or `until` says where it stands as a `Stage`: the
    steps that are `over`, the `eta` of the next one, how much of what it
    needs it has (`amount`), its `end`. Read through the `client` it is
    given: the script may be on another chain by then. A date more than an
    hour away ends the box with that date.
  - What a signature depends on and time can change (a deadline, a nonce) is
    checked by `still` of `task.ask`, before the request and after its answer.
  - A read after an action sees it in every kind of run, also in one that only
    prepares, and inside a batch or a proposal that is being built: never add
    to it what earlier commands did. A ledger of that is for blocks whose
    route is not known. A command that makes its block's actions into something
    else, without a `batchContext`, interprets it with `carried: {}`, and a
    module keys what its commands did by `unseenBy(interpreters)`. Interpret a
    block that is sent as one transaction with `collectBlock`, and one whose
    actions are passed on with `passedOnContext`, which give it its route (the account its calls are made by). The view has the calls and
    not what carries them: a Safe's nonce in its own block is the old one.
  - An order that spends an allowance later says so with `reserveAllowance`
    once it is prepared, also with `--allowance keep`, and `releaseAllowance` when
    it is cancelled or filled. `--allowance exact` adds what is reserved.
    A command that only proposes its block builds it `withoutReservations`.
  - A command that spends an allowance has `--allowance increase|exact|unlimited|keep|<amount>` and
    takes its approvals from `approvalsFor`. The default adds what it spends, so
    an allowance given for something else is never used up; any other allowance
    that spending lowers follows the same rule with `increasedAllowance`.
  - A command that proposes or schedules its block's calls says so with
    `carry(inner, "Proposed, not executed")`, or what follows them is told
    they were made.
  - A shared helper that makes actions for several commands says what each
    does with `described(action, does, { noun, leaves })`
    (`buildApprovalActions`).
- What the real world sees and no fork undoes (a write to a service, a
  transaction signed with the command's own key) comes right after
  `requireLive(module, "Writing to X")`. A read the state after the earlier
  actions cannot answer is a `ProjectionError`, never an empty answer: the
  run stops there even when the code that read it catches everything.
- A command returns a task, nothing, or `passOn(actions)`: the actions of
  its block (`batch`, `if`, `loop`) or ones that send nothing. A bare
  `Action[]` does not compile, so nothing is sent without a title.
- What a command makes is one of its `outputs`, given with `output(name, value)`
  and named by the script at the end of the line (`=> [$name]`), never by an
  argument. `outputWasFirst` is for the commands that took the name first. One
  that a smart batch computes on-chain is given as a live value: the script names
  it `=> [$name!]`, and it is kept as it was before the command's calls.
- **There is one kind of text**, the same in the comment above a `def` in EVML
  and in TypeScript: written whole, with `$names` where values go. Without
  values it is a literal, with them
  `phrase("Bridge $amount to $chain", { amount: tokenAmount(token, n), chain: chainName(id) })`.
  Every value is cleaned, and read only when it is shown. How a value looks is
  said by the value (`tokenAmount`, `tokenSymbol`, `chainName`, `webLink`, a
  list, another `phrase`; in EVML its type: `uint256 of $token`, `chain`). What
  only the chain knows in a smart batch is said by its name (`$newOwner` is "a
  new owner"), so names are picked to read well; a title in EVML, whose names are
  its parameters, may say `@orElse($who "an account")`. A computed string, a missing value, a value the text does not name and
  a helper in the text do not compile; `noun` and `leaves` are literals. Two
  cases are two whole texts. Helpers in a text are for EVML titles only.
- `report.entry`, a box the command draws and ends by itself, is for the
  TWAP and `sim:fork` only (`scripts/test/report-entry.test.ts`).
- An assertion the run checks by itself (not in a batch) has a line in the
  "Assertions" box, shared by those in a row and ended by any command other
  than `set`. Its line is its text in the script, read with
  `module.context.textOf(node)`, which knows a module file's nodes from the
  script's.
- A host gets all of this through one listener, `onEntry(entry)`: boxes,
  lines and what the run is busy with (`permanent: false`, sent once more
  not `active` when it is to go). `onOutput` is what the script prints, and
  `onLog(line)` is the entries as text, for hosts that only print.
- A box's title and detail carry addresses and hashes whole: the console
  shortens them and adds the copy button.
- A script is read by two parsers that give the same tree: the one of the EVML
  reference implementation, in WebAssembly
  (`packages/core/src/parsers/reference/_wasm.ts`, built by the reference's
  `build-wasm.sh`, never edited), and the TypeScript one, which reads the
  commands the first does not accept and writes their errors. A change of the
  grammar goes in both; `test/unit/evml/reference-parser.test.ts` compares them
  (`EVML_FUZZ_MS=60000` for longer), and `bun packages/core/bench/parser.ts`
  measures them.
- `_generated.ts` files are auto-generated by codegen — never edit directly
- Codegen script: `packages/sdk/scripts/codegen.ts`
- ArgDef types: `address`, `number`, `string`, `bytes`, `bytes32`, `bool`,
  `array`, `any`, `write-abi`, `read-abi`, `token-symbol`, `block`,
  `variable`, `helper`, `command`, `keyword`, `expression`, `dao`, `json-path`
- A connector word is `{ name: "to", type: "keyword" }`: the framework checks
  it, completes it and describes it, so `run` does not.
- Before writing a chain argument, an amount, an approval, a block that is
  sent as one transaction or a web request, look at "Shared Pieces" in
  `writing-a-module.md`: the SDK has one of each.
- Helpers return values: a number as a `Num` and a boolean as a boolean,
  never as text (the SDK refuses it).
- `@num` is exact and rounds nothing; `@calc` is Solidity's whole numbers.
  When a number goes into a contract call, `Num.toBigInt()` cuts its
  decimals. A number WRITTEN with decimals (`2.5`, `@num(2.5)`) where a
  whole one is needed is refused from the text, before the script runs
  (`packages/core/src/analysis/writtenDecimals.ts`): an argument or option
  of type `number` is whole unless it is declared `fractional: true`.
- Expressions are typed like Solidity, the same with and without `!`: what
  compares with what is decided in `packages/sdk/src/onchain/composition.ts`,
  a condition is a boolean (`asCondition`), and text is converted only by
  `@num` and `@bool`. Compare values with the SDK's `valueEq`, never with
  `===` or with `"true"`.
- The DSL is modular: `std` is loaded by default, others via `load <module>`

## On-chain helpers (`!` faces)

**Rule: every value an on-chain face reads from may be live.** A `compile`
face must accept a `::!` call (or another `!` helper) wherever it takes a
contract to read or a value to pass to it, and resolve it when the
assertion runs. Evaluating such an argument at composition time
(`ctx.interpreters.interpretNode`) silently limits the helper to contracts
known when the script is written, which is exactly the case an assertion
after a migration, an upgrade or a rotation cannot satisfy.

- **How:** build the read with `@evmcrispr/sdk/onchain`'s shared pieces, not
  by hand. `readTarget(ctx, "<name>!", node, resolve?)` gives the contract as
  a `ReadTarget` (an address, or a parameter resolved on-chain; `resolve`
  keeps a symbol or default lookup for the fixed case).
  `callReadOperand(ctx, target, abiFn, args, pickWord?)` takes that
  target and argument NODES, so a live argument needs nothing more than
  passing `node.args[i]`; pass `{ value }` only for something computed at
  composition time. `targetCallParam(ctx, target, data)` is for a helper
  that already has complete calldata, and `isLiveArg(ctx, node)` tells the two
  cases apart when they need different code. A fixed target with fixed
  arguments still compiles to the same direct staticcall as before.
- **A contract can answer with more words than it declares**, and the core puts
  an answer into calldata whole. `callReadOperand` and `coreCall` cut it to its
  first word; a one-word read built by hand goes through
  `firstWordParam(ctx, read)`.
- **One function of one contract:** declare it with `defineReadHelper`
  (`@evmcrispr/sdk/onchain`), whose `read` gives both faces, live arguments
  included. See `modules/vault/src/helpers/claimableDeposit.ts`.
- **A value made of a few reads:** declare it with `defineValueHelper`, whose
  `value` is written once and gives both faces: `orElse(read(vault, abi,
  "share"), vault)`. It has `read`, `add`, `sub`,
  `div`, `pow`, `mulDiv`, `gt`, `eq`, `ne`, `when` and `orElse`;
  what decides what is read (a market, a listing) is ordinary code around them,
  and its arguments go in `fixed`. `plainOnly` is what only the plain face can
  do, `show` the name it
  says for a value. `orStop` raises a plain error when the live read
  already gives zero for a missing value. Pass `"revert"` as its fourth
  argument when the condition must also hold on-chain.
  `chain` is for contracts that are on one chain only. An operation is added when a helper needs it; a loop, or a face that
  reads something else than the other, writes its `compile` by hand, where
  `compileValue` still takes such a value (`@proxies:implementation!`). See
  `modules/superfluid/src/helpers/netFlow.ts`.
- **What may stay fixed:** an argument that decides WHAT is compiled, not a
  value that is read. The ABI or system a name selects (`@acl:hasRole!`'s
  role), a signature or type list, a rounding mode or algorithm, a page
  size, a symbol looked up in an off-chain list, a name hashed off-chain
  (`@ens:*!`), bytes that shape creation code (`@proxies:predictClone!`),
  and a protocol's own singleton taken from the module's address book. Each
  such argument says so: in the helper's `.md` on-chain section, and in the
  error a live value gets.
- **Two forms, one meaning:** `def @x!` gives `@x` too, so a helper whose two
  forms can both succeed with a different answer says how in `facesDiffer`,
  and a definition that uses it gives no `@x`. One that fails off-chain where
  the other reads zero or empty is not marked: its `compileDescription` says so.
- **Tests:** a live target is a new calldata geometry, so one test must
  EXECUTE it. The pattern is `test/integration/helpers/live-target.test.ts`
  in vault, acl, governor, token, safe, superfluid and proxies: a constant
  mock stands for the contract, a second one for the registry that returns
  its address, and the compiled operand is resolved through the core on the
  fork. Decoder-level tests alone do not show that the constructed read
  returns the right word.
- **Carry `pickWord` across a rewrite.** A face over a multi-value return
  specifies its word as the last argument to `callReadOperand`. Preserve
  explicit selections, including `0n` as in `@acl:pendingDefaultAdmin!`.
- **Live inputs** include sorted Merkle leaves, Semaphore group IDs,
  lending tokens and scaled unsigned token amounts. Keep proof JSON,
  the adapter and the rate side fixed. CompoundV3 `maxBorrow` still
  needs a plain collateral loop. See `docs/evml/value-migration.md`.
- **Fixtures move with the contracts:** after `sync-assertions-bytecode.ts`,
  also run `sync-smart-dependency-hashes.ts`, or every smart-batch test
  fails with "unrecognized smart-batch bytecode".

- Terminal: anything written by someone other than the user enters a
  space through `LiveSpace` only (an assistant turn, another tab, an
  export merged in), and data from a link is checked in
  `space/export.ts` before use. `test/app/foreign-writers.test.ts` pins
  both from the import graph: extend it when adding an entry point.

## Terminal UI

- **Looks come from `packages/ui`; app code chooses layout.** A screen
  in `apps/evmcrispr-terminal/src` is composed from `@repo/ui`
  components (`Button`, `IconButton`, `Row`, `Card`, `Notice`, `Badge`,
  `Overlay`, `Menu`, `PanelHeader`, `Input`…), colours are the tokens of
  `packages/editor/src/styles/tokens.css` by their meaning (`text-fg`,
  `bg-surface-1`, `border-line`, `text-danger`), type is one of
  `text-caption | body | title | display`, and icons are imported from
  `@repo/ui/icons`.
- **A new visual element is added to `packages/ui` and to the gallery
  first** (`apps/evmcrispr-terminal/src/gallery/`, served in dev at
  `/gallery.html`), in every state, then used. Look at it there at
  desktop width and in the touch frame before using it.
- **Desktop and phone are one app.** A component adapts through the
  `touch:` variant inside `packages/ui`; a call site passes no
  touch-target, shadow, font or radius classes. Something that opens
  over the page is an `Overlay` (dialog on desktop, sheet on a phone).
- **A button without words has a name**, which `IconButton` shows as a
  tooltip. A row's or a card's secondary actions go behind its "⋯"
  `Menu`; at most two stay visible.
- `test/app/ui-conventions.test.ts` pins all of this over every `.tsx`
  in `src/` (brand marks in `components/icons/` aside). When it fails,
  change the code or extend `packages/ui`: do not add an exception.

## Common Tasks

- **Add a command**: create `modules/<mod>/src/commands/<name>.ts`, run build
- **Add a helper**: create `modules/<mod>/src/helpers/<name>.ts`, run build.
  Completion-test expectations derive automatically from `_generated.ts` via
  `helperLabels` in test-utils — no lists to update.
- **Add a suggested assertion**: create `modules/<mod>/src/events/<name>.ts`
  (one literal `event:` signature with named inputs; the candidate written
  with `line` and `say`, see "Events" above), run the module codegen, and
  cover it in `test/unit/events.test.ts` (confirmed, missing view,
  contradicting view; `suggested` and `literalLine` from
  `@evmcrispr/test-utils/suggestions`) and
  `test/integration/suggested-lines.test.ts` (`suggestionsHold`: the
  declaration's own line, with its variables, runs on a fork against
  selector-keyed mocks, so it must read the view the declaration confirmed).
  The sentence states what the line checks and nothing more. A module's first
  event also needs `events` in its `defineModule({ ... })`.
- **Add a module**: create `modules/<name>/` (copy an existing module as a
  template; the package.json `description` doubles as the docs overview),
  then `bun run sync-modules && bun install`. Everything else (CLI, MCP,
  terminal reference panel, test registration, docs) auto-discovers it.
- **Ship a chain viem doesn't know**: declare it (literal-only) in
  `modules/<mod>/src/chains.ts` as `ChainDef[]`. It is registered as soon
  as the module is `use`d — `switch <id>` works before `load` — and hosts
  (terminal wallet networks, CLI RPC lookup, test transports) pick it up
  from `@evmcrispr/modules`' `moduleChains`. Run the module codegen and
  `packages/modules` codegen afterwards. Hosts override the RPC per id
  (CLI/tests: `EVMCRISPR_RPC_URL_<id>`).
- **Regenerate codegen**: `bun packages/sdk/scripts/codegen.ts` (from module dir)
- **Regenerate docs**: `bun run scripts/generate-docs.ts`
- **Run tests**: `bun test:unit` / `bun test:integration` (needs anvil)
- **Change anything about EEZ** (`modules/eez`, how `sim:fork` composes its
  calls, its testnets or their contracts): record the two testnets again, at
  their latest block, in the same commit:
  `EVMCRISPR_RPC_RECORD=1 bun scripts/run-integration-tests.ts --no-cache eez`.
  A read the recording lacks goes to the live testnet, which answers only
  until it prunes that block, so run the suite once more without the variable:
  it must not print "not in its recording".
  The integration suites run several at a time, each on its own anvil
  (`--jobs N`, `--no-cache`, and filters: `bun test:integration std vault`)
- **What the tests read of a chain** goes through a cache
  (`scripts/rpc-cache.ts`, kept a day in `~/.cache/evmcrispr-tests`), where
  each chain ends at one block: a fork at "latest" is the same fork in every
  test. A test that needs a newer block names its RPC itself
  (`EVMCRISPR_RPC_URL_<id>`). Start a node of a test's own with
  `startNode(args)` from test-utils: it finds the port and waits.
- **Browser tests**: `bun run test:e2e` in `apps/evmcrispr-terminal` builds
  the app and tests the build, which refuses IPFS content that does not
  match its address: give a fixture its own (`singleBlockCid`).
- **What the tests miss**: `bun test:coverage` gives the lines none runs;
  `bun test:check --sample 40` (or `--changed origin/next`) breaks the code
  one place at a time and lists what no test noticed. A miss is a place to
  look at: some breakages change nothing one can observe
- **Browser tests**: `bun run test:e2e` in `apps/evmcrispr-terminal`
- **Dev terminal**: `bun dev:terminal`
- **Dev website**: `bun dev:website`
- **Lint**: `biome check .`
- **Build all**: `bun run build` (uses turbo)

## Commits

- **Before pushing, regroup the commits by theme.** The steps a piece of
  work was done in (one commit per task, a fix on top of a fix) are not
  what the history should keep. Rewrite the unpushed commits into a few,
  one per feature or concern, each with a message that says what it
  brings. A reader of `git log` should see what changed, not how the
  session went.
- Where it is practical, each regrouped commit builds on its own.
- Regrouping must not change the result: check that the tree after it is
  the tree before it (`git diff <old tip> <new tip>` is empty).
- Commits already pushed are rewritten only when the owner asks, and then
  pushed with `--force-with-lease`.

## DSL Quick Reference

```
# Variables
set $x 42

# Execute a contract call
exec 0xAbC... "transfer(address,uint256)" @me 100e18

# Read from a contract
@get(0xAbC... "balanceOf(address)(uint256)" @me)

# Load modules
load aragonos
load sim

# Batch into single tx
batch (
  exec ...
  exec ...
)

# Aragon DAO operations
aragonos:connect <dao> (
  grant <entity> <app> <role>
  install <app> <params...>
)

# Change the acting context: the chain, the account, or both.
# Without a block it lasts until the end of the enclosing block (of the
# script, at the top level); with a block, for that block only.
switch gnosis
switch gnosis --as <address> (
  exec ...
)

# Simulate on a fork (--as and --on are optional)
sim:fork --as <address> --on mainnet (
  sim:set-balance @me 100e18
  exec ...
  sim:expect ...
)
```

`--from` as "transaction sender" (`exec`, `send`, `contracts:deploy`,
`proxies:clone`, `sim:fork`) is deprecated: write `switch --as` /
`sim:fork --as`. An option is deprecated with `deprecated: "<what to write
instead>"` on its definition; the analysis pass warns on each use.

## Documentation

- Reference docs: `apps/evmcrispr-website/src/content/docs/reference/<module>/commands/<name>.md`
- Guides: `apps/evmcrispr-website/src/content/docs/guides/`
- Doc generation: `scripts/generate-docs.ts` reads `_generated.ts` metadata
- `llms.txt` and `llms-full.txt` at repo root for LLM consumption
