# ERC-8286 local execution checks

From `modules/frames` in an installed Bun workspace, run either client independently. Both tests deploy the checked-in contracts with type-2 transactions and submit raw signed type-6 frames to a disposable local state on chain 31337. The test keys and the permissive modules in `Probe.sol` are public fixtures. The tests use no RPC or network. Only the explicit setup steps below download sources and dependencies.

## Native Nethermind replay

With .NET SDK 11 (tested with 11.0.101), build the pinned [Nethermind PR #17101](https://github.com/NethermindEth/nethermind/pull/17101) source.

```sh
export NETHERMIND_ROOT="$(mktemp -d)"
rev=cd4c64c9fbc3f5056c0a5c9b5626baf581f3d2f9
curl -fsSL "https://codeload.github.com/NethermindEth/nethermind/tar.gz/$rev" | tar -xz --strip-components=1 -C "$NETHERMIND_ROOT"
dotnet build -c Release "$NETHERMIND_ROOT/tools/Evm/Evm/Evm.csproj"
bun run test:nethermind
```

This runs the unchanged `Evm t8n` tool with `Eip8141Prototype` and the client's request predeploys. It checks rejection indices and reasons, transaction hashes, aggregate receipt status, fees, balances and nonces. A reverted frame gives aggregate status zero even when other frames commit. The transition tool does not exercise RPC, block propagation or mempool admission.

## Native wallet replay

### Rerun from fixtures

From `modules/frames`, install workspace dependencies and put Anvil on PATH
(tested with 1.7.1). **No Nethermind checkout, .NET or running session is
needed for either test command.**

```sh
bun --no-env-file run test:session
bun --no-env-file run test:session:hosts
```

The first runs `test:nethermind:wallets` (22 recorded scenarios across seven
signer paths) and the session tests. The second requires built workspace
packages, including the CLI, and Playwright Chromium. Keep port 4174 free.
Both commands use Anvil for local setup or reads.

The host tests alternate between the packaged CLI and the browser on one
Kernel session, including a cancellation. For Nexus, plain Safe, Safe7579
and protected Safe7579 the two hosts each start from a fresh copy of the
same recording. This lets both submit the same signed transactions at the
same nonces. The suite compares receipts, fees and final balances, and
recovers each browser receipt in the CLI after approval.

Both Safe7579 profiles cover two owners and the installed K1 signer
separately. The protected case sends the same amounts to an unlisted
second recipient. The policy denies the batch, leaving both payments
rolled back while the wallet pays gas and advances its native nonce.

The [recordings](../fixtures/native-sessions) contain five qualified wallet
states, system contracts, 22 controls and 16 payment transitions. Each lookup
checks the initial allocation, revision and hashes of the signed bytes. It
applies a compact state change and checks the resulting allocation hash.
A missing or mismatched fixture fails the test. Playback cannot qualify a
new build or deployment. The live operator has no playback mode.

### Common wallet interface

Call the existing wallet address. `supportsApprovalMode(uint8)` returns true
only for combined execution and payment (3). `executionRoute()` reports direct
dispatch (0) or contract dispatch (1). During VERIFY the harness checks both
a single scope-3 APPROVE in wallet context and the exact 32-byte ABI word
for 3 returned by `verify(bytes)`. Empty fallback output fails this check.

| Wallet | Bytes passed to verify | Route |
| --- | --- | --- |
| Kernel | ABI-encoded `(address,uint256)[]` in payment order | 1 |
| Nexus | Empty bytes | 0 |
| Plain Safe | `abi.encode(address(0), signers)` | 0 |
| Unguarded Safe7579 | `abi.encode(selected, signers)` | 0 |
| Protected Safe7579 | `abi.encode(selected, signers)` | 1 |

Each [Safe deployment](../../../../docs/frames-safe7579-native.md) pins its
route. The address `selected` is zero for owners or the installed K1 validator.
The address array `signers` identifies the claims. A change to the guards
cannot switch the deployment to a different route.

Discovery describes the installation. It grants no authority or session
eligibility. These tests cover the ERC-8286 wallet interface only. They
leave the reference account's validator encoding and lifecycle separate.
After changes to the deployment or signed bytes, repeat local qualification
before replacing the recordings. Routine tests use fixtures.

### One Frames7579 deployment

[Frames7579](../../contracts/Frames7579.sol) holds four immutable addresses
for the two implementations and their validators. Each wallet installs the
same module address and keeps its owner and installation state. Verification
checks the proxy runtime and the ERC-1967 implementation slot on each use.

| Wallet | Installation | Authorization and execution |
| --- | --- | --- |
| [Kernel 0.3.1](../../../../docs/frames-kernel-native.md) | Three type 3 delegatecall selectors | Current ECDSA root owner and one exact `execute` batch |
| [Nexus 1.2.0](../../../../docs/frames-nexus-native.md) | Three type 3 static selectors and a type 2 executor | Current default K1 owner and one atomic group of SENDER payments |

Both paths allow one to eight positive ETH transfers with empty calldata.
The module has wallet privileges. Check the deployment and its validator
bindings before installation. In particular, Nexus's default validator is
pinned by the fixture. `isInitialized` reports installed roles only. Kernel
has no external implementation getter. A positive result cannot establish
that verification will succeed or that a local session is qualified.

The [reuse test](../integration/frames7579.test.ts) installs one module on
two wallets of each family. Anvil handles signed lifecycle operations and
Revm models the draft instructions. The test checks four distinct owners
against all four wallets, rollback, removal, reinstallation and changes to
the proxy or implementation. Run it from `modules/frames`.

```sh
bun --no-env-file test --config ./test/eels/wallets.toml --timeout 60000 ./test/integration/frames7579.test.ts
```

The client recordings use one wallet of each family in the same initial
allocation. Each profile starts a separate session for its selected wallet.
The four-wallet exercise does not qualify additional profiles. Safe uses
its own singleton, and the ERC-8286 reference route remains separate.

### Qualify with a real client

For new client evidence, use the .NET setup above and Anvil. The stock
diagnostic and the configured run are separate from routine tests.
The wallet tests start fresh loopback nodes without the workspace fork preload.
Anvil installs the wallets and controls. The [runner](../integration/wallet-replay.ts)
loads the resulting code, balances, nonces and storage into Nethermind. Only
the signed Frames transactions run in the client under test.

**Stock result.** The pinned transition tool applies `--state.chainid 31337`
to transaction validation, but a signed probe logs EVM `CHAINID` **1**.
Every wallet refuses VERIFY. The following diagnostic passes only when it
reproduces that mismatch and observes no receipts or wallet charges.

```sh
EVMCRISPR_T8N_STOCK=1 bun --no-env-file run qualify:nethermind:wallets
```

**Configured result.** Use a second tree at the same revision. The
[one-line CLI patch](t8n-chain-id.patch) passes the requested network and
chain IDs to `CustomSpecProvider`. It leaves the EVM, transaction processor,
fee rules, wallet bytecode and signatures unchanged. The positive suite
requires the probe to return 31337.

```sh
configured="$(mktemp -d)"
rev=cd4c64c9fbc3f5056c0a5c9b5626baf581f3d2f9
curl -fsSL "https://codeload.github.com/NethermindEth/nethermind/tar.gz/$rev" | tar -xz --strip-components=1 -C "$configured"
git -C "$configured" apply "$PWD/test/eels/t8n-chain-id.patch"
dotnet build -c Release "$configured/tools/Evm/Evm/Evm.csproj"
NETHERMIND_ROOT="$configured" bun --no-env-file run qualify:nethermind:wallets
```

Each of 22 scenarios starts from a fresh snapshot. A valid proof from an
unauthorized signer fails VERIFY. The intended batch produces one aggregate
receipt with the expected hash. Resubmitting identical bytes in the same
transition fails with a stale nonce. Success pays 7 and 12 wei. A second
receiver reverting on 13 wei rolls back the first payment and skips a trailing
17 wei payment. Stackless traces identify the receiver branches even when logs disappear.
They cannot independently recover reverted call arguments or attribute each
protected failure to a specific guard or hook.

| Wallet and signer | Payment gas | Receiver rollback gas |
| --- | ---: | ---: |
| Kernel ECDSA root | 99,439 | 101,403 |
| Nexus K1 | 93,638 | 99,698 |
| Plain Safe 2-of-3 | 79,930 | 86,117 |
| Safe7579 2-of-3 | 112,902 | 119,089 |
| Safe7579 K1 | 111,495 | 117,682 |
| Protected Safe7579 2-of-3 | 449,607 | 273,935 |
| Protected Safe7579 K1 | 448,200 | 272,527 |

These are total receipt gas figures. Each included batch consumes one native
nonce and costs the wallet 2 wei per gas, including a 1 wei tip. The suite
checks the fee ceiling, beneficiary credit, wallet debit and unchanged
EntryPoint balance and storage, including keyed nonces and deposits.

For each protected signer, four additional cases cover an unlisted recipient,
pre-hook refusal, post-hook refusal after both calls, and a caller-sensitive
hook. All four consume gas and a nonce with status zero. Transfers, logs and
hook counters roll back. The same signed bytes can produce different outcomes
when hook state changes. These local results establish neither eligibility
for a specific deployment nor public relay admission.

### Shared local session

To try your own ETH batches, use the configured build above. These commands
run real Nethermind transitions locally. The first run writes five fresh
qualification files. Each contains the installed state and evidence bound
to that state and client build. Use a new directory for each qualification.

```sh
export NETHERMIND_ROOT="$configured"
work="$(mktemp -d)"
EVMCRISPR_SEED_DIR="$work/seeds" bun --no-env-file run qualify:nethermind:wallets
bun --no-env-file run session "$work/seeds/kernel.json" "$work/state" 18743 http://127.0.0.1:4174
```

Choose `kernel`, `nexus`, `plain`, `safe7579` or `protected` at startup.
Use a separate state directory per wallet. Save the absolute path to
`$work`. Restart with the same seed and directory to reopen SQLite, retain
the session ID, nonce and receipts, and rotate the operator token. Keep
`operator.json` private. Use only disposable keys and local funds.

In a second shell, set `work` to that path. From the repository root, save
the [payment example](../../../accounts/src/commands/tx.md#local-frames-payments)
as `payment.evml` with the wallet address printed at startup. Review the
session ID, authority, nonce, amounts, fee and predicted outcome.

```sh
node packages/cli/dist/bin.js run payment.evml --experimental --frames-host "$work/state/adapter.mjs"
```

A noninteractive review exits without committing. To approve, repeat the
command with `--approve-frame` and that exact digest. An intervening payment
requires a new review. An included rollback costs gas and one native nonce.
If the response is lost, save the JSON after `Frame context` as `context.json`
and check the receipt before doing anything else.

```sh
node packages/cli/dist/bin.js frame-status context.json --experimental --frames-host "$work/state/adapter.mjs"
```

For the terminal, build from the repository root with the public file picker.
Pass the adapter path in the build process environment. Never bundle the
operator file or pass its contents to the worker.

```sh
export EVMCRISPR_FRAMES_HOST="$PWD/modules/frames/scripts/session/terminal.mjs"
cd apps/evmcrispr-terminal
VITE_PUBLIC_EXPERIMENTAL=true bunx vite build
bunx vite preview --host 127.0.0.1 --port 4174 --strictPort
```

Open `http://127.0.0.1:4174`, run the same script and select
`$work/state/operator.json` when prompted. Select it again after reload.
The CLI and terminal share one revision. Only a reviewed approval advances it.
This service does not produce blocks or forward transactions to a network.

### Refresh the recorded tests

Only when intentionally updating the fixtures, run
`NETHERMIND_ROOT="$configured" bun --no-env-file run record:session` from
`modules/frames`. This replaces the recorded controls and payments using
the real configured client. Review the diff and rerun both fixture commands.
The separate reference-account Nethermind and EELS commands still run their
respective clients.

## EELS traces

With uv and Python 3.12, use the [execution-specs Bogota PR #4209](https://github.com/ethereum/execution-specs/pull/4209) checkout as a source tree.

```sh
work="$(mktemp -d)"
rev=23830a1999da3dcdb1b4b64254d53e42c0aa3df4
curl -fsSL "https://codeload.github.com/ethereum/execution-specs/tar.gz/$rev" | tar -xz --strip-components=1 -C "$work"
uv venv --python 3.12 "$work/env"
export PYTHONPATH="$work/src" EELS_PYTHON="$work/env/bin/python"
uv pip install --python "$EELS_PYTHON" -r "$work/pyproject.toml"
bun run test:eels
```

The unchanged PR first rejects an upstream-signed control at the zero-message claim query. For the remaining tests, `execute.py` applies three process-local changes from [EIP-8141 c1f411a](https://github.com/ethereum/EIPs/blob/c1f411a6865502735085d31db56703b33103ff21/EIPS/eip-8141.md). Proof elision sets flag `0x40` and appends the four-byte big-endian proof length. The transaction ID equals the signature hash. `HASCLAIM` resolves a zero message in the query. EELS still verifies each proof, executes all opcodes and settles fees.

The fixture checks the pinned hash vectors, individual frame receipts, attempted approval operands, revert selectors and settlement. It prints every call and storage access in both ordinary self-payment prefixes and checks the public trace restrictions and gas caps for those two prefixes. The other cases deliberately exercise behavior outside that admission policy.

`bun run test:eels --fixtures` writes the signed JSON plan to stdout without requiring either client. The `upstream` case uses the older EELS preimage and is excluded from Nethermind replay.

## Opt-in leanSPHINCS replay

Use the Python environment above for **both** clients and for fixture export. The pinned EELS dependencies include `py-lean-pq==0.23.0b3` (protocol 6). For Nethermind alone, a Python 3.12 environment with that package installed and `EELS_PYTHON` pointing to its interpreter suffices alongside the .NET setup.

```sh
bun run test:eels --pq --fixtures > /tmp/frames-pq.json
bun run test:eels --pq
bun run test:nethermind --pq
```

All three commands build the same deterministic plan. The Python child in `signer.py` holds the public test seeds and takes requests over stdin. Never use these identities for real funds. The suite checks the public key and signature digest for [ethereum/lean-sphincs e03316d, python_key0_0](https://github.com/ethereum/lean-sphincs/blob/e03316dff00781c6e11a9ddaba15d3f6b63a87d5/evm/test/LeanSphincs.t.sol) and uses `leanSphincsProvider` to sign and locally verify the transaction digest extended with four zero bytes. The wrong-target control signs directly because the adapter refuses that profile.

On each route a fresh PQ account and a secp256k1 account that installs the validator in a signed frame pay for two linked transfers. PQ authorization then removes the original validator. Both clients must refuse legacy-only authorization and a stale nonce. The cases also check changed calldata, atomic rollback, a different valid PQ key, nonempty validator data, a secp256k1 claim presented to the PQ validator and a PQ proof sent to the secp256k1 verifier.

Both runs print accepted transaction IDs, payer, gas and status. Replays repeat an ID, so use the transaction index for rejections. EELS traces check the 70-byte `HASCLAIM` query at `0x81a3`, both key storage words and the 21,300 PROOF plus 78,700 VERIFY execution limit. Only the three EELS adjustments above apply. The pinned clients have different intrinsic gas and calldata floor schedules, so each payer balance is checked against that client's own gas usage.

## Opt-in threshold replay

Use the [leanSPHINCS setup](#opt-in-leansphincs-replay) for both commands.

```sh
bun --no-env-file test/eels/run.ts --threshold
bun --no-env-file test/eels/run.ts --threshold --nethermind
```

These local controls deliberately sign raw candidate transactions, including
denials. Both clients verify the proofs. EELS also checks the exact
`HASCLAIM` operands for each configured key, including absent keys. A
duplicate proof cannot add a vote. The successful cases transfer 7 and
12 wei to the same recipient under a 19 wei aggregate cap. A valid sender
approval alone must fail to fund a sponsored transfer.

The host must pin chain 31337 in the signed request. The pinned Nethermind
transition tool returns 1 for the EVM `CHAINID` instruction even with
`--state.chainid 31337`. Use direct route 0 reference accounts, one shared
threshold validator deployment and disjoint signer sets. The payer reads
the configured sender's validator settings during VERIFY. Trust the account
code, installed modules and configuration only after checking their deployment.
Empty calldata still allows a recipient contract to run its receive or fallback
function. These checks cover authorized native value and targets, without
guaranteeing downstream effects, relay admission or public availability.

### Offline threshold review

Use `encodeThresholdPolicy(policy)` for installation. Build each trusted pin
with `thresholdAccount(account, validator, policy)`. Check the expected code
hashes, first-child helpers, route and installed type 11 configuration against
the local deployment. Signatures cover the transaction bytes. The deployment
and its current state remain host assumptions.

Call `reviewThresholdTransaction(intent, { sender, payer }, { verifyLeanSphincs })`
with those pins and a trusted local verifier for any leanSPHINCS keys. The
intent supplies chain 31337, sender and payer addresses, nonce, fees, exactly
the threshold of keys in each role and plain EVML send actions interpreted
under that sender and chain. Discard the original actions. For self-payment
set the intent's payer to the sender, `payerKeys` to `[]` and the payer pin
to `null`.

Inspect `JSON.stringify(review)` before requesting signatures in the listed
order. `worstCaseFeeWei` is the signed ceiling. `maxCost` uses the candidate
codec at a 1 wei base fee. Pass the original review and ordered proofs or
signed bytes to `finalizeThresholdTransaction(review, answer, signal)`. This
verifies proofs locally. Neither function signs or sends. Only execution
establishes approvals, fee settlement and transfer outcomes. The expected
Nethermind filter refusal is a prediction from the declared gas limits.

## Sponsored EVML settlement

Complete [the Nethermind build](#native-nethermind-replay) and
[the EELS setup](#eels-traces) in the same shell. Keep the .NET 11 SDK
on PATH and export `NETHERMIND_ROOT`, `EELS_PYTHON` and `PYTHONPATH` as
above. Run from `modules/frames` in the installed workspace.

```sh
bun --no-env-file run example:sponsored > "$work/sponsored.json"
```

[The example](../examples/sponsored.ts) uses the offline review API above
and public test identities. It runs both clients and a separate pool filter
check. No Anvil, wallet, RPC or broadcast is involved. Keep these disposable
keys away from real funds. The report omits signatures, seeds and signed
bytes. Progress goes to stderr.

1. Read `review.authorities` for the expected code, policy, selected signers
   and scope of each direct route 0 account. A setup-only native transition
   checks the account and validator runtimes, both kinds of opcode helper,
   the installed type 11 module and configuration bytes before signing.
   EELS checks the same runtimes and configuration against its own state.
2. The host interprets two native `send` commands on chain 31337, with RPC
   disabled. It signs the review with two of three sender keys (secp256k1
   and leanSPHINCS) and a separate secp256k1 payer key. `verifiedKeys`
   records the proofs checked locally. Neither original action is sent.
3. Inspect `eels.validatorCallsFrom` and `eels.approvals` for both calls to
   the same threshold validator and the actual approval operands. Scope 2
   belongs to the sender and scope 1 to the payer. The EELS receipt gives
   the payer and seven frame results. Native `t8n` gives one aggregate status.
   The example identifies the native payer from the unique balance debit
   matching the fee. Check `deltas` for 7 and 12 wei received, 19 wei spent
   by the sender and only its nonce advancing from 2 to 3.
4. The signed fee ceiling is 5,000,000,000,000 wei. The payer policy allows
   up to 6,000,000,000,000 wei. The candidate estimate is 3,475,986 wei.
   Each client settles at one wei base fee plus one wei tip per gas.

| Client | Gas used | Payer debit in wei |
| --- | ---: | ---: |
| Adapted EELS | 796,800 | 1,593,600 |
| Native Nethermind | 720,788 | 1,441,576 |

`refusals` lists eight signed VERIFY denials and a stale replay.
These negative controls bypass offline policy checks to reach the clients.
The EELS trace locates each denial. Missing or wrong payer proofs, the wrong
sponsored sender and an excessive payer fee can leave a sender APPROVE
attempt in the trace. All state changes roll back. A missing sender vote,
excessive sender fee, disallowed second target or aggregate spend of 20 wei
fails before payment approval. Both clients reject reuse of the settled nonce.

### Local pool filter

The example builds [a small adapter](relay/Program.cs) under a temporary
directory against the pinned Evm binaries. The project uses the client's
test assembly name for internal access. It decodes the same signed bytes
and calls the native
[FrameTxVerifyGasFilter](https://github.com/NethermindEth/nethermind/blob/cd4c64c9fbc3f5056c0a5c9b5626baf581f3d2f9/src/Nethermind/Nethermind.TxPool/Filters/FrameTxVerifyGasFilter.cs)
with a default `TxPoolConfig`. The two 500,000 gas VERIFY limits and the
three PROOF limits of 3,100, 21,300 and 3,100 total 1,027,500. The default
limit is 300,000. `relay.reason` must be `FrameTxVerifyGasTooHigh`.
`control` reports a self-paid secp256k1 prefix passing this gate at 99,100.

This is an isolated admission rule, separate from the state transition.
No full pool insertion or public propagation was attempted. Passing one
filter gives no assurance of acceptance elsewhere. The fixture uses no
default account, vouching or proposed public propagation mechanism.

## Compare both local simulators

Complete both client setups above in the same shell. Put Anvil on PATH.
These runs used Bun 1.5.0 and Anvil 1.10.2-nightly
(`3e21718f4ac6c92c4e1867ddbe84ae9610e8317b`). The workspace includes
the revm WASM build. Run from `modules/frames`.

```sh
bun run test:compare
```

This generates the 24-case PQ plan once. It passes identical signed bytes to
adapted EELS, native Nethermind and the ethereumjs and revm backends.
A setup-only Nethermind transition provides the account code, storage,
balances and nonces for an ephemeral loopback Anvil on chain 31337.
Each backend forks that state once, opening a fresh action context for each
transaction in order. The base fee and tip are each 1 wei per gas. Anvil
receives only state setup and read requests. No wallet or remote RPC is needed.

For each backend the command expects 12 included transactions and 12
rejections. It checks sender and recipient balance changes, nonce, payer,
fees, and final balances against the native run. It compares transaction
hash, aggregate gas, status and ordered log addresses, topics and data with
Nethermind. The transition tool flattens frame results and exposes no
separate payer field. Adapted EELS supplies the payer and individual frame
status, execution gas, state gas and log count. The simulator must also
verify the proof and observe `HASCLAIM` before `APPROVE(3)`.

| Signed case | Received (wei) | Native and simulator gas | Fee (wei) | EELS gas |
| --- | ---: | ---: | ---: | ---: |
| Fresh account, route 0 | 19 | 486,200 | 972,400 | 579,536 |
| Atomic rollback, route 0 | 0 | 301,576 | 603,152 | 394,912 |
| Fresh account, route 1 | 19 | 321,288 | 642,576 | 414,624 |
| Atomic rollback, route 1 | 0 | 310,920 | 621,840 | 404,256 |

Only the first transfer on route 0 creates the recipient and costs 183,600
state gas. The same recipient already has funds by route 1. The command
requires exact gas agreement with Nethermind and checks the EELS difference
separately. EELS charges 93,336 more gas for these floor-bound 5,646-byte
proofs and 3,000 more for each secp256k1 installation. A rollback consumes
fees and a nonce, with no transfer or logs. A rejected transaction consumes
neither. An invalid signature or a failed account approval gives
`authorization failed`. A stale nonce or unsupported configuration stops
the simulator before it can establish authorization, which stays unknown.
The comparison checks the exact local rejection reason for each case.

## Run the signed EVML example

With Anvil and the signer environment from the PQ setup, run the following
command from `modules/frames`. The client builds are unnecessary here.

```sh
bun run example:proof
```

The example starts its own Anvil on chain 31337 and uses the first unlocked
test wallet for ordinary deployments and the second as recipient. It funds
each reference account with one test ETH and uses a base fee of 1 wei.
It prints the review, explicitly signs with the public test identity and
runs the same EVML with and without staged bytes on both engines and routes.
Only the signed run verifies authorization. Without bytes the sender is
impersonated and the gas and fee are estimates. To stop at review, run
`bun test/examples/lean-sphincs.ts`.

Both commands cover direct self-paid reference accounts only. General
state gas refills across frames are outside the model. The simulator refuses
nested calls to protocol verifiers and stops on `SELFDESTRUCT` or
`APPROVE` anywhere in the body. Neither command broadcasts a proof
transaction, enables a public deployment or tests relay admission.
Relay eligibility stays unknown.

## Signed migration rehearsal

Run from `modules/frames` in the installed Bun workspace. Put Anvil on PATH
and use the public signer from [the PQ setup](#opt-in-leansphincs-replay).
Only Python 3.12 with `py-lean-pq==0.23.0b3` is needed for the signer.
For a fresh environment with uv, run

```sh
work="$(mktemp -d)"
uv venv --python 3.12 "$work/env"
export EELS_PYTHON="$work/env/bin/python"
uv pip install --python "$EELS_PYTHON" py-lean-pq==0.23.0b3
bun --no-env-file run example:migration > "$work/migration.json"
```

[The example](../examples/migration.ts) uses EthereumJS and revm. Anvil on
loopback chain 31337 provides ordinary deployments and fixture state only.
It installs the pinned executor via a local impersonated self-call. The two
account deployments per route provide both validator runtimes. Only the
original secp256k1 account undergoes rehearsal. The disposable secp256k1
key and public leanSPHINCS identities are unsafe for funds.

The fixture interprets one EVML smart batch per route. It retains the salt,
pins the reviewed block number, hash, timestamp and base fee, then finalizes
the reviews outside the commands. For each route, revm runs `frames:migrate`
and EthereumJS runs `frames:rotate-key` with the same signed bytes. Each
uses three independent forks. The commands cannot sign or submit. The
example checks that the base header, balance, nonce and inspection agree
before and after each run.

The JSON array has four entries. Addresses and transaction IDs can vary
between runs. No raw signed transaction, signature or private key is printed.

- `report.steps` records 15 ordered results per entry. Compare proof,
  authorization, execution, rollback, fee and nonce separately. `traces`
  follows the same order and lists SLOAD and SSTORE addresses during VERIFY
  plus gas used by that call, excluding the outer access charge. Each read
  belongs to the account. No storage writes were observed in VERIFY.
- `checks` covers the old signed batch on a clean fork, stale replay, separate
  one-unit state and execution budgets, an unwrapped external SENDER after
  migration and four rejected inputs. A wrong fixture signer at proof or
  recovery, changed probe code and a changed header must stop before the
  final branch.
- `before` and `after` run identical signed probes on the original snapshot
  and the final branch, reverting their own writes. The Safe 1.5.0
  singleton and two one-owner proxies come from the checked-in Safe7579
  fixtures. The test checks ownership and native `checkSignatures`, including
  the STATICCALL to the contract owner. The ERC-2612 probe
  compiles an OpenZeppelin ERC20Permit token locally and checks allowance.
  Neither probe establishes general application compatibility.

The comparison requires matching reports and observations across engines.
These local draft-opcode simulations leave public relay eligibility, finality
and protocol key disablement unverified. They do not execute migrations
in EELS, Nethermind or on a public network.
