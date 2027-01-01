---
title: Frame Transactions
description: Simulate an atomic EVML batch, rehearse a validator change and verify a separately sponsored transfer on disposable ERC-8286 accounts.
experimental: true
---

What happens if an account authorizes two transfers and the second one
fails? In this walkthrough you'll send **7 wei and 12 wei** on a local
fork, then make the second call revert. Watch the recipient's balance,
the sender's nonce and the fee. Each tells you something different.

A [frame transaction](https://github.com/ethereum/EIPs/blob/c1f411a6865502735085d31db56703b33103ff21/EIPS/eip-8141.md)
puts proofs, account approval and calls in one signed transaction.
EVMcrispr builds the frames from EVML. An ERC-8286 account asks an
installed validator whether to approve execution, payment or both.

| What you want to test | Run from `modules/frames` | What to look for |
|---|---|---|
| [Check a recorded Devnet 0 transfer](#verify-a-hegotá-devnet-0-transaction) | `bun run example:devnet0` | Proof, transaction ID and gas from an included transaction |
| [Verify the live ERC-8286 batch](#check-the-live-erc-8286-batch) | `bun run example:devnet0-live --status TX_HASH` | Check all four frames without a key |
| [Atomic transfers](#simulate-a-self-paid-reference-account) | `bun run example:proof` | An approved batch can still roll back |
| [CLI and browser approval](#review-the-batch-in-the-cli-and-terminal) | `bun run example:cli` and `bun run example:terminal` | Check simulated receipts again after reload |
| [Devnet 0 format on loopback](#try-the-devnet-0-format-locally) | `bun run example:cli-devnet0` and `bun run example:terminal-devnet0` | Rehearse, sign, retry and recover locally |
| [Changing keys](#rehearse-a-validator-change-at-the-same-address) | `bun run example:migration` | The old signature verifies but loses authority |
| [Separate fee payment](#try-a-threshold-sender-with-a-separate-payer) | `bun run example:sponsored` | The sender spends 19 wei and the payer covers gas |

:::caution
Use disposable keys and local test funds. The draft examples run on
chain **31337**. The Devnet 0 simulations use chain **705632405** with
a separate local genesis. The packaged CLI and terminal accept loopback
hosts only. The standalone public test below has a separate entry point.
:::

## Try leanSPHINCS locally

Start at the root of an EVMcrispr checkout with Bun, Anvil and uv on
your path. Generate the module registries, then install the public
leanSPHINCS test signer in a temporary Python environment. Keep this
shell open for the simulation and migration examples.

```sh
bun install --frozen-lockfile
bun run turbo run types
cd modules/frames
work="$(mktemp -d)"
uv venv --python 3.12 "$work/env"
export EELS_PYTHON="$work/env/bin/python"
uv pip install --python "$EELS_PYTHON" py-lean-pq==0.23.0b3
bun --no-env-file test/examples/lean-sphincs.ts
```

The example starts Anvil, deploys a reference account on each execution
route and stops at review. For each route, the first two addresses should
match. The first is the prediction and the second is the deployment.
Look for `installed: true` and `scheme: "leanSPHINCS"` in the inspection.
Anvil handles ordinary deployment and funding. The draft frame opcodes
run in the simulators or the [pinned clients](#what-the-client-tests-cover).

### One transaction, several frames

The first example uses a self-paying account. Read its review in order.

| Frame | What happens |
|---|---|
| PROOF | The protocol verifier checks the signature and exposes a claim for the signing key and message. |
| VERIFY | The account calls its installed type 11 validator. Approval scope 3 covers both execution and payment. |
| SENDER | The account sends 7 wei. |
| SENDER | The account sends 12 wei. |

A valid proof establishes who signed. The account decides whether that
signer has authority. The receipt tells you which calls took effect.

## Verify a Hegotá Devnet 0 transaction

Keep `EELS_PYTHON` from [the local setup](#try-leansphincs-locally).
Run this offline in `modules/frames`.

```sh
bun --no-env-file run example:devnet0
```

The example verifies the leanSPHINCS signature of a [recorded transfer](https://dora.hegota-devnet-0.ethpandaops.io/tx/0x07bca45e7307f34a83d773454dc785b63dd924cfd8d74891c34e4300fe92c9da)
on chain 705632405. It reconstructs the transaction ID and checks a
three-frame receipt with 385,184 gas used. Changing the nonce invalidates
the proof. The same command also verifies the signature, ID and four
committed frames of the recorded ERC-8286 batch from block 50,341.
These files capture the original RPC replies. Checking current canonical
inclusion requires a live read.

The second half interprets an EVML batch of two transfers for each ERC-8286
dispatch route. It signs both with a public test identity and fixture RPC
reads. No bytes leave the example. The printed IDs for these two batches
have no corresponding network receipt.

For a custom TypeScript host, use `devnet0FrameAccount` to predict the
account, validator and opcode helper. Bind your interpreter to that account
and chain. Pass its actions to `devnet0AccountReview` and review the calls,
limits and fee cap. Devnet 0 uses a [different proof format](https://notes.ethereum.org/@ethpandaops/hegota-devnet-0)
and validator bytecode. The CLI and terminal hosts below remain local.

### Check the live ERC-8286 batch

EVMcrispr sent [this leanSPHINCS batch](https://dora.hegota-devnet-0.ethpandaops.io/tx/0x6c2b725b41f2b12ee3a56fa054c31527b1ae43eed1f8d134d4e058c8bc2a6cb2)
on Hegotá Devnet 0. With `EELS_PYTHON` still set, run this read-only check
from `modules/frames`. It needs public RPC access and no private keys.

```sh
bun --no-env-file run example:devnet0-live --status 0x6c2b725b41f2b12ee3a56fa054c31527b1ae43eed1f8d134d4e058c8bc2a6cb2
```

The check verifies the network, transaction ID, signature, receipt and
position in the canonical block. Expect block **50,341**, **397,344 gas**
and four `committed` outcomes. The route 0 account
`0xeb0E34d495DDF64c2152206207212c6199963789` paid 0.000397344002781408
test ETH in gas. Its nonce advanced from 2 to 3. The two SENDER calls
returned 7 and 12 wei to the disposable funding address
`0x3036cCeDD1e11A885e62eAECC70b45A2E3bcc5bc`. Its balance increased by
19 wei across the block.

A missing receipt gives exit code 2. A failed check or an uncommitted frame
gives exit code 1. If the gateway fails, repeat the read-only check.
A missing receipt alone cannot establish that a transaction was dropped.

#### Run a fresh public test

Only this example has a live transport. The packaged CLI and browser
terminal still use local simulations. For a separate run, use faucet funds
only. Keep the private directory and all its files outside the checkout.

1. Choose a new absolute directory path `DIR` under an existing private
   parent. Run `bun --no-env-file run example:devnet0-live --init DIR`.
   It generates disposable funding and leanSPHINCS keys.
2. Fund the printed address from the [Devnet 0 faucet](https://faucet.hegota-devnet-0.ethpandaops.io/).
3. Run `bun --no-env-file run example:devnet0-live --preview DIR` offline.
   Check the account, validator, two transfers and maximum spend. The
   review hash binds the Frame request. Setup uses separate transactions
   for deployment and funding. The combined upper bound on the funder's
   outlay is 0.182130000000000019 test ETH, including the account's
   0.003 test ETH fee budget and 19 wei.
4. Only to authorize a live run, pass the exact preview digest to
   `bun --no-env-file run example:devnet0-live --send DIR REVIEW_HASH`.
   This deploys missing contracts, funds the account and submits one batch.
   RPC acceptance is followed by a separate check for inclusion.

The runner saves a `.hash` file before dispatching each transaction.
Preserve those files even if the RPC times out. Inspect setup hashes in
the explorer. For a recorded `frames.hash`, use `--status` with its contents.
The runner never redispatches a recorded step.

## Simulate a self-paid reference account

```sh
bun --no-env-file run example:proof
```

The runner in `test/examples/lean-sphincs.ts` creates a fresh deployment
and prepares each proof outside the fork. This EVML block uses the
account, validator and recipient from its successful route 0 case.

```evml
load frames
load sim
set $account 0x23797f5AC23Ae90D4a607F2FfF10c41a19CB00DE
set $validator 0x7309Af13D3E9A0CfaaF7D8757F856F8669332b43
set $target 0x70997970C51812dc3A010C7d01b50e0d17dc79C8
sim:fork --using revm --on 31337 (
  frames:tx --account $account --validator $validator --gas 78700 --state-gas 200000 --max-fee 1000000000000000 --max-priority-fee-per-gas 1 (
    batch (
      send $target --value 7 --gas 95000
      send $target --value 12 --gas 95000
    )
  )
)
```

### Atomic groups

By default, calls can succeed or fail independently. `batch` links the
two transfers so they commit together. The runner also replaces the
second transfer with `exec $account "unknownMethod()" --gas 95000`
and signs the changed transaction. Compare the two signed runs.

| Second call | Authorization | Execution | Recipient change | Sender |
|---|---|---|---:|---|
| Send 12 wei | Verified | Success | +19 wei | Uses one nonce and pays gas |
| Call an unknown method | Verified | Reverted | 0 wei | Uses one nonce and pays gas |

The failed batch undoes the first transfer. The signed transaction still
used gas. An authorization failure would stop before either transfer ran.

The runner prints **16 results** across two routes, two cases, two engines
(EthereumJS and revm) and two ways to simulate.

- **Unsigned preview** impersonates validation and estimates fees using
  the full PROOF and VERIFY limits. Authorization stays `unknown`.
- **Signed simulation** checks the proof, nonce, deployed code and account
  approval. Look for `Execution reverted · authorization verified` in the
  rollback case.

Both modes leave relay eligibility unknown. The runner checks that the
original Anvil block and recipient balance are unchanged.

### Gas and fees

In this example `--gas 78700` sets the VERIFY budget and the default
execution limit for calls. Each transfer overrides it with `--gas 95000`.
`--state-gas` limits state changes separately. These values apply to
this fixture. Rehearse again if you change the calls.

`--max-fee` caps the **total gas charge in wei**. The account also needs
funds for the values it sends. `--max-priority-fee-per-gas` caps the tip
in wei per gas. Raising the fee cap cannot fix a frame that runs out of gas.

## Review the batch in the CLI and terminal

Keep `EELS_PYTHON` from [the local setup](#try-leansphincs-locally).
Start in `modules/frames` with Node.js 24 or later on your path. Build
the CLI and install Playwright's Chromium if it isn't already available.

```sh
(cd ../../packages/cli && bun run build)
(cd ../../apps/evmcrispr-terminal && bunx playwright install chromium)
bun --no-env-file run example:cli
bun --no-env-file run example:terminal
```

Each draft runner starts a fresh loopback Anvil on chain 31337, pins its genesis,
deploys the account and funds it with one test ETH. The CLI uses protocol
dispatch (route 0). Chromium runs the built experimental terminal on
`127.0.0.1:4174` with contract dispatch (route 1). Leave that port free.
The examples approve two fixed test scripts automatically, including
the deliberate revert.

| Signed simulation | Frame 3 | Frame 4 | Recipient gains |
|---|---|---|---|
| Send 7 then 12 wei | committed | committed | 19 wei |
| Send 7 wei then call an unknown method | rolled-back | reverted | 0 wei |

The adapter checks the signature, account approval, nonce increment,
fee and both balances on a fresh revm fork. It produces a **simulated
receipt**. A CLI run with a reverted call exits with a failure even
though the receipt says included. Read the individual outcomes to see
which effects survived.

### Try the Devnet 0 format locally

After the same CLI and Chromium setup, run the following in `modules/frames`.

```sh
bun --no-env-file run example:cli-devnet0
bun --no-env-file run example:terminal-devnet0
```

Both examples deploy a disposable self-paid ERC-8286 account and a
leanSPHINCS validator on loopback Anvil. They use the Devnet 0 envelope,
gas rules and validator bytecode with direct SENDER calls on route 0.
The fixture pins its own genesis and rejects the public Devnet 0 genesis.
It needs no faucet funds. Each case starts from the same funded state.

Check the signing hash and review digest before approval. The unsigned
preview impersonates validation. After signing, the host derives the
transaction ID from the proof, verifies the proof and runs the validator
before dispatching to the local simulator.

Each interface exercises the two batches above and three transport cases.

| Case | Expected result |
|---|---|
| Cancel before signing | No signature or dispatch |
| Lose the acknowledgement | A new CLI process or a browser reload recovers the receipt without a second signature or dispatch |
| Confirm a simulated drop | Exactly one retry uses the original signed bytes |

These checks exercise the local transport. Only the separate
[recorded batch](#check-the-live-erc-8286-batch) has a public receipt.

### Choose a trusted operator

The examples in `test/examples/hosts/` need the disposable runner. For your
own local setup supply a trusted file whose default export is a factory
returning a fresh `FrameAdapter` or a promise of one. Use
`LocalFrameAdapter` for the draft or `Devnet0FixtureAdapter` for the
Devnet 0 fixture. The latter uses `format: "devnet0-local"`, a loopback
`rpcUrl`, a 36-byte public key and the local chain ID and genesis hash.
The host derives the expected account and validator from the key.
Keep signing, independent proof verification, disposable fork creation,
submission to your local simulator and receipt lookup in the host.
The worker only gets public configuration for reads and unsigned simulation.
Keep the factory free of signing and submission side effects because
recovery can also instantiate it.

* **CLI.** The adapter runs with your process permissions. Use an absolute
  path to code you have reviewed. Run
  `evmcrispr run batch.evml --experimental --frames-host /absolute/adapter.mjs`.
  Inspect the review on stderr and type `yes` at the interactive prompt.
  For a noninteractive run, review the printed digest and repeat the
  command with `--approve-frame DIGEST` for one action. Keep
  `--approve-user-op` for ERC-4337.
* **Terminal.** In `apps/evmcrispr-terminal`, build with
  `VITE_PUBLIC_EXPERIMENTAL=true EVMCRISPR_FRAMES_HOST=/absolute/adapter.ts bun run build`.
  Treat every bundled value as public. Keep keys and credentials outside
  the browser. The example uses a one-use Playwright binding on the test
  page to reach the Python signer without opening a signing endpoint.
  Select **Run** and check the held action before choosing **Approve**.

Check the network and genesis, account, route, validator, public signer,
payer, nonce and signing hash. Review the call data, values and atomic
groups. Compare estimated gas and fees with the explicit limits and fee
cap. Unsigned rehearsal predicts outcomes without proving authorization.
Cancel if a prediction surprises you. A changed review needs fresh approval.

Configure ERC-4337 separately. For example, set
`VITE_BUNDLER_URLS='{"31337":"http://127.0.0.1:9090"}'` at terminal build
time to select a local bundler by chain ID. These URLs are public. Put
any upstream credentials behind your own relay. A missing bundler
leaves that chain without ERC-4337 submission. Frames never uses the
bundler as a fallback.

### Recover a receipt

At `Simulated Frames submitting`, the CLI prints the public recovery context and
the terminal saves it locally before contacting the transport. Save only
the JSON after `Frame context` from CLI stderr in `context.json`. Run
`evmcrispr frame-status context.json --experimental --frames-host /absolute/adapter.mjs`.
In the terminal reload the space and open **previous entries**. The browser
uses local storage for public receipt context. Recovery looks up status
without signing or resubmitting. The examples discard their simulated
receipts on teardown, so they check recovery before stopping Anvil.

`Simulated Frames accepted` means the transport returned the expected hash. If you
interrupt or reload before acknowledgement, acceptance is unknown. Use
read-only recovery and do not resubmit. A receipt timeout means
pending. Only a confirmed drop allows a bounded retry with identical bytes
during the same run. Drop and timeout tests use synthetic transport events.
The Devnet 0 fixture saves only its format, chain ID, local genesis, payer
and transaction ID. If browser storage is unavailable, the fixture stops
before dispatch. Keep the receipt and operation metadata together in the
local transport so a reload can recover the atomic groups.

## Rehearse a validator change at the same address

Start with a secp256k1 account. Install leanSPHINCS, prove that the new
key works and then remove the old validator. The example uses separate
forks to test failure, recovery and the final configuration.

```sh
bun --no-env-file run example:migration > "$work/migration.json"
bun --no-env-file -e 'for (const {engine, report, baseUnchanged} of await Bun.file(process.argv[1]).json()) {
  const [old, batch] = report.steps.slice(-2)
  console.log(engine, report.route, old.reason, batch.execution, report.batchResult, baseUnchanged)
}' "$work/migration.json"
```

Expect four lines, one for each engine and route. Each ends in
`InvalidSelection success 7 true`. The old key signed correctly, but its
validator was gone. The new key used the same nonce to run a
[smart batch](/guides/smart-batches/) that passed the result of `seven()`
to `put(uint256)`. The original chain stayed unchanged.

### Inspect before you rotate

The example host prepares the signed transactions and supplies fresh
forks. In that host, bind `$account` to the **existing** account.
The address below is a placeholder.

```evml
load frames
set $account 0x1111111111111111111111111111111111111111
print @frames:inspect($account)
frames:migrate $account
```

Read [the inspection](/reference/frames/helpers/inspect/) in two parts.
`migration.account` lists installed validators and executor authority.
`migration.protocol` describes the address and any delegation. Removing
a validator leaves the original EIP-7702 key and any installed executors
to assess separately.

[`frames:migrate`](/reference/frames/commands/migrate/) and
[`frames:rotate-key`](/reference/frames/commands/rotate-key/) both
produce a rehearsal report and emit zero transaction actions. Each
`report.steps` array covers 15 steps across three forks.

| Fork | What to check |
|---|---|
| Control | A failed installation rolls back. The old key still works. |
| Recovery | A failed restoration leaves the old validator removed. A surviving leanSPHINCS key can restore it and demonstrate access. |
| Final | The removed validator fails before execution with zero fee. The new validator authorizes the batch at the same address. |

Recovery depends on a surviving key. Check how your applications handle
signatures too. In this fixture, a Safe owner signature and an ERC-2612
permit still work for the external signer. The frame account itself fails
the ERC-1271 and permit checks. See `before` and `after` in the JSON.

For individual changes, give [installation](/reference/frames/commands/install-validator/)
and [removal](/reference/frames/commands/uninstall-validator/) separate
`frames:tx` blocks. Explicitly select a surviving validator for removal.
Keep the account address and update the host's validator pins. Predicting
an address with a different initial key would create a different account.

For **Kernel, Nexus or Safe**, start with
[`print @accounts:inspect($account)`](/reference/accounts/helpers/inspect/).
Check `verified` for ERC-4337. A matching build or a modeled rehearsal
alone cannot authorize Frames. In a [qualified local session](/guides/smart-accounts/#pay-from-a-local-frames-session),
check `migration.framesAvailable` and `migration.native` before using
[`accounts:tx --via frames`](/reference/accounts/commands/tx/).
The CLI and terminal share one wallet state on chain 31337. Public
submission stays disabled. The ERC-8286 example above cannot upgrade these
wallets. See the [migration checks](/guides/smart-accounts/#assess-a-frames-migration).

## Try a threshold sender with a separate payer

A sender wants to transfer 19 wei to two recipients. Its policy requires
two of three keys. A second account agrees to pay only for this sender.
Both policies restrict the recipients and cap the **combined** value at
19 wei. A second transfer of 13 wei would put the total over the cap.

This example needs two execution clients. In a separate shell, start in
`modules/frames` and follow **Native Nethermind replay** and **EELS traces**
in `test/eels/README.md`. Keep the .NET 11 SDK and both client environments
available in that shell. The setup defines `$work`.

```sh
bun --no-env-file run example:sponsored > "$work/sponsored.json"
bun --no-env-file -e 'const r = await Bun.file(process.argv[1]).json()
console.log(r.eels.approvals)
console.log(r.nethermind.deltas)
console.log(r.relay.reason)' "$work/sponsored.json"
```

### Review proof frames offline

The self-paid ERC-8286 `frames:tx` command rejects `--paymaster`. For
sponsorship, `test/examples/sponsored.ts` interprets the EVML block
offline and passes its actions to the threshold review API. **Running
the two sends directly would bypass this review.**

This excerpt uses the example's interpreter, pinned accounts, selected
keys and verifier. The interpreter is bound to the sender on chain 31337.
The host supplies the nonce and fee cap.

```ts
const script = `send ${first} --value 7
send ${second} --value 12`
const review = reviewThresholdTransaction(
  {
    chainId, sender, payer, nonce,
    fees: { maxFeeWei, maxPriorityFeePerGasWei: 1n },
    senderKeys: [key.address, pq.publicKey],
    payerKeys: [sponsor.address],
    actions: await interpreter.interpret(script),
  },
  { sender: senderPin, payer: payerPin },
  { verifyLeanSphincs: pq.verify },
)
```

Keep the original review for finalization. Its JSON representation
describes the intended effects. Only the clients can establish which
approvals and transfers occurred.

### Who signed and who paid

1. Check `review.authorities` for the expected account, validator, scope
   and selected keys. The sender uses secp256k1 and leanSPHINCS. The
   payer uses a separate secp256k1 key.
2. The host checks both deployments and their installed policies.
   `finalizeThresholdTransaction` verifies the ordered proofs.
   Compare `verifiedKeys` with the selected keys.
3. Check `eels.approvals` for the sender's execution approval (2) followed
   by the payer's payment approval (1). Compare the two clients' balance
   and nonce changes.

| Account | Adapted EELS | Native Nethermind |
|---|---:|---:|
| Sender | −19 wei | −19 wei |
| First recipient | +7 wei | +7 wei |
| Second recipient | +12 wei | +12 wei |
| Payer | −1,593,600 wei | −1,441,576 wei |

Only the sender's nonce advances, from 2 to 3. At 2 wei per gas the
clients charge different fees because their gas schedules differ.
The signed fee ceiling is 5,000,000,000,000 wei. Read the actual
charges in `eels.feeWei` and `nethermind.feeWei`. Check `refusals` for eight
authorization failures and one stale replay. None changes balances or
nonces.

### Why the pool refused a valid transaction

The two clients can execute the signed bytes. The local Nethermind pool
filter separately checks the declared validation budget. The three
proofs and two VERIFY frames request 1,027,500 gas against the filter's
300,000 limit. Look for `FrameTxVerifyGasTooHigh` in `relay.reason`.
A self-paid control passes that filter at 99,100 gas. This check covers
one admission rule. The example never submits to a public pool.

This policy supports only direct route 0 accounts and up to sixteen
positive native transfers with empty calldata. A contract recipient can
still execute its receive or fallback function. The fixture uses two
recipients without code.

## ERC-8286 accounts in a custom host

Use `withFrameAccounts` from `@evmcrispr/module-frames` to register
trusted account profiles in one EVML registry. The examples above
provide the host. A script alone cannot set its trusted signer,
validator, network or signing callbacks.

### Deploy the reference account on a disposable node

The [local example](#try-leansphincs-locally) uses
`referenceLeanSphincsAccount` with a raw 36-byte public key. For
secp256k1, `referenceFrameAccount` takes the signer address and returns
its ABI-encoded initialization data. Both return the address, profile,
validator and initialization bytes.

The following EVML mirrors the first local deployment. The prediction
works offline. Deployment and inspection require the configured host
and local node. Use only the public test key shown here.

```evml
load frames
set $validator 0x7309Af13D3E9A0CfaaF7D8757F856F8669332b43
set $key 0x81bb540acd7d0f1cbe22541a629baac7dfab8050723f30790d0a7f2f3896bea66adaf442
print @frames:reference-account($validator $key 0 0)
frames:new-account $a --validator $validator --init-data $key --route 0
print $a
print @frames:inspect($a)
```

The wallet pays for ordinary deployment transactions. The
[deployment command](/reference/frames/commands/new-account/) checks
the factory, validator, account and helpers. Reusing an address requires
the original route and signer, one validator and zero executors. After
a module change, use the existing address with an updated profile.

### Choose an execution route

| Route | How a SENDER call runs | What to review |
|---|---|---|
| 0 · Protocol | The protocol calls the destination directly as the account. | The validator must enforce the policy for every call. |
| 1 · Contract | The account receives a zero-value outer call and forwards the inner call through ERC-7579 `execute`. | Check the inner target, value and data. A zero destination is refused. |

A DEFAULT frame uses the entry point as caller. A smart batch uses an
installed ERC-7579 executor that can call back into the account.
Inspect its permissions before relying on any validator change.

### Register the host

Start from `test/examples/lean-sphincs.ts` for a complete self-paid host
or `test/examples/migration-host.ts` for a host with both validators.

- Pin the draft revision, fixture release, chain ID, genesis hash, fork
  activation, verifier addresses and RPC methods. Use an uncached client
  for both script reads and account checks.
- Pin the account runtime, route, validator code, installation context
  and signer independently of the script. Check `enumerationComplete`
  and the installed validators. Support for module type 11 alone is
  insufficient.
- For [`frames:tx`](/reference/frames/commands/tx/), select an installed
  validator with `--validator`. Otherwise the host's default applies or
  the account must enumerate exactly one matching validator. Inside the
  block, `@me` and `@sender` both resolve to the account.
- For a signed [simulation](/guides/simulation/), build the review with
  `proofReview(action.data)`, finalize it outside the fork and supply
  `simulation: { rawTransaction }` to the host. Supply a trusted
  `verifyLeanSphincs` callback for leanSPHINCS. Leave signing and
  submission disabled in the fork.

### Send from a configured account

The local examples disable submission. For a separately verified deployment,
a custom host must show the exact account, validator, calls, nonce, fees
and signing hash before approving the original action with
`ctx.approveReviewed(action)`. Review every inner call in a smart batch.

The host's `rehearse(review)` must return `true` before the proof provider
runs. EVMcrispr rechecks the account and network before signing and
submission. An optional `preflight` can reject signed bytes before
`send`. The returned hash must match the review. Only an explicit
`"dropped"` result from `wait` allows a configured retry with identical
bytes. Inspect each frame's outcome even if the transaction was included.

### What the client tests cover

The local tests pin the [EIP-8141 draft](https://github.com/ethereum/EIPs/blob/c1f411a6865502735085d31db56703b33103ff21/EIPS/eip-8141.md)
and [leanSPHINCS parameters](https://github.com/ethereum/lean-sphincs/tree/e03316dff00781c6e11a9ddaba15d3f6b63a87d5).
This signer uses a 32-byte signing hash followed by four zero bytes and
produces a 5,646-byte signature. A different key or signature format
requires separate compatibility checks.

[Nethermind](https://github.com/NethermindEth/nethermind/tree/cd4c64c9fbc3f5056c0a5c9b5626baf581f3d2f9)
runs the native transition tool. It checks chain 31337 in the signed
envelope but returns 1 for the EVM `CHAINID` instruction. The host also
checks the chain. The threshold validator alone cannot enforce that limit.

The [EELS revision](https://github.com/ethereum/execution-specs/tree/23830a1999da3dcdb1b4b64254d53e42c0aa3df4)
uses three test-only adjustments for proof elision, transaction IDs and
zero-message claim lookup. With both clients and Anvil set up,
`bun run test:compare` compares the two simulators against native
aggregate results and adapted EELS frame receipts for 24 signed cases.
