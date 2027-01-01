# Changelog

## Unreleased

### `assert`, and the arrows after a line

- `assert [$a == $b]`: a comparison is written in brackets, where any operator can be used. What is known already is checked at once. `assert $a == $b` still works, with a warning that offers the new line. **Breaking:** `assert $a > $b` does not, since `>` is an arrow now.
- `@near(a b delta)` takes the place of `~=` and `--delta`, which still work with a warning. It can also be used in `if` and `loop`.
- `--because "the vault must cover withdrawals"` gives the reason of an assertion. A text after the condition still works, with a warning.
- `> $name` names what a command gives, or what a call returns in a smart block. `!>` and `?!>` capture that it refused. An arrow without a dash is about the command and one with a dash about the chain.
- `-> $tx` and `-*> $txs` capture the hash of a transaction, and of all of them. `$>` and `$*>` still work, with a warning that offers the new arrow.

### Execution boundaries

- An ordinary `batch` takes a plain helper that reads the chain (`@balance`) only in the `set` commands it opens with. A read after another command, or inside an opening `if`, is refused by the editor and by every kind of run, where it used to give the value from before the batch. Use `@helper!` for a value during the batch.
- Preparing a script, simulating it or cancelling it no longer lets a command write to a service or send with a key of its own. `eez:faucet` used to send while a script was only being prepared.
- `@evmcrispr/sdk`: `requireLive`, `ProjectionError`. `SimulationResult.diagnostic`: the lines of the action and of the read when the state after an action could not be had.

### One simulation per run

- `simulate()` runs the script as it is written, instead of inside a `sim:fork` put around its text, so the lines it names are the script's. A script that uses `sim:` commands needs its own `load sim`.
- A `sim:fork` inside a simulation starts from what was done before it, and only its own changes are undone when it ends. It inherits the backend. Another `--using` is refused once something was changed.
- A bridge transfer that no one delivered in a fork is said to be waiting, and no longer fails its box.
- Each simulated transaction has a block, a receipt and a time of its own, one block interval after the last. Blocks, receipts and logs of the fork can be read, and what the real chain did after the forked block cannot.
- A simulated transaction is refused when its `--nonce` is not its sender's next one, or when the sender lacks the value it sends. Both used to be adjusted without saying so. New: `sim:set-nonce`.
- A simulated transaction that reverts uses its nonce and pays its fee, on every engine.
- `SimulationResult` has `chains` (transactions, gas and suggestions by chain id), `pendingTasks` and `forks` (one result for each `sim:fork`). `actions` holds those of the script itself: a fork's are in `forks`. `suggestions`, `suggestionsTruncated` and `suggestionsError` moved to `chains[id]`.
- A read that reverts in a fork run with `revm`, `ethereumjs` or `rpc` fails at once. It was tried four times, which took a second.
- `@evmcrispr/sdk`: `SimulationSession.supports` and `ComposeCtx.supports` tell whether the fork can do something (`SimCapability`: `"traces"`, `"blocks"`, `"openCalls"`).
- `@evmcrispr/sdk`: the running simulation is `module.context.simulation` (`SimulationSession`), and no longer fields of the `sim` module.

### Reads while a script is prepared

- A run that only prepares its actions (`interpret()` without `onAction`) reads the state they leave. `vault:deposit` followed by `vault:redeem max` prepares the redemption of what the deposit gives, and so does a deposit made with `exec`. Before, every read was of the chain as it was.
- The first read after an action starts a private Revm fork, which needs the `sim` module registered. Each action runs on it once. A script that reads nothing after its actions starts none and is prepared as before.
- Where that state cannot be had, the run stops at the line that reads it and names both lines: an earlier transaction fails, or a batch is sent by an account with no delegation to send it with. Scripts whose account lacks the funds they spend used to be prepared with reads of the wrong state.
- A `sim:fork` in such a script starts after the actions before it.
- Inside a `batch`, a Safe's block or a proposal, a command reads the state that the calls before it leave, in every kind of run: `ens:set-resolver` then `ens:set-text` writes to the new resolver, `vault:redeem max` counts a deposit made in the same batch, and an approval is added only when the earlier calls leave too little. A call that fails stops the run at the next read after it. The `rpc` backend cannot do this and refuses such a read, as does a read after a call to another chain.
- The same holds in an `aragonos:connect` or `aragonosx:connect` block.
- Open CoW orders, TWAPs and the start amounts of Superfluid schedules share an allowance: `--allowance exact` covers every one of this script that is still open, also those placed with `--allowance keep`. One that was filled, cancelled or has expired no longer counts, and neither does one that is only proposed. `@evmcrispr/sdk/onchain`: `reserveAllowance`, `releaseAllowance`, `reservedAllowance`, `withoutReservations`.
- `superfluid:stream --from` sets the stream with the forwarder's own setter, so it also works in a smart batch.
- `@evmcrispr/sdk`: `BatchContext.route` and `outer`, `SimulationSession.openCalls`, `passedOnContext`.
- `@evmcrispr/sdk`: `task.ask(…, { still })` rechecks a deadline or a nonce before a request and after its answer. `InterpretOptions.carried` and `unseenBy`, for a command that makes its block's actions into something else. `ModuleContext.prepared`.

### Tasks a script can wait for

- `> $order` after a command names the task it gives: a CoW order, a bridge transfer. Where a text is asked for it is its plain value (the order's id, the transaction's hash). `wait for $order` goes on once it ended well, in the box it already has, and fails if it did not. It also stops the script when the next step is too far to wait for (a withdrawal that can be proven in days), and it refuses a task that only a finished `sim:fork` made. `--timeout` ends the wait, not the task. `wait 1h` is unchanged.
- What a command makes is named at the end of its line too: `contracts:deploy $bytecode > $contract`, `sign "hello" > $signature`. `sign`, `contracts:deploy`, `aragonos:new-dao`, `aragonos:new-token` and `aragonos:install` still take the name first, and the editor warns.
- **Breaking, commands that were experimental:** `aragonosx:install`, `aragonosx:new-dao`, `governor:propose`, `governor:timelock-schedule`, `proxies:clone` and `superfluid:create-pool` take it only at the end.
- In a smart batch a command can name what it computes on-chain: `> $order!`. It is kept as it was at that line, for the lines after it in the block, as with `set $order! …`.
- `@evmcrispr/sdk`: a command declares what it gives in `outputs` and leaves it with `output(name, value)`. `outputWasFirst` is for one whose name was its first argument.
- **Breaking:** a `>` between spaces is that arrow in every command, so a comparison goes in brackets, `assert [$a > $b]`, and a text that is only `>` between quotes.
- **Breaking:** `bridges:bridge`, `cow:sell` and `cow:buy` go on once the transfer arrived (or can be claimed) or the order is filled, in a run and in a simulation. `> $order $spent $received` also names what the order traded, and `!> Expired` captures one that nobody filled. `--async true` goes on at once. It is needed in an atomic block (a batch, a Safe's block, a proposal), for a withdrawal that takes days, and for an order that is valid for more than an hour.
- A host whose `onAction` gives no hash or receipt for what it sent cannot tell when a transfer arrives: such a line stops the script, and `--async true` does not.
- `wait for $a $b` waits for several tasks.
- Fixed: after `wait for`, the script could read the chain as it was before the wait.
- **Breaking:** in a simulation nothing else happens to a task by itself. An order or a transfer of `--async true` stays open: a change of chain no longer delivers it. `wait for $task` makes it end well, and the new `sim:trigger $order fill`, `expire` or `cancel` (and `deliver` or `ready` for a transfer) says what happens. What is still pending is said when the fork ends and is in `SimulationResult.pendingTasks`.
- New `@cow:order`: whether an order is waiting, open, filled, cancelled or expired.
- `@bridges:status` and `bridges:claim` take the transfer, or the transaction's hash with an index from 0 when it sent several with the same bridge. **Breaking:** the bridge and the source chain of `@bridges:status` are given by name: `@bridges:status($tx adapter:CCTPv2 fromChain:mainnet)`.
- A simulated CCTP claim does what Circle's attesters would have done in the claim's own box, and puts the fork back if part of it fails.
- Relays apply to a transfer whatever sent it, also an `exec`.
- In the terminal, hovering over a command, or over the variable that names its task, shows its box in the last run, for as long as the script is the text that ran. The read-only script shows it too, on a phone with a tap.
- `cow:twap max` in a smart block sells what the Safe holds when the block runs, and names the order's hash as `> $order!`. It requires `--offline true` and the new `--min-price`, the least that each whole unit sold buys. A fixed amount can use `--min-price` too. Before, `max` there was the balance at the time the script was written.
- `giveth:lock max` and `giveth:unstake max` work in a smart batch, with what can be locked when it runs: what was staked earlier in the same batch counts. New: `@giveth:lockable!`.
- A command that approves a token by itself has `--allowance`. `increase`, the default, adds what it spends to the allowance, also when there is enough: what was allowed before may be for something else, and after the spend it is as it was. It calls `increaseAllowance` when the token has it, and leaves an unlimited allowance alone. `exact` makes the allowance what it spends, an amount makes it that amount (refused when the line spends more), `unlimited` has no limit, and `keep` leaves it as it is. Before, a short allowance was replaced and a sufficient one used up. In a smart batch the allowance is read when the batch runs, right before the spend.
- `--no-approve true` is now `--allowance keep`. `giveth:donate` and `giveth:stake` still accept it, with a warning.
- `superfluid:auto-wrap` and `superfluid:grant-flow-operator` spend nothing by themselves: their `--allowance` is an amount, `unlimited` (the default) or `keep`, which changes an operator's permissions without touching its flow rate. In a smart batch `auto-wrap` still asks for it to be written, and now takes `unlimited`.
- `superfluid:schedule-flow` and `superfluid:vest` add the rate they need to what the scheduler may still stream, also when that is enough, since other schedules may rely on it.
- `sim:fork` simulates EEZ cross-chain calls on Revm, the default, so also in the browser. It took `--using anvil` before. Calls that cross more than once are still refused.
- The editor suggests the values of an option that has its own, such as `--allowance` and `giveth:donate-recurring --mode`.
- `@evmcrispr/sdk`: a word given to an option declared with the type `command` is that word in a smart batch too.
- The review warns of `increaseAllowance` only when the amount is unlimited, as of `approve`.
- `@evmcrispr/sdk/onchain`: `allowanceOption`, `allowanceCompletions`, `increasedAllowance`. `skipsApproval` is gone.
- `@evmcrispr/sdk`: `defineTaskKind`, `reference`, `openTask`, `outputs` and `waits` of `defineCommand`, `defineRelay` and `relays` of `defineModule`, `addNative`, `addToken`, `writeStorage`, `task.prepare` with `compute`, `capture`, `onFork`, `when` and `forEach`, `SimulationSession.transfers`, `act` and `attempt`. `Entry.of`: the line of the command a box is of. `@evmcrispr/core`: `taskCommandAt`. `@evmcrispr/editor`: `EditorProps.run`.

### What each transaction does (experimental)

- A run can say what each transaction does, in a box of its own below the command's: by the clear signing registry (ERC-7730) when that describes the call, with who describes it, and by its ABI when not. It is off until switched on: **Transaction details** in the menu of a script, or `evmcrispr run --details`. The review and a paused run show the same.
- A copy of the registry ships with EVMcrispr and is read only when this is on. The names and decimals of tokens are all that is asked of the chain.
- `@evmcrispr/core`: `EvmlConfig.details`, `actionDetails`, `clearSigningCopy`, `namesFrom`, `withSignatures`. `Entry.describes`: an entry that only says what something does. `TransactionAction.written`: for review only.
- `@repo/ui`: `Menu.CheckItem`.

### Terminal: scripts become spaces

- A script is now a **space**, stored in IndexedDB instead of localStorage. Existing scripts are migrated on first load; the old storage is left in place. The same space open in two tabs stays in sync. Nothing needs saving any more.
- The title of a script is its first comment. The title field is gone, and a script no longer needs a title to be shared.
- Ctrl+Z also undoes what the assistant changed, one step per message. Undo history no longer survives a reload. The chat's per-edit Undo button is gone.
- Sharing a script no longer changes the address bar.
- Editor: Monaco 0.57.0. Embedders must serve `monaco-editor@0.57.0/min/vs` at `/vs`.
- New package `@evmcrispr/space`.

### Terminal: the Space tab, and runs that pause

- The side panel has three tabs: **Space**, **Agents**, **Reference**. Space replaces Library and Console: the list of spaces, with marks for unreviewed changes and for a run in progress, paused or watching, and inside a space its **timeline** of revisions and runs.
- A revision row offers View (without loading it), Load in editor, Open in new space and, for a change the assistant made, Restore to before. Loading or restoring a text that was not approved before leaves the script unreviewed.
- A run is a card in its space's timeline, with its console, and survives a reload. A run left unfinished by a tab that was closed shows as interrupted.
- A run no longer ends when you open another space or decline in your wallet: it **pauses**, holding its next wallet request, until you press Resume or Cancel. Resume is offered next to the held action: what it will send, to whom, and since when. A run that only follows status boxes, and simulations, keep going. Cancel always ends the run.
- A run says it is over once its end is stored. Reloading or closing the page the moment it said Done could lose its output, and showed it as interrupted.
- A space runs in one tab at a time; another tab shows the run and cannot start one. Each run has its own worker.
- The mobile review's simulation is recorded as a simulated run.
- `@evmcrispr/sdk`: `ActionReport.status?(state)` and `ActionHoldState`, for a host that holds an action. `@evmcrispr/core`: `ActionHandlerCtx.onStatus?`, the worker protocol's `action-status` message, and `ExecuteOptions.prepareChain` to hold the change of chain asked before a script starts. Errors thrown when the wallet cannot be aligned keep their message and gain a `cause`. Hosts that hold nothing see no change.

### Terminal: the Agents tab, and an assistant that works across spaces

- The Chat tab is the **Agents** tab. Its only agent for now is the built-in Dappnode Nexus assistant, so it opens straight into the chat.
- Chats are stored in IndexedDB and belong to the browser, not to a script: there is no limit of 20 any more, a full storage no longer drops other chats, and existing chats are copied over on first load (the old storage is left in place). The last chat reopens on load, the open chat stays open when you move to another space, and each chat is labelled with the space it started in.
- The assistant works on the space you were looking at when you sent the message, even if you move on meanwhile. It can list your spaces and read another one (`list_spaces`, `read_space`), and its script tools take an optional `space`.
- Every edit carries a one-sentence explanation, shown on its card and, for the whole turn, on the revision in the timeline. The card links to the timeline; a revision made by the assistant offers **Open chat**.
- A simulation card shows what ran: the code and its logs. A snippet can be loaded in the editor or opened as a new space.
- The assistant asks before it edits a space that is not on screen (per space, per chat), and before it uses the web in a chat that has read other spaces, or the reverse. The answer is yours to give in the chat and is remembered for that chat.
- A space opened from an assistant's card, or from a revision whose text was not approved, starts unreviewed.
- What the assistant reads (scripts, timelines, web pages, contract source, simulation output) is handed to the model as marked, untrusted data.
- The same chat open in two tabs answers one message at a time; the other tab shows "Answering in another tab…" and catches up when it ends.
- `set_script_title` is gone: the title is the script's first comment.

**Breaking, `@evmcrispr/ai`:**

- The module-level `listChats`, `getChat`, `saveChat` and `removeChat` are removed: use `createChatStore()`, which returns the new `ChatStore` interface (also what `useChatAgent`'s `chatStore` option takes).
- `ScriptToolsHost`: `getTitle` and `setTitle` are removed; `getScript(space?)` may return `null` (no such script) or a promise; `applyStrReplace` and `applyWrite` take a third argument `ScriptEditRequest { explanation, space? }` and may be asynchronous; optional `listSpaces`, `readSpace` and `revisionOf` are new.
- `ScriptEditResult` no longer carries `revisionId`; a success may carry the `space` it landed in.
- Tools: `set_script_title` is removed. `edit_script` and `write_script` require `explanation` (one plain line, at most 200 characters; longer is rejected). `get_script`, `validate_script` and `simulate_script` take an optional `space`. `get_script` no longer prints a `Title:` line. `get_script`, `read_space`, `search_web`, `fetch_page` and `get_contract` return their content inside an "untrusted content" block (`untrusted()`, with `UNTRUSTED_RULE` for the system prompt). `list_spaces` and `read_space` exist when the host provides them.
- `ChatToolArtifact`: `script-change` loses `revisionId` and `undone` and gains `explanation` and `space`; `simulation` gains the optional `target`, `code`, `logs` and `revisionId`; a new `permission` kind is what a host returns when a call needs the user's word.
- `useChatAgent`: the `undoScriptRevision` option and the returned `undoRevision` are removed. `send(text, context?)` and `regenerate(context?)` take `{ scope }`, which the turn callbacks receive. New options `initialChatId` (an id, or `"latest"`) and `acquireTurn`. `ChatErrorKind` gains `"busy"`.

### Terminal: review before signing

- A script the assistant changed (or that changed from anywhere but your own typing) has to be **reviewed** before it can be executed for real or shared. Execute reads **Review changes** and opens the review; the mobile sheet shows it above the transactions. Simulating is never blocked.
- The review shows what changed since the text you approved, line by line, and the revisions recorded since then, with who made each and the assistant's explanation. It is a snapshot: if the script changes while the review is open, what you were reading stays on screen, **Approve** is disabled, and the new changes are shown when you ask for them. Approve approves exactly the text shown, and only after it has been on screen for a moment.
- Looking at a change does not run it. The review checks the script without fetching anything it names (a module loaded with `--from ipfs://…` is reported as not checked), and what the script would send is behind **Simulate to see what it would send**: simulating runs the script, and is recorded in the timeline like any other run. While a script is unreviewed, the editor and the read-only view do not fetch the external modules it names either.
- A space with no approved text (opened from an assistant's card, or from a revision that was not approved) shows its whole script as changed.
- While a script is unreviewed, the lines that differ from the approved text carry a mark in the margin, in the editor and in the read-only view.
- A change the assistant made offers **Revert this change** on its revision: that change is taken out and what was made after it is kept. If later edits touch the same lines it is refused, and **Restore to before** goes back wholesale. Both can be undone with Ctrl+Z, and the result is reviewed only if it is a text you approved.
- A revision's row says what happened: created, edited, imported (from a link), loaded, restored, reverted.
- `@evmcrispr/editor`: `MonacoEditor` and `Viewer` take `changedLines`, the 1-based lines that carry the mark, and `remoteModules` (default `true`): `false`, or a function of the analysed text that does not answer `true`, stops their analysis from fetching the external modules the script names.
- `@evmcrispr/core`: `script.validate({ remoteModules: false })` and `workspace.setRemoteModules(false | (script) => boolean)` leave `load --from ipfs://…` modules unfetched and unchecked, listed in the result's new `unfetched` (and `workspace.unfetchedModules`). The default is unchanged.

### Terminal: moving a space, sharing a revision, tidying a timeline

- **Export space…**, in the new menu of the timeline's header, makes a link to an encrypted copy of a whole space: its script, the revisions kept and its runs with their output. Anyone with the link can read all of it, permanently. Chats with the assistant and what you approved are not in it. Exporting is never held back by the review.
- Opening an export link asks before doing anything. **Restore** brings the space in where the browser does not have it; it starts approved, like a script opened from a share link. **Merge**, where you already have the space, replaces its script with the one in the link and adds the link's revisions and runs: the script is then unreviewed, and **Restore to before** on the merge's revision takes it back. **Open as copy** makes a new space from the script alone.
- What a link brings is marked **from an export** and never shown as yours: nobody can vouch for who recorded it or when. It cannot remove, replace or crowd out anything recorded in the browser, the output of an imported run is shown as plain text without links, and **Remove imported records** takes all of it out. A space keeps at most 300 revisions and 300 runs from links; the oldest taken in give way to a newer import.
- An export travels as the script's text and the timeline's records, not as the document's editing history. An export is refused, with the reason, when it is malformed or too large (about 6 MB encrypted).
- **Share** is on every revision row whose text is the approved one, and the toolbar's Share shares the script as a revision. A shared revision reads **shared** and offers **Copy link**, which gives the same link without uploading again. A space opened from a share link records the link on its first revision.
- The timeline's menu cleans: **Clear for me** hides what is there in this browser (Show earlier brings it back); **Clear timeline** removes every revision and finished run for good, keeping the script, unfinished runs and shared revisions; **Remove** on a revision or a run removes that entry. Each irreversible one asks first and says that exports and share links made earlier still contain what they contained.
- Removing a revision says what it does not reach before it is done: other revisions with the same text (counted), runs of it, the script on screen, chats, and links made earlier. A view or a review showing a removed revision closes, in every tab. Clear timeline also empties undo, the space's and the editor's own, in every tab. The stored document is rewritten as its present state whenever a space is opened, so text typed and deleted in an earlier visit does not stay in the browser's storage; text deleted since the page was loaded stays until the next visit, and the dialogs say so.
- Removing a space from the list asks first.
- Console output is plain text unless the host asks for markdown, and markdown never loads an image, never renders HTML, and links only to `https:` addresses, with the address shown. A console keeps at most about a million characters: the oldest output is dropped, with a line saying so. A run's downloadable output stops growing at a million characters and says so.

**Space exports need 0.12.0.** `load <module> --from "ipfs://<cid>#<key>"` reads the current script out of an export, so `@evmcrispr/sdk`, `@evmcrispr/core` and the CLI have to be released at 0.12.0 with this. Clients before 0.12.0 say an update is needed when they meet an export; script shares made by 0.12.0 still open in 0.11.

- `@evmcrispr/sdk` (re-exported by `@evmcrispr/core`): `SharePayload` (a script, or a space: `id`, `title`, `script`, `timeline`), `encryptPayload`, `decryptPayload`, `SPACE_MIN_VERSION` (`0.12.0`, stamped on exports), `SHARE_SUPPORTED_VERSION` (what this client reads), `SPACE_FALLBACK_SCRIPT`, `toBase64url`, `fromBase64url`. `SHARE_MIN_VERSION` stays `0.11.0` and is still what script shares are stamped with. `encryptScript` and `decryptScript` are unchanged; `decryptScript` and `resolveModuleSource` also read the script of an export. `unsupportedMinVersion` now compares against `SHARE_SUPPORTED_VERSION`.
- `@evmcrispr/space`: `parseTimeline`, `mergeable`, `CheckedTimeline`, `ImportRules`, `IMPORT_LIMITS`, `MAX_UNVERIFIED`, `MalformedExport`: the check of a timeline that arrives from outside and the rule for what a copy takes of it. Entries, run records and removals gain `unverified`, entries and runs `intake`; `RevisionSource` gains `"merge"`; `TimelinePatch` gains `forget`; `TimelineRecords` is the whole-timeline type `toPatch` returns. `mergeTimeline` lets a revision recorded locally replace an unverified one of the same id, never lets an unverified run replace a local one, and `head`, `shareOf`, `pruneRevisions` and `revisionsSinceApproved` no longer count unverified records.
- `@evmcrispr/editor`: `parseConsole`, `consoleSize`, `CONSOLE_LIMITS`; `ConsoleState` gains `size`, `dropped`, `unverified`; `reduceConsole` keeps a state within `CONSOLE_LIMITS`.

**Breaking, `@evmcrispr/editor`:** `<Console>` and `<EntryCard>` render output as plain text unless given `markdown`. Pass `markdown` to keep the previous rendering for runs your page made (the embeddable `EvmcrisprTerminal` does). In markdown, images are no longer rendered (their alt text is), links other than `https:` are shown as text, and a link is followed by its address; a box's links are shown only with `markdown`, only for `https:`, with their host.

### `switch`: one command for the acting context

- `switch [<chain>] [--as <address>] [( … )]` changes the chain, the acting account, or both. With a block, the change holds inside the block and the chain and account are put back when it ends, also on a failure or a `loop break`. Inside `--as`, `@me` is that account; a simulation impersonates it, and a real run only accepts the connected account (it stops, naming both, for any other).
- **Breaking:** a `switch` without a block now ends with the block it is written in. Inside an `if`, a `loop` iteration, a `def` body or a `sim:fork`, the chain and the account the block was entered with are back when it ends (in a real run the wallet is moved back too, unless the script stopped). A `def` can no longer leave its caller on another chain. At the top level of a script nothing changes: it lasts until the next bare `switch` or the end of the script.
- A `sim:fork` whose block ends on another chain returns to its starting chain when the block ends. A transfer bridged back to that chain is delivered then, instead of being reported as never delivered; the warning stays for chains the fork is not on, and names them. Suggested assertions are now also reported for a run that ended on another chain.
- `simulate()` starts its fork on the chain of the script's leading `switch` (`sim:fork --on`), and as its literal `--as` account when no `from` is given.
- `sim:fork` takes the same two as options: `--as <address>` (what `--from` was) and `--on <chain>`, which forks the named chain whatever chain the script is on and ties `--block-number` to it.
- **Deprecated:** `--from` as the transaction sender, on `exec`, `send`, `contracts:deploy`, `proxies:clone` and `sim:fork`. It still works; the editor and `validate` warn (`deprecated-option`) and say what to write: `switch --as <address> ( … )` or `sim:fork --as`. It is no longer offered by completions. `--from` on the superfluid commands and on `load` is unrelated and unchanged.
- `simulate({ from })` wraps the script in `sim:fork --as`.
- `@evmcrispr/sdk`: `OptDef.deprecated` (the replacement, as a sentence); `NodesInterpreters.dispatch(actions)` sends actions ahead of a command's return, once. `@sender` follows the account again after a sender block ends.

### Smart block syntax

Smart payloads use `!(...)` with `batch`, `safe:propose`, `safe:propose-offline`, and `safe:execute`. Ordinary `(...)` blocks keep their existing semantics, including inherited smart execution for nested control flow.

`safe:propose-offline $tx <safe> !(...)` compiles smart payloads into Safe transaction JSON for review with `@safe:verify`. Salt and nonce remain optional; use matching `--salt`, `--nonce`, and other compilation inputs to reconstruct a transaction, or keep its JSON.

### Safe: commands named after where the result goes

The experimental `safe` module has one command per step and destination. The command name says where the result goes: the Safe Transaction Service (`propose`, `confirm`), a variable holding JSON (`propose-offline`, `confirm-offline`), or the chain (`confirm-onchain`, `execute`). The argument says what it acts on:
- a command block, or `cancel` for a rejection;
- a quoted message;
- a nonce, or a 32-byte hash (`--message` for a safeMessageHash);
- Safe transaction or Safe message JSON.

Exported JSON is now called a Safe transaction or Safe message (formerly "package"); its format is unchanged, so JSON exported earlier still imports.

- `safe:confirm <safe> <hash>` confirms a transaction or message queued on the service. `safe:confirm-offline $var <safe> <json | hash>` adds your signature to JSON, or exports a queued item with its confirmations. `safe:confirm-onchain` (formerly `approve-hash`) confirms with `approveHash`.
- `safe:propose` also posts signed JSON (its first owner signature proposes, the rest become confirmations, no wallet prompt) and queues Safe messages. It refuses consumed nonces.
- `safe:propose $safe cancel --nonce 42` and `safe:propose-offline $r $safe cancel --nonce 42` create the rejection the Safe web app uses: a zero-value call to the Safe itself.
- Safe messages (EIP-191 text or EIP-712 typed data) work on the service and as JSON. `@safe:signature` returns the packed owner signatures, e.g. the EIP-1271 signature a dapp asks for.
- `@safe:verify(<safe> <nonce | hash | json> message: abi: no-rpc:)` returns the review as JSON: integrity-checked hashes, decoded calls, warnings, signature checks, readiness, and competing transactions at the same nonce. A nonce with several queued transactions is an error listing them.
- Owner Safes are seamless: `confirm`, `confirm-offline`, `confirm-onchain` and `propose` find how your wallet owns the Safe — directly or through owner Safes up to three levels deep (`--via` picks among several). An owner Safe you complete alone signs off-chain (EIP-1271, no gas) or sends `approveHash` in one transaction; one that needs more signatures gets its `approveHash` proposed in its own queue, as in Safe{Wallet}. Offline, each of its owners adds a signature under it in the JSON until its threshold is met, and `@safe:verify` shows the progress.
- Contract signatures follow the parent Safe's version: Safe >=1.5.0 checks owner Safes with the hash through `isValidSignature(bytes32,bytes)`, older Safes with the preimage through the legacy `isValidSignature(bytes,bytes)`. Previously every Safe used the legacy form, so owner-Safe signatures for Safe 1.5.0 were rejected.
- `safe:execute <hash>` packs the service's confirmations like JSON signatures, so contract signatures from owner Safes execute correctly.
- `safe:confirm-onchain` also confirms Safe messages (`approveHash` of the safeMessageHash).

**Breaking changes (experimental `safe` module):**

| Before | After |
|---|---|
| `safe:propose $safe (...) --no-api true --unsigned true --as $tx` | `safe:propose-offline $tx $safe (...)` |
| `safe:propose $safe $tx --no-api true` | `safe:confirm-offline $tx $safe $tx` |
| `safe:execute $safe $tx --no-api true` | `safe:execute $safe $tx` |
| `safe:execute $safe (...) --no-api true --nonce 7 --signatures [...]` | `safe:propose-offline` the block, `@safe:merge` the signatures, then `safe:execute $safe $tx` |
| `safe:verify $safe <nonce \| hash \| $tx>` (`--as`, `--abi`, `--offline`) | `print @safe:verify($safe <nonce \| hash \| $tx>)` (`abi:`, `no-rpc:`) |
| `safe:verify $safe (...)` | `safe:propose-offline` the block, then `@safe:verify` |
| `safe:verify ... --nested-safe $owner` | `@safe:verify` on the owner Safe's `safe:propose-offline` of `safe:confirm-onchain $safe <hash>` |
| `safe:verify-message $safe "text"`, `@safe:messageHash` | `safe:propose-offline $msg $safe "text"`, then `@safe:verify($safe $msg)` |
| `safe:verify-message ... --format bytes` (nested owners) | `safe:confirm-offline $tx $safe $tx` from an owner of the owner Safe |
| `safe:approve-hash $safe <hash \| $tx>` | `safe:confirm-onchain $safe <hash \| $tx>` |
| `safe:approve-hash $safe (...)` | `safe:propose-offline` the block, then `safe:confirm-onchain` |
| report field `package` | `safeTransaction` / `safeMessage` |
| `@safe:merge(package ...)` argument name | `@safe:merge(base ...)` |
| `SafePackage`, `parseSafePackage`, `transactionPackage`, … in `@evmcrispr/module-safe/transactions` | `SafeSignable`, `parseSafeSignable`, `transactionSignable`, … |

### Safe delegates

- New `safe:delegate add <safe> <account>` lets another account propose transactions of a Safe on the Safe Transaction Service for the connected owner, without confirming them (`--label`, `--expires`); `@safe:delegates(<safe>)` lists them. `safe:delegate remove <safe> <account>` removes it, run by the owner who added it or by the delegate itself.

### Safe v1.5.0

- The safe module uses Safe v1.5.0: `safe:new` deploys with the v1.5.0 proxy factory, CompatibilityFallbackHandler and MultiSend contracts, and `@safe:address` predicts with the v1.5.0 proxy creation code, so predicted addresses differ from before.
- `safe:new` creates Safes the way Safe{Wallet} does: the plain singleton plus a `SafeToL2Setup` delegatecall in `setup()` that switches the Safe to the L2 singleton on every chain but Ethereum mainnet. The same owners, threshold and salt now give the same address on every chain, including mainnet, which is what the Safe web app's "Add network" requires.
- The zero-salt CREATE2 deployment used on chains without Safe's canonical factory (the EEZ devnet) now holds the v1.5.0 contracts, plus the plain singleton, SafeToL2Setup and SafeMigration, at new addresses; redeploy it with `DEPLOYER_KEY=… bun modules/safe/scripts/deploy-create2.ts <rpc…>` (`--print` lists them).
- New `safe:upgrade` moves a Safe v1.3.0 or later to v1.5.0 through Safe's `SafeMigration` contract, like the Safe web app's "Update Safe": one delegatecall that keeps the Safe's L2 or plain flavour and any custom fallback handler. `@safe:verify` recognizes the migration instead of warning about the delegatecall.
- Module guards (Safe v1.5.0): `safe:set-guard --module` and `safe:remove-guard --module` set and clear the guard that checks every module transaction, and `@safe:guard(safe module:true)` (and its `!` face) reads it. `--module` refuses a Safe below v1.5.0 unless a `safe:upgrade` earlier in the same block upgrades it. Both guard commands now check that the address reports the right guard interface before emitting the call, instead of leaving a bare `GS300`/`GS301` revert.

### Deterministic Safe addresses

- `@safe:address(owner salt)` predicts the single-owner Safe deployed by `safe:new owner --salt salt`, with salt defaulting to 0. Both use the selected chain's Safe deployment profile and predict without RPC access.
- The helper identifies the initial deployment configuration; it does not check deployment or current ownership. Safe ownership and threshold remain configurable.

### `@sender`: who the calls come from

- New std helper `@sender`: the account the current calls are sent from. It is `@me` (the connected wallet) at the top level and, inside a block that executes as another account, that account: the Safe in `safe:propose`/`safe:execute`, the last forwarder in aragonos `forward`, the DAO in aragonosx `propose`, the governor's timelock (or the governor) in `governor:propose`/`queue`/`execute`/`cancel` and the timelock in `governor:timelock-schedule`/`timelock-execute`. `batch` stamps it as the batch sender. `@me` never changes meaning.

### Named arguments and records

- Helper calls accept named arguments: `@helper(val opt:3)` fills the `opt` argument by name, after any positional args and in any order. Optional args become skippable (`@http:fetch($url auth:$token)`), and helpers can declare named-only options (shown as `name:<value>` in their docs).
- Record literals: `[a:1 b:2]` is sugar for the entries array `[["a" 1] ["b" 2]]`, with a new `record` arg type validating the shape. `zk:prove --inputs [a:3 b:11]` uses it; the entries-array and JSON-string forms keep working.
- New `@lang` helpers over records: `@keys`, `@values`, `@lookup`.
- The editor understands the syntax end to end: highlighting, `name:` completions for optional args, signature help, hover cards, and diagnostics for unknown/duplicate/misplaced names.
- A `name:value` bareword inside helper parens or array literals now means a named argument, not a literal string — quote it (`'name:value'`) for the literal; URLs (`ipfs://…`, `https://…`) are unaffected. The experimental compile helpers use this natively: `@contracts:solidity($src runs:1000 via-ir:true optimizer:false)` replaces the quoted option strings, and the zk setup/tree helpers take `ptau:` / `system:` / `lean:` / `depth:` / `pad:` the same way.

### `@contracts:solidity` returns the whole compilation

- `@contracts:solidity` (experimental) returns `[bytecode json name compiler]`. `contracts:deploy` and `contracts:verify --source` take it whole: `set $build @contracts:solidity($src runs:200)`, `contracts:deploy $c $build`, `contracts:verify $c --source $build`.
- **Breaking**: `@contracts:solidity.standardJson`, `@contracts:solidity.contract` and `@contracts:solidity.compiler` are gone. Destructure instead: `set [$bytecode $json $name $compiler] @contracts:solidity($src)`.
- Fixed: compiling the same source again with other `libraries:` addresses returned the first result.

### `contracts:verify` reads the license from the source

- **Breaking**: `--license` is gone. The license submitted is the one the `// SPDX-License-Identifier:` header of the contract's source file names, or none when there is no header, also when mirroring.
- Fixed: a contract whose source was loaded from a URL (`ipfs://…`, `https://…`) could not be verified on Etherscan, which did not find a contract in a file named by its URL.
- Fixed: after a plain deployment rehearsed in `sim:fork`, the real one bound the address of the next nonce, so `contracts:verify` looked for a contract that was not there.

### Helpers return numbers and booleans, not their text

- Every helper that gives a number or a boolean now returns the value itself. `@balance`, `@date`, `@nonce`, `@gas.price`, `@gas.estimate`, `@token:amount`, `@token:decimals`, `@token:allowance`, `@token:totalSupply`, `@bridges:fee`, `@lending:debt`, `@lending:maxBorrow`, the `@vault:*` amounts and the `@tx.*` numbers returned text, which `@calc` refused; so did `@bool` and the `verify`, `includes`, `all` and `any` kind of helpers. `@evmcrispr/sdk` refuses a helper that returns the text of what it declares.
- `@http:json.format` writes every number between quotes, with all its digits: `30` gives `"30"`. Only the amounts that came as text were quoted, and any other number above 2^53 was rounded. A service that asks for a plain number gets one with `key: number` in the template: `"{name, age: number}"`.
- The on-chain (`!`) face of a helper takes its arguments by name, in any order, and refuses the ones it does not have. It took them by position and ignored the names.
- `@evmcrispr/sdk/onchain`: `defineReadHelper`, for a helper that returns what one function of a contract answers.

### One block for what a transaction is made of, and live names

EVML has a specification (`docs/superpowers/specs/2026-12-30-evml-spec-design.md`), and this is its version 1.

- Everything a script reads from a chain for one transaction comes from one block, asked for by its hash: calls, helpers and commands alike. The next block is taken after a transaction is sent, or when the script waits. A value may be a few seconds older than before; two values never come from two different states. If the node loses the block, the read fails instead of answering from another one. A test node must answer `eth_getBlockByNumber`.
- While a transaction waits for the wallet, its box says which block its values come from, and its time. When some are older, such as a balance read before an earlier transaction, it says so and from which block. (W4, W5)
- The editor suggests live variables (`$x!`) and on-chain helpers (`@calc!`) only where they can be used: in a smart batch, in a definition with live parameters, and for helpers also in an assertion. It offers to add a missing `!`, in every place the variable is written.
- What is known only while the transaction runs is written with a `!`: `> $shares!`, `set $half! @calc!($shares! // 2)`, `loop $x! of ...`. It can be read until its `!( )` ends, not only in the block that set it. The form without the `!` still works, with a warning.
- Inside an `if` decided on-chain, a variable from outside cannot be assigned: the new value was lost.
- `set` cannot assign a loop variable or a parameter: the value was hidden.
- The options of your own commands can be read, `--fee` as `$fee`.
- Warnings, which become errors or change meaning in a later release: a definition that reads the parameters or loop variables of its caller, a type or text in a definition's signature that means nothing, and a parameter named like a variable given after it.
- **Breaking:** what a capture takes from an event, an error or a receipt keeps its kind: a number is a number, where it was its text, so `$amount == "42"` is written `$amount == 42`.
- `x::name(...)` picks an overloaded function by the number of arguments, and asks for the full signature when that does not decide.
- `loop $x of` takes at most 10,000 items.
- A wrong number of arguments is refused before the first line runs, also for the commands of a `def`; it stopped the script where that line was, after sending the ones before.
- Two definitions of the same name in one block are refused before the first line runs, also in a definition that is never called.
- **A live argument of a command defined with `def` is read once, where the command is called.** It was read again at each use, so a call in the body could change it, and an assertion on it could hold when it should not. A live list, text or bytes can no longer be such an argument.
- **Breaking:** the parameters of `def @name!` are marked like any others: `$x!` accepts a live value and `$x` only a known one. Write `def @double! "$x!: number -> number" @calc!($x! * 2)`. A live value given to `$x`, or a definition with one used in `@map!`, `@filter!` and the like, is refused before the first line runs.
- A definition's EVM types are checked. `$x: uint256` refuses `-1`, and `2.5` before the script starts; `$x: uint8` refuses `300`; the decimals a calculation leaves are cut. A live value that may not fit is checked when the transaction runs. The result of a helper is checked in the same way. `number` stays exact, with decimals and sign.
- A call to a live variable is written `$x!::{owner()(address)}`: the `!` of the variable is enough, and `$x!::!{...}` is an error. **Breaking:** the same for an on-chain helper without parentheses, `@name!::{...}` instead of `@name!::!{...}`.
- The signature of a definition can be written as a list, with a default for what may be left out: `def @share! [amount!: number  percent: number = 10] number @calc!($amount! * $percent // 100)`, and `--receiver: address = @me` for an option. Every type in it is checked. The form between quotes still works, and the editor offers to convert it.
- `def @x!` gives `@x` too: the same definition without its `!`. A `def @x` still comes first, and so do an import and a helper of `std` called `@x`. A helper whose two forms mean different things (`@governor:proposalState`) says so with `facesDiffer`, and a definition that uses it gives no `@x`. So do `@proxies:admin`, `@proxies:beacon`, `@proxies:implementation`, `@safe:modules`, `@receipts:block.hash`, `@lang:lookup`, `@sigValid`, `@bytes` and `@abi.decodeCall`.
- `@contracts:slot.mapping.string` gives the slot of a string key, also of one that reads as hex. **Breaking:** `@contracts:slot.mapping` refuses a string key, with an error that names the new helper; write `@contracts:slot.mapping.string(1 "hello")` for `@contracts:slot.mapping(1 "hello")`. `@contracts:slot.mapping!` also refuses a live key of type `bytes`, for which the form without `!` could give another slot. The page of the helper says what to write for `bytes`.
- A command written with `def` shows one box while it runs. Its title is the first line of the comment above the `def`, with the values of the parameters it names (`# Transfer the ownership of $contract to $newOwner.`), and below it are the other values and each `exec` and `send` of the body. Before, each call had a box of its own, and the comment was not shown.
- A helper in the title of a definition is replaced by its result: `# Delegate the votes of @token:symbol($token) to $delegatee.`, `# @ifElse($approved ? Approve : Revoke) ...`. It is given the parameters only, and may calculate or read the chain, but not use the wallet or a web service. A helper says that it may with `inTitles: true` (`defineHelper`); every `defineReadHelper` may.
- What boxes say is written in one way, in EVML and in TypeScript: a whole text with `$names`, `phrase("Send $amount to $account", { amount: tokenAmount(token, value), account: to })`. It replaces `words`, which was never released. A missing value, one the text does not name and a text put together by hand do not compile.
- The box of a smart batch says the commands in it, as that of a plain batch did, and apart those that depend on a condition decided on chain. A command in it that works before it sends no longer ends as "Not sent", and one that waits for something is followed.
- In a smart batch, a value that only the chain knows is said by its name in a box: "Grant a role to a new owner". In a title in EVML, `@orElse($who "an account")` says it in other words. A parameter of type `chain` is said by the name of the chain.
- In a signature, `amount: uint256 of $token` says which token a number is an amount of, so the box shows "100 USDC". It changes nothing that is sent. `to recipient: address` makes `to` a word of the call.
- **Breaking:** in a signature written as a list, a type that does not exist is an error, and `to: keyword` accepts only the word `to`.
- A module can have commands and helpers written in EVML, one `.evml` file each beside its `.md`. Thirteen of `acl` are (`owner`, `transfer-ownership` and others), and ten commands more: `approve`, `burn`, `burn-from`, `mint`, `transfer`, `transfer-from` and `set-approval-for-all` of `token`, `delegate` and `timelock-cancel` of `governor`, and `proxies:upgrade-beacon`. They send the same calls; the boxes of `acl` name the contract, an approval without a limit says so, and an argument of the wrong type is refused with the words of a definition. `@evmcrispr/sdk`: `evmlCommand`, `evmlHelper`.
- A live value declared as a narrow integer in a definition (`uint48`) is checked to be in its range. The check was lost when the result went on into `@calc!` or a comparison.
- A live argument that a command reads once, in its first line, takes no step of its own in a smart batch.
- `Entry` has `fields`, values with their names, and `Step` has `code` for a title that is code of the script.
- The comment lines above a `def`, and those beside its parameters, are its description: the editor shows them when you hover over its name, and beside its suggestion. What a script defines is suggested too. Publishing a module warns of each definition without one.
- **Breaking:** a space may follow the colon of a name, in a list and in a helper: `[a: 1]` is `[a:1]`, and `@f(a: 1)` is `@f(a:1)`. The first was a list of two values, `a:` and `1`.
- **Breaking:** `@abi.decode` refuses data that is not of the types you ask for, and `@abi.decodeCall` calldata that is not of its function's. They used to ignore what did not fit, such as other bytes before an address, and give a value that was not in the data. `@abi.decode!` and `@abi.decodeCall!` already refused it for the value they select.
- Two calls of your own helpers on one line could read each other's parameters and give a wrong value: `print @f(1 10) @f(1 2)`. The same happened to `@sort` with a function.
- `def @name!` works inside a module, inline or loaded with `--from`: call it as `@access:owner!(...)`, import it, or give it to `@map!`, `@all!` and the like. Before, it always failed with "does not support on-chain evaluation".
- **Breaking:** the address of `load --from` is written in the script. One computed with a variable or a helper is refused.
- `$x!` works inside every on-chain helper and call, such as `@abi.encodeCall!("f(uint256)" $x!)` or `$c::!{add(uint256)(uint256) $x!}`. It was refused in many of them.
- A whole number is accepted as a `bytes32` inside lists and tuples too.
- An `intN` read on-chain can be given where a nested call takes a `uintN`, and the reverse. Its value is checked when it runs.
- An on-chain helper of a module is written with its module, as any other: `@lang:len!(...)`, not `@len!(...)`. The short form works for now, with a warning; a name imported by `load lang [@len]` stays as it is.
- **Breaking:** a lens marks one value: `[$ $]` and two `...` in one list are errors, and so is an error arrow with nothing after it (`send $c -!>`).
- `@ifElse!` and `@orElse!` take a known number beside a signed live one: `@ifElse!($ok! ? $vault::!{pnl()(int256)} : 0)`.
- `def return` works in a definition called inside a live `if`, and says what to write when it depends on a live condition itself.
- `--value` follows the rule of the other amounts: the decimals of a calculation are cut, and a negative value is refused (`exec`, `send`, `contracts:deploy`, `acl:execute-scheduled`).
- A simulation in the browser waits less for the network: the forked block and what goes with it are asked for at once, and what a read needs is asked for ahead, as for a transaction. Supplying to Aave takes about 14 waits where it took 19.
- A run starts sooner: the WebAssembly file of the parser is decoded in 2 ms where it took 20 (Node 26), and viem's chains are no longer listed in each run.
- Scripts are read 20 to 100 times faster, by the parser of the EVML reference implementation, written in Rust and compiled to WebAssembly (`packages/core/src/parsers/reference`). A script of 600 lines is read, checked and run in 23 ms, where it took 300. What it does not accept goes to the TypeScript parser, whose messages are the same as before; so does every script where WebAssembly may not be compiled.
- The columns after a string of several lines are right when its last line has characters other than ASCII.
- `1e99999999` is refused at once: it froze the page.
- A share link says the language version of its script. One made with a newer version is not opened: "This script needs a newer EVMcrispr".

### Expressions are typed like Solidity

`@bool`, `@ifElse` and conditions follow the rules their on-chain (`!`) faces already had, so an expression means the same with and without `!`.

**Breaking changes:**

- The two sides of a comparison are of one kind. Text beside a number, a boolean beside a number or its text, and an address beside a number are errors; they were silently `false`, or converted.
- A condition is a boolean: write `$x > 0`, not `$x`. It holds for `and`, `or`, `not`, `@bool`, `@ifElse` (also `@ifElse!`), `if`, `loop until` and what the function given to `@all`, `@any`, `@filter`, `@find`, `@count` and `@unique` returns.
- Text becomes a number or a boolean only when asked, with `@num("2")` and `@bool("true")`. Options and arguments that take a boolean refuse `"true"`, and `@sort` orders numbers written as text as text.
- Fixed: two calls of your own helpers on one line could read each other's parameters and give a wrong value: `print @f(1 10) @f(1 2)`. The same happened to `@sort` with a function.
- The editor marks an expression that fails whatever its values are, before the script runs: `"2" == 2`, a number used as a condition, a boolean in `@num`. It follows literals, variables, the types written in a call and the return types of helpers, and stays quiet about a value it does not know.
- `@num` is exact: `@num(5 / 2)` is 2.5, where it was 2, and it no longer has a 256-bit limit. `@calc` is the arithmetic of Solidity. Its decimals are cut when it goes into a contract call, so `token:transfer @num($balance * 2 / 3) $usdc to $recipient` needs no rounding. A script that counted on `@num` dropping the decimals between two calculations writes `@floor`.
- A number written with decimals is refused where a whole number is needed, before the script runs: `token:transfer 2.5 $usdc` sent 2 base units, and now says to write `@token:amount($usdc 2.5)`. It is the same for `@num(2.5)` and for a variable set to `2.5`, while the result of a calculation is cut.
- A call takes as many arguments as its signature, and a tuple as many values as it has: what was left over was dropped. Numbers, bytes and text are checked inside lists and tuples as they are outside.
- An option is written once, and one the command does not have is refused by `set` and by your own commands too.
- `0x123` is refused: it has half a byte. So is `_` in a list that is a value (`set $x [1 _]`).
- Characters that cannot be seen, or that change how the text around them is shown, are refused anywhere in a script: two variables could look the same and be different.
- An event capture does not go together with a required failure (`-!>`, `!>`), which was then never checked.
- On-chain, a signed value is no longer compared with an unsigned one that does not fit `int256`: an `int256` of -1 was equal to a `uint256` of 2^256 - 1, so an assertion could pass when it should fail. A fixed number is refused when the script is built, and a live one fails the assertion, as `@calc!` already did. `@max!`, `@min!` and `@absDiff!` follow the same rule. So does the initial value of `@reduce!` with `add`, `mul`, `min` or `max`.
- `@token:amount` drops what is smaller than a base unit, on both faces. It rounded to the nearest one, which could be more than the amount given, and `@token:amount!` reverted.
- `@bytes32` refuses a number of more than 256 bits, which it cut.
- A boolean is not a number: `@num(true)` is an error, and so is arithmetic on a boolean read on-chain.
- Addresses and bytes are compared by value: `0xAB` and `0xab` are equal, where capitals made two addresses different. Bytes of different length are different.
- The variable of an error capture (`-?!> $e`, `?!> $e`) holds a boolean, so `if $e` works and `$e == "true"` is an error. `@http:json` gives a boolean for a JSON boolean, `@keys` keeps numbers as numbers, and `@block` returns numbers.

### Declared errors: refusals a module documents

- A module declares the ways a command or helper can refuse to run, next to its arguments and options: an `errors:` block names each refusal, describes it and gives it typed fields, and the run context's `fail(name, fields, message)` raises one with the human message written at the raise site. Declared errors are ABI-encoded like a contract's custom errors, so scripts accept them by name and destructure their fields exactly like a revert — with the new refusal arrows, never by matching message text.
- New capture arrows for build-time failures: `!>` (required) and `?!>` (optional). A script accepts a refusal by name: `cow:twap … ?!> BelowMinimum [$minimum]`. A name after a refusal arrow resolves in the declarations of the command and of the helpers on its line, and nowhere else. Spell `Name(uint256)` to pick one signature exactly. Reference pages gained an **Errors** section listing them, and the editor offers them (with their destructure templates) after `!>` / `?!>`, hovers them, and flags an ambiguous name or an oversized destructure before you run.
- Helpers declare errors the same way. A helper's refusal is a build-time failure of the command line that evaluated it, and a refusal capture on that line catches it. The command body does not run, its result variable is not assigned (an existing binding keeps its value), and the capture writes only its own named variables — it does not hand the helper a replacement value or resume it. `set $x @h !> Failure [_ $x]` binds a field to `$x` as an ordinary destructure.
- `!>` / `?!>` catch any capturable failure raised before a transaction is sent — a declared error, a helper refusal, a failed preflight, an amount below a protocol minimum, a missing argument, a read that reverts in an inline `::{…}` call on the line. They work on commands that send nothing, such as `set`, and inside a collecting block (`batch`, `safe:execute`, proposals), where the refusal happens as the line is composed and the actions prepared by the other lines are let through. Inside a smart batch (`batch !(...)`) a matched refusal rolls the plan back to that line's checkpoint.
- Capturing a failure is not a rollback: variables bound earlier, off-chain effects and the transactions a multi-action command already sent all stay.
- Declarations list a module's supported refusals, not every possible exception. A declaring command can still fail in undeclared ways, and an undeclared helper failure — a missing variable, a typo, a read that reverts inside the helper — stays a script error that neither `?!> $e` nor `-?!> $e` swallows.

**Breaking changes to existing captures:**

- `-!>` / `-?!>` capture **only** a revert of the transaction the line sent. A line carrying just revert captures that fails before sending propagates that failure untouched, and its revert flags stay unset; build-time refusals are captured with `!>` / `?!>` instead. A bare name that the line declares is rejected after a revert arrow (`"SameToken" is a refusal declared by this line; capture it with !> or ?!>`); when a contract really does revert with an error of that name, spell the signature inline.
- Revert captures are refused inside a collecting block (`batch`, `safe:execute`, proposals) — no inner line can observe the outer transaction's revert, so capture it on the block command. Inside a smart batch (`batch !(...)`) they are refused with a pointer to the on-chain form: `assert @reverts!(<target>::!{<signature>} -!> Name())` for `-!>`, and `if @reverts!(<target>::!{<signature>} -!> Name()) ( … )` for `-?!>`. Refusal captures are allowed in both.
- Requiring both timings on one line (`!>` together with `-!>`) is rejected before the script runs: a line cannot refuse before sending and revert after. Requiring one while permitting the other is fine, and a mixed list evaluates each family at its own time.
- Several error captures on one line are an alternation, not a conjunction: the line is accepted when **at least one** clause matches, each flagged clause reads `true` / `false` for its own match, and only the matching clause's destructure is applied. A list of required clauses is a required alternation rather than several requirements, and a mixed list requires the failure while accepting any matching clause.
- When no clause matches, the original failure propagates unchanged instead of becoming `expected error "X" but got "Y"`: a revert stays a revert and a refusal stays itself, with the failing line's location. An optional named capture no longer turns a mismatched failure into a `false` flag and carries on — only success does that.
- Error captures of either family on block commands (`if`, `loop`, `def`) are refused before the block runs, instead of after it had already executed its transactions.
- Revert captures observe only the actions a command returns. A few commands send a transaction from inside their body (`giveth:donate`, `token:permit`, `safe:propose`, `std:sign`), so a revert there surfaces while the line is still running and is a refusal of the line: catch it with `?!> $e` or an inline signature, not with a revert capture.

### Token

- New experimental helper `@token:holdings(address chain?)`: the ERC-20 tokens an account holds with a nonzero balance, as indexed by the chain's Blockscout instance (keyless), returned as addresses in the explorer's order. Read live amounts with `@balance` before spending them. Together with the TWAP rounding and the refusal captures below, "swap everything an account holds to USDC" is a four-line loop.
- `@token:holdings` declares `NoExplorer(chainId)`, raised only when the chain has no Blockscout instance to ask. The command line that evaluates the helper captures it with a refusal arrow: `set $tokens @token:holdings($safe) ?!> NoExplorer` permits it (the `set` does not happen, so an existing `$tokens` keeps its value), and `!> NoExplorer [$chain]` requires it and binds the chain id.
- An explorer that cannot be reached, answers with a non-OK status or returns something other than a token list is an outage, not a missing explorer: it stops the script, and no `NoExplorer` capture silences it. An account holding no ERC-20 still returns an empty list.

### Swaps: every compatible pool, no venues

- **Breaking:** `swaps:swap` and `swaps:swap-to` have no venues: they search every Uniswap-compatible source deployed on the chain (Uniswap V2, V3 and V4, SushiSwap V2, Honeyswap) in one pass and take the route that delivers most once its gas is paid. A route mixes only what one router runs: Uniswap's versions through the Universal Router; any other route stays on one source and its own router. Every quote is read from the chain.
- `--only [<source> ...]` narrows the search to a family (`uniswap`, `sushiswap`) or one version (`uniswap-v3`).
- `--via` swaps through the pools it names instead of searching: `[pool:<address>]` for a V2 or V3 pool (it must be its factory's, of one of the chain's sources), `[out:<token> fee:<n> tickSpacing:<n> hooks:<address>]` for a V4 pool (it must be initialised), and `[share:<weight> hops:[...]]` paths for a route that splits its input. A split runs in one Universal Router call and pays the recipient what all paths deliver, at least the minimum.
- New helper `@swaps:uniswapRoute(amount tokenIn tokenOut exactOut:?)`: the route Uniswap's Trading API finds, as the records `--via` takes. Only the pools are used; the swap is built, checked and quoted here. It needs `$swaps:uniswapApiKey`.
- `@swaps:quote` and `@swaps:price` take `only:` and `via:` instead of a venue, and return numbers.
- Moving from the removed forms:
  - `--using Honeyswap` (or `SushiSwap`, `UniswapV3`...) → `--only [honeyswap]` (`[sushiswap]`, `[uniswap-v3]`...); `--using Uniswap` → `--only [uniswap]`, or nothing.
  - `--fee <tier>` for an amount known only when the script runs → `--via` with the pool, and `--min`/`--max` as before.
  - `--using UniswapAPI` → `--via @swaps:uniswapRoute(...)`.
  - `--using CoWSwap` → `cow:sell` / `cow:buy`.
  - `--using Delora` and `--using Balancer` are gone, with `$swaps:deloraApiKey`. A swap into a token on another chain is a `swaps:swap` followed by a `bridges:bridge`.
  - `@swaps:quote(... <venue>)` → `@swaps:quote(... only:[<source>])`.

### CoW Protocol: the `cow` module

- **Breaking:** CoW orders leave `swaps` for a new experimental `cow` module: `swaps:swap --using CoWSwap` is `cow:sell <amount> <tokenIn> to <tokenOut>`, `swaps:swap-to --using CoWSwap` is `cow:buy <amount> <tokenOut> from <tokenIn>`, and `swaps:twap`, `swaps:twap-cancel`, `@swaps:twapStatus` and `@swaps:twapParts` are `cow:twap`, `cow:twap-cancel`, `@cow:twapStatus` and `@cow:twapParts`. `cow:twap` loses `--using`.
- **Breaking:** `cow:twap` places an order only from a Safe (inside `safe:execute` or `safe:propose`), which owns it and keeps what it sells until each part fills. From an account or an Aragon agent it is refused: run it from a Safe, created once with `safe:new` and funded. The 1-of-1 execution Safes it created for other senders are gone, and with them `swaps:twap-recover`: nothing leaves the Safe, so `cow:twap-cancel` alone stops an order, from the Safe that owns it. An execution Safe made before is still its owner's 1-of-1 Safe, emptied with an ordinary `safe:execute`.
- New helper `@cow:quote(amountIn tokenIn tokenOut)`: what CoW's orderbook quotes for an exact input.
- `cow:twap` sells the native token (the zero address) as its wrapped token, deposited by the Safe in the transaction that registers the order: no `swaps:wrap` before it. `max` of the native token wraps all the Safe holds of it. `@cow:quote` prices the native token as its wrapped token.
- `cow:sell` sells the native token through CoW's EthFlow contract, from an account or a contract: one `createOrder` call that carries the amount, with nothing to approve, sign or post. An expired order's amount goes back to its creator through EthFlow's `invalidateOrder`. Inside `sim:fork` the stand-in solver fills it through EthFlow.
- Fixed: an account's `cow:sell` and `cow:buy` posted the order before the relayer approval was sent, and CoW rejects an order the relayer cannot move. The approval is now sent and mined first, and the order signed and posted after it.
- An order is signed for the tokens, amounts and kind asked, never for what the orderbook's quote says: a quote for another token, amount or kind, or one carrying app data other than none, is refused and no order is placed.

- `cow:twap` rounds the sell amount down to a multiple of `--parts` instead of rejecting amounts that do not divide evenly, so a full balance is a valid amount. The leftover base units stay in the Safe and are reported in the log. Amounts below `--parts` base units are still rejected.
- `cow:twap` accepts `max` as the amount: the Safe's whole balance of the sell token, read when the script builds. This is what lets a loop over `@token:holdings` run inside `safe:execute`, where a `@balance` read after the first collected order is not allowed.
- `cow:twap` declares the orders it refuses to create, so a loop can skip them by name: `SameToken` (the buy token itself), `NoBalance` (the Safe holds none of it), `Unfunded(parts)` (less than `--parts` base units), `BelowMinimum(minimum)` (a part below the network's minimum order value, in USDC base units) and `NoQuote` (CoW declines to quote the token or order). `?!> SameToken ?!> BelowMinimum ?!> NoBalance ?!> Unfunded` on the command line skips exactly those, where a blanket `?!> $skipped` swallows everything.
- `NoQuote` covers only the rejection codes CoW documents for declining a quote: `NoLiquidity`, `InsufficientLiquidity`, `UnsupportedToken` and `SellAmountDoesNotCoverFee`. An unknown code, a server error, a timeout, a malformed response, an unavailable valuation, a temporarily suspended token and a quote that does not verify or does not match the request stop the script as before, even under a `NoQuote` capture. CoW API failures now report the rejection code alongside the HTTP status.
- **Breaking:** `cow:twap` binds the order hash instead of a JSON reference, and `@cow:twapStatus`, `@cow:twapParts` and `cow:twap-cancel` take only that hash. The rest is read back and verified on-chain: from CoW's programmatic-order indexer first, then from roughly the last six hours of blocks for orders it has not indexed yet (or while it is down). Saved JSON references no longer work; pass their `orderHash` field instead.

### Status boxes

- Transactions, Safe proposals and CoW TWAP orders show as status boxes
  that update while they happen: *Waiting for wallet → Sent → Confirmed*,
  *Proposed → 1/2 confirmations → Executed*, *Started → 1/4 executed → …
  → Finished*. Each is its own box, in the order they opened (a TWAP inside
  a Safe proposal comes first, then the proposal); a box follows the
  transaction or proposal that carries it, and ends with the carrier's
  reason when that fails (rejected in the wallet, reverted, replaced).
- A run stays open while a Safe proposal or a TWAP it created is still in
  progress, in the terminal and the CLI; Cancel (or Ctrl-C) stops
  following, and the boxes say "Stopped following" (the proposal or order
  itself is untouched). The CLI says when the script has finished and it is
  only following boxes. Simulations never wait: a box opened inside
  `sim:fork` ends when the fork does.
- A later line failing does not mark a posted proposal or a registered order
  as failed: those boxes end "Stopped following: the script failed". A
  transaction cancelled after it was sent says so ("Sent; stopped waiting for
  the receipt") instead of reading as never sent.
- The Safe transaction notice (its hashes and fields) and the "Sending transaction to …" line are gone: the transaction and proposal boxes show that progress. Review notices and allowed findings are no longer printed; a blocking finding is reported only as the command's refusal error, and `@safe:verify` returns the full review and the hashes a hardware wallet shows. Rejecting a transaction in the wallet ends the run as cancelled in the terminal, without an error message: the transaction box says so.
- The separate "Transaction confirmed" log line is replaced by the
  transaction's box. Every change to a box's detail is still logged as a line.
- The TWAP box appears only once its registration is confirmed, right after the box of the transaction or proposal carrying it (if that fails, only its box says why), is titled *TWAP 4 USDC → WETH*, and reads *Executed 1/4 (avg 2,709.5 USDC/WETH)*, the average price of what executed so far. Its bar has one segment per part: the running segment grows with its time, faint until it executes and solid after; executed segments link to their order on CoW Explorer, expired ones are hatched. A live countdown under the bar reads *Segment closes in 4m 12s* while the running segment has not executed and *Next segment starts in …* once it has (segments open on a fixed schedule).
- **Breaking, for modules and hosts:** `interpreters.box`, `interpreters.progress`, `onBox` and `onProgress` are replaced by `report`, the third argument of `run` beside `opts` (`note`, `warn`, `exact`, `busy` and, for commands, `task`), and by one listener, `onEntry`, for everything a console shows. A command returns a task, `passOn(actions)` or nothing: a bare list of actions does not compile. See *What to Show While a Command Runs* in the docs. Consoles saved by an earlier version open empty.
- An action that was sent or queued without a known result (a Safe App
  batch, a host that returned no receipt) settles as `unknown`, not
  `not-sent`.

### `@evmcrispr/sdk`: four entries, and one way to define a module

- `@evmcrispr/sdk` exports what a module is written with. What only a program that runs scripts uses (AST and parser types, arity, argument alignment, share envelopes, IPFS pinning, the RPC and explorer setters…) is in `@evmcrispr/sdk/host`.
- `@evmcrispr/sdk/onchain` exports what gives a module's commands and helpers an on-chain face, and `@evmcrispr/sdk/onchain/compiler` the expression compiler itself.
- The package declares `arcsecond` and `abitype`, which its code imports: installed alone, 0.11 could not be loaded. `@evmcrispr/editor` and `@evmcrispr/module-circom` also name every package they import.

**Breaking:**

- `defineModule` takes one object, `defineModule({ name, commands, helpers, types, constants, configs, chains, events })`, in place of a list of arguments; `static readonly events` becomes its `events`. A class that extends `Module` directly calls `super(data, context)`, where `data` is a `ModuleData` with a `name`.
- A name that moved to another entry has no alias in the old one, and what only the SDK's own code used is no longer exported.
- A command has no `compile` hook, and an amount goes into a call as it is, without `amountParam`.

**New, shared by every module:**

- An argument of type `keyword` is a word written as it is (`to`, `from`, `into`). The editor now flags a wrong one before the script runs.
- `chainArgType`, `module.setVariable`, `collectBlock`, `asCalls`, `fetchJson` and `fetchGraphql`; in `/onchain`, `parseAmount`, `parseAmountOrMax` and `approvalsFor`.

**Behaviour changes:**

- `governor` proposals and `aragonos:forward` refuse a delegatecall, and `aragonos:forward` refuses native value. Before, they were sent as something else.
- A `governor` command inside a batch that already holds actions refuses, in its own block, a value read while the script is built: the actions before it could change that value.
- `superfluid:distribute-flow` and `superfluid:schedule-flow` refuse a rate too small to be one unit per second, such as `1/y`, instead of setting it to zero.
- A simulated Across or CCIP delivery fails when the recipient's balance cannot be read, instead of taking it for zero.
- Bridges and `ens` take the name of a chain a module declares, such as `chiadoX`.
- `giveth:claim` claims for the account that sends it (the Safe, inside a Safe block) and not for the connected wallet.
- Most requests to web services (subgraphs, token lists, Across, Circle, Uniswap, Giveth) give up after 30 seconds, and their errors name the service.
- A read the network did not answer is an error that says so. It used to count as the contract's answer: a governor without a timelock, an app that is not a forwarder, an address that is not a Safe or a vault, a signature that is not valid, a deposit still pending.
- `@reverts` and `@orElse` no longer take a failure of the RPC a simulation forks for a revert.
- `aragonosx` finds a DAO's plugins, and `semaphore` a group's members, on RPCs that only search a few thousand blocks at a time.
- `safe:propose` stops when the Safe Transaction Service cannot say which nonces are queued, instead of proposing at a nonce that may be taken. A chain without a service, or a Safe it does not know, still uses the Safe's own nonce.
- `aragonosx` says when a plugin's metadata could not be read, instead of that the plugin takes no parameters.
- `aragonosx:new-dao` predicts the DAO for the account that creates it. `@contracts:account` and the address card do not call an account they could not read an EOA, nor show a tiny balance as zero.

## 0.11.1

A patch release: fixes for problems found right after 0.11.0 shipped, plus a few small editor and CLI improvements. No breaking changes.

### Fixed

- On-chain expressions: a contract that answers with more words than it declares no longer changes the arguments that follow it. `@calc!($c::!{n()(uint256)} + 10)` of a contract that answers `(6, 1, 2)` was 7, and is 16. The same for a value passed to a call, a list or tuple of a fixed size included, and through `@ifElse!`, `@orElse!` and the helpers that read by themselves. A value that is only compared was right, and compiles as before; elsewhere each such read is about 400 bytes longer.
- `@evmcrispr/sdk/onchain`: `firstWordParam(ctx, read)`, the one word of a read a helper builds by hand.
- `@evmcrispr/sdk/onchain`: `defineValueHelper`, for a helper whose value is made of a few reads (`read`, `add`, `sub`, `div`, `pow`, `mulDiv`, `gt`, `eq`, `ne`, `when`, `orElse`, `orStop`, `plainOnly`), written once for `@x` and `@x!`. Twenty helpers of `acl`, `ens`, `governor`, `lending`, `semaphore`, `superfluid`, `token` and `vault` are, and compile to the same calls as before or shorter ones, but `@semaphore:verify!`, which now checks that the answer is one boolean, and those of `ens` (below).
- `@ens:addr!`, `@ens:text!` and `@ens:contenthash.of!` refuse a name that keeps the record on a server (CCIP-read, as `*.cb.id` names do). An assertion cannot ask a server, and read it as if nothing were set.
- `@ens:owner!`, `@ens:expiry!` and `@ens:resolver!` of a name that is not a .eth one read ENS v1. They answered for the .eth name of the same label: `@ens:owner!(name.com)` gave the owner of `name.eth`. They, and `@ens:available!`, are written once with their plain forms.
- `@ens:fuses.of!` reads 0 for a name that has left the NameWrapper, which keeps its fuses. It gave the old ones. An ENSv2 name is refused, as `@ens:fuses.of` does.
- `@evmcrispr/sdk/onchain`: `compileValue(ctx, value)`, such a value in an expression that a command writes by hand, and `targetValue(target)`, a contract that `readTarget` gave as a value to read from.
- `@vault:share!` and `@proxies:implementation!` fail when the contract answers with something that is not an address. An assertion with `!=` passed.
- WalletConnect sessions are broken in production builds: `cross-fetch` is no longer externalized.
- Plain-CREATE address prediction (`reserveNextAddress`/`predictNextAddress`), and `--nonce` is honored in the sim backends.
- `simulate` now reports `sim:fork` executions: the interpreter observes dispatched actions.
- On-chain revert reasons are decoded into simulation error messages.
- `@includes` and `@unique` compare by value, not by JS shape. A `::` call's return is normalized to a number only when it is a top-level scalar, so an array read from a contract arrived in a different shape than a literal: `@includes` answered `false` for an element that was present, and `@unique` keyed on a truncated string form, collapsing values that differ beyond 18 decimals.
- `@assertions:codehash` follows EXTCODEHASH semantics: `bytes32(0)` for a nonexistent account, instead of the hash of the empty string. It now agrees with `assert-codehash`, which reads the hash on-chain.
- Corrupted Optimism USDC address in the bridges registry.
- A proxy whose ABI cannot be fetched raises the lookup failure instead of resolving to an empty ABI. Both halves of a proxy lookup failing — the ABI service down, or rate-limited by its upstream explorer — used to read downstream as "this contract has no functions".
- Codegen meta extraction is anchored at the `define` call — std's `@token` was registering as "Ether", so analysis flagged every `@token` use as an unknown helper.
- Monaco assets are self-hosted instead of loaded from a CDN: injected `<script>` tags cannot be hash-verified, so the CDN is no longer trusted.
- Editor and viewer agree on word wrap and bracket-pair colors.
- shadcn enter/exit animations render again (`tw-animate-css`), and utilities renamed in Tailwind v4 (`bg-linear-to-*`, `wrap-break-word`, suffix `!`) are migrated.
- Chat failures are classified instead of surfaced raw: a rejected Nexus API key is dropped so the panel offers a fresh login, while out-of-credit, rate-limit and network errors keep the key and say what to do about them.
- `lint-staged` tasks now run on `modules/`, which the globs had never covered.

### Added

- Monaco upgraded from 0.52.2 to 0.56.0, four upstream releases at once — 0.11.0 stayed on 0.52.2 because 0.53 swallowed the first keystroke typed over a backward selection, and 0.56.0 is the first release with that fixed. What the jump brings to the editor:
  - Text input goes through the browser's EditContext API instead of a hidden textarea (0.53), which is what makes IME composition, dead keys and screen readers behave.
  - Middle-click scrolling, with `editor.mouseMiddleClickAction` to configure it (0.53, 0.54).
  - A hardened hover renderer: DOMPurify updated to 3.2.7 (0.55) and Markdown coming from language providers treated as untrusted (0.56) — this is the path our address and IPFS hover previews render through.
  - Tree-shakeable ESM entry points and a native `lsp` namespace (0.55, 0.56), which is what a future EVML language server would plug into.
- `--version` flag and `--help` on every CLI subcommand.
- Editor hovers describe command options and parameters.
- Side-panel inputs autofocus when their tab is revealed.

### Internal

- Lint and pre-commit checks for utilities renamed in Tailwind v4.
- Astro frontmatter is linted and formatted with Biome, and `astro check` runs on astro-only commits.
- Integration suites are capped at 8G via systemd-run scopes.

## 0.11.0 — "New Foundations"

We rebuilt EVMcrispr from the ground up: EVML is now a real scripting language, every module lives in its own package, simulations run in the browser with no API key, and the whole toolchain is AI-ready.

### EVML, the language

- New control flow: `if`, `loop` (with `break`/`continue`), `exit`, and `def` functions with typed arguments and `return`.
- Captures pipe command results into variables: event captures, error captures, and transaction captures (`$> $tx`, `$*> $txs`).
- Inline ABI calls `::{method(inputs)(outputs) args}` read any contract wherever an argument fits.
- Commas are gone — arguments, arrays and helper args are space-separated; newlines are allowed inside helpers, arrays and strings.
- Heredoc literals (`<<<SOL … SOL`) with embedded Solidity/JSON highlighting; number units (`wei`, `gwei`, `eth`), time and rate literals; `%` and `//` operators.
- New helper families: `@num`/`@str`/`@bool`/`@and`/`@or`/`@not`, string/array/bytes utilities, `@abi.encode`/`@abi.decodeCall`, `@concat`, `@hash`, `@sigValid`.
- Module helpers are namespaced (`@token:balance`), and `load` takes explicit import lists with renames.

### Modules

- New stable modules: **token** (transfer, disperse, EIP-2612 permit, balance helpers), **contracts** (deploy via CREATE/CREATE2/CREATE3, verify through Etherscan V2), **ens** (registration, renewal, records, resolution), **http**, **assertions** and **lang**.
- Reworked: **giveth** (DonationHandler donations, GIVpower staking and boosting) and a much simpler single-DAO **aragonos**.
- **sim** (formerly tenderly): simulations run entirely in the browser with no API key, on the EthereumJS or revm (Rust compiled to WASM) backends, plus Anvil fork support.

### Terminal & tooling

- Terminal UI revamped; the editor is its own package with autocompletion, address hovers, inline diagnostics, static semantic analysis and F2 rename.
- Scripts run in a Web Worker: the UI stays responsive and runs can be aborted.
- Encrypted script sharing (AES-GCM, key stays in the link fragment) and IPFS drag-and-drop uploads with hover previews.
- AI chat panel that can edit, validate and simulate your script, with Dappnode Nexus login.
- New MCP server and CLI; docs rebuilt from scratch, with every EVML example validated in CI.

### Breaking changes

- Packages renamed: `@1hive/evmcrispr` → `@evmcrispr/core`, plus one package per module.
- Renames: `raw` → `send`, `for` → `loop`, `@id` → `@hash`, tenderly module → `sim`.
- `token.*` helpers moved from std to the token module as `@token:*`.
- Comma-separated arguments are no longer valid.
- aragonos: single-DAO `connect`, label-free `install`, `dao` and `subgraph` naming.

### Experimental preview

0.11.0 also ships twelve experimental modules — acl, aragonosx, bridges, crypto, explorer, governor, lending, proxies, safe, superfluid, swaps and vault — plus EVML-authored modules (`def module`, `load --from ipfs://…`), in-editor Solidity compilation and ENS NameWrapper support. These are behind the experimental flag and may change before stabilizing: try them at [next.evmcrispr.com](https://next.evmcrispr.com), with `evmcrispr --experimental` in the CLI, or with `VITE_PUBLIC_EXPERIMENTAL=true` when embedding.
