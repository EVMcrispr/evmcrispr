---
title: Frame Transactions
experimental: true
---

An EIP-8141 *frame transaction* is a transaction made of several calls, called
frames, each with its own caller, gas limits and result. It is the protocol's
native form of what EVMcrispr does with `batch`: one signed unit carrying many
steps, with validation and payment as part of the transaction itself. The
`frames` module writes one from a block and sends it on one of two devnets:

- `hegotaDevnet` (chain 3151908), the ethrex Hegota devnet. Its node admits a frame transaction under
  EIP-8141's own mempool rules, and it runs checks after the transaction
  ([post-verify](#checks-after-everything-post-verify)).
- `framesAltMempool` (chain 81413), a devnet you run on your machine with an
  ERC-8421 *alternative mempool* in front of it, which admits what the
  canonical rules would refuse (a staked sponsor, for instance).

⚗️ **Experimental**: available at [next.evmcrispr.com](https://next.evmcrispr.com)
and the dev terminal, not on evmcrispr.com.

:::caution
From a plain address, your wallet is asked to sign the frame transaction
itself, a type `0x06` transaction, with the standard `eth_signTransaction`.
No browser wallet does that yet (MetaMask refuses with its own error): use the
terminal's test wallet on `framesAltMempool`, or send **from a smart account**
that your wallet authorizes with typed data
(see [From a smart account](#from-a-smart-account)). Frame transactions are
sent on devnets only, and a devnet can be reset at any time.
:::

## One transaction, several frames

`frames:tx` takes a block and returns a single transaction. Each call in the
block is one frame, in the order written. Nothing inside it is sent on its own.

```evml
load frames [tx]

tx (
  send 0x8943545177806ED17B9F23F0a21ee5948eCaa776 --value 1e9
  exec 0x0000000000000000000000000000000000000001 "approve(address,uint256)" 0x0000000000000000000000000000000000000002 100
)
```

| Written | Frame(s) |
|---|---|
| `exec …`, `send …` | one SENDER frame, called by the transaction's sender. If it fails, the later frames still run. |
| `batch ( … )` | its frames are atomic: all of them succeed or none does |
| `default ( exec … )` | each call is a DEFAULT frame, called by the entry point rather than by you |
| `verify <target> … --approve execution\|payment\|both` | one VERIFY frame |
| no `verify`, no `--paymaster` | a self-verify on the sender, added first |
| `--paymaster <addr>` | an execution-only verify on the sender, then a pay frame on `<addr>` |

The first thing a frame transaction does is validate itself. By default the
sender approves its own transaction with one signature, so you write nothing.
`default` and `verify` are commands of the module: write them `frames:default`
and `frames:verify`, or import them with `load frames [tx verify default]`. They
work only inside `frames:tx`.

## Atomic groups

Frames are independent by default. `batch` makes a group all-or-nothing:

```evml
load frames [tx]

tx (
  exec 0x0000000000000000000000000000000000000001 "f()"
  batch (
    exec 0x0000000000000000000000000000000000000001 "g()"
    exec 0x0000000000000000000000000000000000000002 "h()"
  )
)
```

A `verify` cannot be inside a `batch`.

## Verification and payment

`verify` writes a VERIFY frame: a static call that must itself approve the
transaction. `--approve` says which scope the frame permits (what its flags say,
not something EVMcrispr does). An account can approve the execution, the
payment, or both. A `default` frame right before a `verify` with the same target
is that verify's *pre-verify*.

```evml
load frames [tx verify default]

tx (
  verify @me --approve execution
  default (
    exec 0x0000000000000000000000000000000000000002 "pullFee(address,uint256)" @me 1000000
  )
  verify 0x0000000000000000000000000000000000000002 "verify()" --approve payment
  exec 0x0000000000000000000000000000000000000001 "f()"
)
```

When someone else pays, use the shortcut instead of writing both verifies:

```evml
load frames [tx]

tx --paymaster 0x0000000000000000000000000000000000000002 --paymaster-data 0x1234 (
  exec 0x0000000000000000000000000000000000000001 "f()"
)
```

`--mempool alt|canonical` picks where the transaction goes. `canonical` sends
the raw bytes to the node's public mempool, which admits a frame transaction
only under EIP-8141's strict rules; it is the default on `hegotaDevnet`.
`alt` sends it to the alternative mempool, the default on `framesAltMempool`,
the only one of the two that has one.

The block is checked before anything is signed. The validation prefix must be
one the mempool recognizes (`[self_verify]` or `[only_verify, pay]`, each
verify with at most one pre_verify); verifies come before any call;
`--paymaster` excludes an explicit `verify --approve payment`; a block holds at
most 64 frames; and only plain transaction commands on the current chain and
sender are allowed inside it (no `switch` to another chain, no wallet requests).

## Gas

Every frame has its own limits.

- **Validation frames** (the prefix) are never sized. A `verify` gets the
  builders' defaults unless it has `--gas`: 30,000 when its target is the
  sender, 50,000 otherwise. A `default` frame that is a pre_verify needs its own
  `--gas`.
- **Execution gas** of a call frame is the `--gas` of its `exec` or `send`, else
  `frames:tx --gas <n>`.
- **State gas** of every call frame is `frames:tx --state-gas <n>`, 200,000 when
  it is not given (a new storage slot costs 97,920, a new account 183,600, each
  byte of deployed code 1,530). Unused state gas is refunded, so a generous
  value costs only the reservation. A frame whose state gas runs out fails, and
  `sim:fork` fails it too on the Hegota devnet, whose gas schedule it runs.

```evml
load frames [tx]

tx --state-gas 200000 (
  exec 0x0000000000000000000000000000000000000001 "f()" --gas 100000
)
```

Nothing sizes the call frames for you yet: every call needs its `--gas` (or the
block's). A missing one stops the run before anything is signed, naming the
first frame that lacks it.

To learn it, simulate the transaction on a fork of its network: the fork runs
the frames and logs, for each call written without `--gas`, the gas it used
and the `--gas` to send it with.

```evml
load sim
load frames [tx]

sim:fork --using ethereumjs --on hegotaDevnet (
  sim:set-balance @me 1e18
  tx (
    send 0x8943545177806ED17B9F23F0a21ee5948eCaa776 --value 1e9
  )
)
```

### Fees

The fees are the node's unless the block gives them: `frames:tx
--max-fee-per-gas <wei>` and `--max-priority-fee-per-gas <wei>` are signed as
written. In a fork they are what the payer pays for the frames' gas used, so a
simulation shows who paid and how much; without them the simulated
transaction runs free.

```evml
load sim
load frames [tx new-account]

sim:fork --using revm --on hegotaDevnet (
  sim:set-balance @me 1e18
  new-account $account --owner @me
  send $account --value 0.1e18
  tx --account $account --max-fee-per-gas 50e9 (
    send 0x8943545177806ED17B9F23F0a21ee5948eCaa776 --value 1e9 --gas 50000
  )
  sim:expect @bool(@balance(ETH $account) < @num(0.1e18 - 1e9))
)
```

### Mempool rules

A public mempool admits a frame transaction only when its validation frames
cannot be invalidated between admission and inclusion: they may not read the
block, balances or transient storage, read storage other than the sender's,
or reach an account that does not exist, and they fit a gas budget. On a fork
of the Hegota devnet, `sim:fork` checks these rules as that devnet's node does
and stops the run naming the one a send would break, for instance a sponsor
whose verify frame reads its own storage. The sender's own verify frame is not
checked (the fork impersonates it), nor the limit of one pending transaction
per sponsor. The alternative mempool's rules are not checked.

When `frames:tx` sends on the Hegota devnet, it also asks the node, once the
transaction is signed and before it is submitted, whether its mempool would
admit it. The node knows what a fork cannot (its other pending transactions,
what it holds back of a sponsor's balance for them): if it says no, the run
stops with its reason and nothing is sent.

### After admission

When the mempool admits the transaction, the run prints its hash. It then
waits up to two minutes for the receipt and prints each frame's status and the
payer. If the transaction is not mined by then, the run stops with the
mempool's status and, on the Hegota devnet, a link to its explorer
([Dora](https://dora.hegota.ethrex.xyz)): a pending frame transaction holds the
sender's nonce, so a later transaction from the same sender would collide with
it. A transaction the node admits and then loses without mining it is
submitted again, the same signed bytes, up to twice.

## From a plain address

Without `--account`, the transaction's sender is your wallet's address. When
it is sent, the frames, the nonce and the fees go to the wallet in one
`eth_signTransaction` request of type `0x6`, the standard request for any
transaction type, so a wallet that implements EIP-8141 works unchanged. The
transaction the wallet returns is sent only if it is exactly the one asked
for and its signature is your address's; the wallet never chooses the
mempool. A wallet that cannot sign it answers with its own error, and the run
stops there with a hint to use `--account`.

The terminal's **Test wallet** (experimental, in the wallet menu) signs them.
It holds anvil's ten public accounts and serves only chains whose RPC is on
your machine, such as `framesAltMempool`. Before it signs anything it shows
what it was asked, read from the bytes: for a frame transaction, every frame's
mode and what it means, its approval scope, target, value, decoded call and
limits, then who pays, the nonce, the fees, the most it can cost and the
signature hash. Approve signs; Reject stops the run. Its keys are public, so
it refuses any chain reached over the network, the Hegota devnet included.

## From a smart account

Most wallets cannot sign a frame transaction, but they can sign typed data. The
module therefore ships a *frame account*: a contract whose validation frame
accepts an EIP-712 signature of its owner. Your wallet signs, the account is the
transaction's sender, and a *sponsor* contract can pay for it. This is how the
terminal sends one, with MetaMask. It is experimental and runs on
[next.evmcrispr.com](https://next.evmcrispr.com) and the dev terminal.

Two commands make the contracts, each with ordinary transactions of its own
signed by the wallet, and bind the address to a variable:

- `frames:new-account <variable> --owner <address> --salt <n>` creates the
  owner's account (default `@me`, salt 0) through the frame account factory.
  Its address follows from the owner and the salt, and
  [`@frames:account(owner salt)`](/reference/frames/helpers/account/) gives it
  before the account exists, so it can be funded first. The Hegota devnet runs
  a build of the account of its own, so the same owner and salt give a
  different address there than on `framesAltMempool`. On a chain where the
  account exists, nothing is sent; on one without the factory, the factory is
  deployed first.
- `frames:new-sponsor <variable> --for <account> --fund <wei>` deploys a sponsor
  that pays for the transactions of that account only, and sends `--fund` wei
  with it to pay with. Its owner (default `@me`) may withdraw.

`frames:tx --account <account>` makes the account the sender. The connected
wallet must be the account's owner; it signs but never sends. With
`--paymaster <sponsor>` the sponsor's validation call is filled in, so no
`--paymaster-data` is needed.

```evml
load frames [tx new-account new-sponsor]
switch hegotaDevnet

new-account $account --owner @me
send $account --value 0.001e18
new-sponsor $sponsor --for $account --fund 0.05e18

tx --account $account --paymaster $sponsor --state-gas 200000 (
  send 0x8943545177806ED17B9F23F0a21ee5948eCaa776 --value 1e9 --gas 50000
)
```

The three steps run top to bottom: the account and the sponsor are deployed,
then one frame transaction is sent from the account and paid by the sponsor.
The account keeps its own balance for what it sends (the `send $account`), and
pays nothing for gas.

### What the wallet shows

MetaMask shows one signature request, "EVMcrispr Frame Account": typed data
`FrameTransaction` with a single field, `sigHash`, the hash of the frame
transaction, under the account's address and the transaction's chain. It
cannot show the frames themselves, so the terminal's review lists them before
you are asked: every frame's mode, approval scope, target, value, limits and
call, the account, who pays, and the shape of the typed data the owner signs
(its domain and its one field). The review does not show the nonce, the fees,
the cost or the hash: they are read from the chain when the transaction is
sent. The fees, and the most the frames' gas can cost at them, appear as a
console line just before MetaMask asks. The transaction signed is exactly the
one reviewed; only the nonce, the fees and the generated validation calls are
added.

### The sponsor

A sponsor pays only for its account: asked to approve a transaction from any
other sender, its validation frame reverts and the transaction is invalid. The
account's owner is not enough; the sponsor holds the funds, and its owner can
withdraw what is left.

### Gas

The account's check gets 40,000 execution gas and the sponsor's 50,000; they
used about 15,000 and 10,500. Body frames are never sized for a smart account, so
every call needs its own `--gas`, as in the example (a missing one stops the
run before anything is signed). The fees are the node's; a fee above 10 gwei
per gas is refused before the wallet is asked.

### The MetaMask network

The Hegota devnet's chain id, 3151908, is also Kurtosis' default, so a local
node can have it too. A chain with that id is the Hegota devnet only where its
block 0 is the one of `https://rpc1.hegota.ethrex.xyz`.

The terminal adds the devnet's RPC to MetaMask when the script switches to it,
and refuses to continue if MetaMask already has that id as another network,
rather than sign for it. Set that network's RPC to
`https://rpc1.hegota.ethrex.xyz`, or remove the network so the terminal adds
it, and run the script again. In the CLI a local node on that id is used as
itself: set the id's RPC to it (`EVMCRISPR_RPC_URL_3151908`); a wallet on
another network than the one the id is read from is refused before anything
is signed. `framesAltMempool` has an id of its own and is added like any other
network. The terminal only offers these networks when experimental features
are on.

## Smart batches

A frame transaction's calls are fixed when it is signed. A smart batch,
`batch !(...)`, adds what is only known when the transaction runs: a value
read on-chain at that moment (`@balance!(...)`, a `::!` call), what an earlier
call returned (`-> [...]`), a check (`assert`) or a branch. Inside
`frames:tx` its calls are one atomic group: if a check fails, none of them
takes effect. The [Smart batches](/guides/smart-batches) guide covers what a
smart batch can express.

It runs from a frame account, never from a plain sender: the account calls the
ERC-8211 composable executor, which reads and computes the runtime values and
calls the account back (`executeFromExecutor`) for each call. That takes two
things, once each:

1. **The executor on the chain.** [`contracts:install smart-batches`](/reference/contracts/commands/install/)
   puts it at its canonical address when it is missing and sends nothing when
   it is there (the Hegota devnet has it; a new `framesAltMempool` does not).
   Its code is checked before anything is signed.
2. **The executor installed in the account**, as an ERC-7579 executor module,
   in a frame transaction of its own. Without it, `frames:tx` stops before
   signing and names the line to add.

Here a sponsored account sends 0.001 ETH only if it still holds at least
0.005 ETH when the transaction runs:

```evml
load contracts
load frames [tx new-account new-sponsor]
switch hegotaDevnet

contracts:install smart-batches
new-account $account --owner @me
send $account --value 0.01e18
new-sponsor $sponsor --for $account --fund 0.05e18

# Once per account
tx --account $account --paymaster $sponsor --gas 200000 (
  exec $account "installModule(uint256,address,bytes)" 2 0x0000821108B5C9F3fe17E40811bE5b66DaF8f0e7 @bytes("" utf8)
)

tx --account $account --paymaster $sponsor --gas 300000 (
  batch !(
    assert @balance!(ETH @sender) >= 0.005e18
    send 0x8943545177806ED17B9F23F0a21ee5948eCaa776 --value 0.001e18
  )
)
```

`@sender` is the account. If the check fails, the batch's frames revert or are
skipped, and the run warns which one; the transaction is still included and
its sponsor still pays, as for any frame that fails. The batch's calls take
the block's `--gas`.

A call's target and amount can be read at run time when it carries calldata
(`exec`, `token:transfer`). A plain ETH transfer (`send` without `--data`)
cannot: its amount must be known when the script is written.

## Checks after everything: post-verify

On the Hegota devnet a frame transaction can end with checks that run after
everything else and read what the transaction actually did: EIP-7906 POST_TX
frames. Write them in a `post-verify` block, the last statement of
`frames:tx`; each `assert` or `exec` line is one check. If a check fails, the
transaction's body is reverted (the transaction is still mined, with status
0, and its fee paid), and EVMcrispr says which check failed.

```evml
load frames [tx post-verify]
switch hegotaDevnet

tx --gas 300000 (
  send 0x000000000000000000000000000000000000dEaD --value 1
  post-verify (
    assert @balance!(ETH 0x000000000000000000000000000000000000dEaD) >= 1
    exec 0x643DfBbbA8a30f9b2e79c5b0B3589106E2fd8DbF "assertExactBeneficiary(address)" 0x000000000000000000000000000000000000dEaD
  )
)
```

An `assert` is checked by EVMcrispr's assertions contract on the state the
body left. An `exec` calls an assertion contract; the
[hegota demo](https://github.com/forshtat/hegota-demo) deployed these on the
Hegota devnet, each reading the transaction's trace:

| Contract | Address | Call | Fails when |
|---|---|---|---|
| RequiredEventAssertion | `0x0c1fA596B6ADA68deB19F67B15f5B99eA43B9C13` | `assertRequiredEvent(bytes32,uint256)` | no event has this first topic with this amount as its first data word |
| MinOutputAssertion | `0xCFdC6239C460bb544EcC1F6A90Cb02Bce4168B01` | `assertMinOutput(address,address,(uint8,bytes))` | no `Transfer` from the token to the recipient meets the constraint |
| ApprovalCapAssertion | `0x4826b1e49828b50b7c78dC61C928cf52773E62Df` | `assertApprovalCap(address,address,(uint8,bytes))` | the token's `Approval` to the spender does not meet the constraint |
| ExactBeneficiaryAssertion | `0x643DfBbbA8a30f9b2e79c5b0B3589106E2fd8DbF` | `assertExactBeneficiary(address)` | any other address gained ETH |
| ProxyIntegrityAssertion | `0x42D1F899aBcdd79ADf8620e7b8008010093D9691` | `assertNoImplementationChange()` | any contract's EIP-1967 implementation slot was written |
| SafeControlPlaneAssertion | `0x83519C0497d582e3687B21F3b60998eA8060fB7D` | `assertSafeControlPlaneUnchanged(address)` | the Safe's threshold or guard was written |

The transaction is sent as written: a check guards against what happens
between signing and inclusion (a sandwich, a swapped implementation), so
nothing is checked before you sign. To see the checks run first, simulate:
`sim:fork --on hegotaDevnet` runs POST_TX frames on both in-process backends.
The simulation emits the EIP-7708 transfer logs the chain emits for ETH
transfers, so a check that reads events sees what it would on the chain. A check of the
payer's balance sees it charged the most the transaction can cost, as on the
chain, when `frames:tx` gives fees (`--max-fee-per-gas`); without them the
simulation charges nothing.

## The alternative mempool

`framesAltMempool` is a mining devnet with the ERC-8421 sidecar in front of
its node, started from the repository with `bun scripts/frame-devnet.ts up
altmempool`. Its RPC (`http://127.0.0.1:14337/rpc`) is the sidecar's, which
passes reads on to the node; frame transactions become valid a few minutes
after it starts. It runs an earlier revision of EIP-8141 than the Hegota
devnet: no POST_TX frames, and `sim:fork` checks none of its mempool's rules.

## Limits on the built-in devnets

- The sender is a frame account, or a plain address whose wallet signs type
  `0x06` transactions. The `frames` module sends wherever the script runs:
  from the terminal with your browser wallet, or from the CLI with
  `--wallet-rpc`.
- A frame account has one owner and no recovery or rotation.
- One signature: the sender's own (secp256k1), or the account owner's typed
  data. Not covered: P256 or arbitrary signatures, paymaster signatures, keyed
  nonces other than key 0, recent roots, `deploy` frames and `--expires`.
- Frame transactions are sent on frame devnets only, `hegotaDevnet` and
  `framesAltMempool` among them; any other chain is refused by name. Only
  `framesAltMempool` has an alternative mempool, and only the Hegota devnet
  runs POST_TX assertion frames (`post-verify`, above).

## Review proof frames offline

The [December 19 EIP-8141 draft](https://github.com/ethereum/EIPs/blob/c1f411a6865502735085d31db56703b33103ff21/EIPS/eip-8141.md)
uses mode 3 for PROOF. The ethrex Hegota devnet uses it for POST_TX.
The draft is offline by default. Sending requires a separately verified
deployment and a [configured host](#erc-8286-accounts-in-a-custom-host).
Joint Devnet 0 (705632405) follows an older revision,
and compatibility with a later joint devnet remains unverified.

Install with `bun add @evmcrispr/viem-frames viem` and run the example
as an ES module in a runtime with `structuredClone`. All values are
illustrative. No network connection or wallet is needed.

```js
import {
  reviewProofFrameTransaction, finalizeProofFrameTransaction,
  decodeProofFrameTransaction,
} from "@evmcrispr/viem-frames"
import { numberToHex } from "viem"

const review = reviewProofFrameTransaction({
  chainId: 31337n, nonceKeys: [], nonce: 0n,
  sender: "0x1111111111111111111111111111111111111111",
  fees: { maxFeeWei: 10n ** 18n, maxPriorityFeePerGasWei: 10n ** 9n },
  blobVersionedHashes: [],
  frames: [{
    mode: 3, flags: 0, target: "0x2222222222222222222222222222222222222222",
    limits: { execution: 8000n, state: 0n }, valueWei: 0n,
    key: numberToHex(1, { size: 32 }), message: numberToHex(0, { size: 32 }),
    proofLength: 2,
  }, {
    mode: 1, flags: 3, target: null,
    limits: { execution: 80000n, state: 0n }, valueWei: 0n, data: "0x",
  }],
})
console.log(review.request.fees, review.operations, review.signingPreimage)

const result = finalizeProofFrameTransaction(review, ["0x0001"]) // dummy proof
const checked = finalizeProofFrameTransaction(review, result.rawTransaction)
console.log(checked.txHash, checked.payloadHash)
console.log(decodeProofFrameTransaction(checked.rawTransaction))
```

The fee budget is total wei and the priority fee is wei per gas. Review the
resolved claim and proof length in bytes before obtaining proofs. Finalization
compares the complete signing input. Different proofs of equal length can
have the same transaction ID and different payload hashes. The dummy proof
demonstrates encoding only. Proof validity and execution remain unchecked.

## ERC-8286 accounts in a custom host

Use `@frames:inspect($account $validator)` to read account capabilities. The
same capability probes appear under `erc8286` in `@accounts:inspect`.
For a reference deployment `@frames:inspect` also reports the scheme and
public signer of each recognized installed validator. Type 11
alone cannot identify a frame validator. An incomplete list means the
account could not enumerate its installed validators reliably.

### Deploy the reference account on a disposable node

Start a fresh local `anvil --chain-id 31337` with its default deterministic
deployer. Use only its disposable, unlocked test accounts here. In an
installed workspace, save this as `modules/frames/example.ts` and run
`bun modules/frames/example.ts` from the repository root. This example
pins the genesis of the node you just started for **deployment only**.
Anvil runs the ordinary deployment transactions. The example disables
proof signing and submission because this node lacks the draft opcodes.

```ts
import { createEvml } from "@evmcrispr/core"
import { referenceFrameAccount, withFrameAccounts } from "@evmcrispr/module-frames"
import { proofFrameCandidate as draft } from "@evmcrispr/viem-frames"
import { createPublicClient, createWalletClient, http } from "viem"

const chainId = 31337
const transport = http("http://127.0.0.1:8545")
const rpc = createPublicClient({ transport, cacheTime: 0, ccipRead: false })
const [payer, signer] = await createWalletClient({ transport }).getAddresses()
if (!payer || !signer) throw Error("Expected two local Anvil accounts")
const wallet = createWalletClient({ transport, account: payer })
const route = 1
const salt = 42n
const ref = referenceFrameAccount({ chainId, signer, route, salt })
const disabled = async () => { throw Error("Deployment only") }
const frames = withFrameAccounts({
  rpc, profiles: [ref.profile],
  deployment: {
    profileId: draft.id, specCommit: draft.specCommit,
    fixtureRelease: "anvil-local-deploy-only", chainId: BigInt(chainId),
    genesisHash: (await rpc.getBlock({ blockNumber: 0n })).hash!,
    fork: { name: "local", timestamp: 0n },
    verifiers: [draft.provisionalVerifiers.secp256k1],
    rpcMethods: ["eth_chainId", "eth_getBlockByNumber"],
  },
  rehearse: disabled, provider: disabled, send: disabled, wait: disabled,
})
console.log({ payer, signer, ...ref })
await createEvml().use(frames)
  .with({ chainId, transports: { [chainId]: transport },
          onLog: console.log, onOutput: console.log })
  .script(`load frames
print @frames:reference-account(${ref.validator} ${ref.initData} ${salt} ${route})
frames:new-account $a --validator ${ref.validator} --init-data ${ref.initData} --salt ${salt} --route ${route}
print $a
print @frames:inspect($a)`)
  .execute(wallet, { prepareChains: false })
```

The two printed addresses should match `ref.account`. Running the same
script again checks the deployment and sends nothing. Try route 0 to
create a separate account. Both route and salt default to zero. The
validator address is also exported as `secp256k1FrameValidatorAddress`.
The host chooses the authorized signer independently of the EVML script.
`initData` is exactly the 32-byte ABI encoding of that nonzero address.

The connected wallet pays for up to three separately estimated transactions.
The Arachnid proxy at `0x4e59b44847b379578588920cA78FbF26c0B4956C`
creates the factory and stateless validator with zero CREATE2 salt.
The factory creates a direct account with its initial validator and
configuration bound into the constructor. The account and validator each
create an opcode helper at nonce 1. The account therefore starts at nonce 2.
Use the pending nonce when preparing a transaction.

The host and script RPCs must agree with the deployment pins. The command
checks the runtime code, including the helpers, before and after deployment.
It can resume after an interruption. Reuse requires the original route,
sole validator, signer data and zero executors. If you have since installed
modules, use the existing address with `frames:tx`. The built-in validator
reads its signer from the account. After rotating the key, update the
trusted signer on the **existing** account profile. Predicting with the
new key would produce a different address. Review any installed executor
carefully because it can act as the account and change modules.

### Try leanSPHINCS locally

The [runnable example](https://github.com/EVMcrispr/evmcrispr/blob/next/modules/frames/test/examples/lean-sphincs.ts)
starts a disposable Anvil, deploys an account on each route, checks the
predictions against the bound addresses and prints two linked transfers
for review. Install Anvil and set `EELS_PYTHON`
as in the [local fixture setup](https://github.com/EVMcrispr/evmcrispr/blob/next/modules/frames/test/eels/README.md#opt-in-leansphincs-replay).
Run these commands from `modules/frames` in the installed workspace.

```sh
bun test/examples/lean-sphincs.ts
bun run example:proof
```

The first command stops at review. The second explicitly signs test
transactions and runs them in `sim:fork`. Both use a disposable loopback
node on chain 31337. The first unlocked Anvil wallet pays for ordinary
deployments. The second is the recipient. The frame account pays the
simulated fees. The test identities are public. Never fund them on a
public network.

For a new account use `referenceLeanSphincsAccount({ chainId, publicKey, route, salt })`
and register its `profile`. The validator is also exported as
`leanSphincsFrameValidatorAddress`. Its `initData` is the raw nonzero 36-byte
public key (18-byte public seed followed by the 18-byte root). The example
uses this fixture on route 0 with salt 0.

```evml
load frames
set $validator 0x7309Af13D3E9A0CfaaF7D8757F856F8669332b43
set $key 0x81bb540acd7d0f1cbe22541a629baac7dfab8050723f30790d0a7f2f3896bea66adaf442
print @frames:reference-account($validator $key)
frames:new-account $a --validator $validator --init-data $key
print @frames:inspect($a)
```

For an **existing account**, keep the original account, route and code
hash. Add only the validator pin once that validator has been installed
on chain. A new prediction using the PQ key describes a different
account. An account with a secp256k1 validator still installed can still
be authorized by that key. Selecting leanSPHINCS for one transaction
leaves that authority in place.

This host example assumes one existing secp256k1 profile and a deployment
independently verified for **both** protocol verifiers. Pass its result
to `withFrameAccounts`. A host configured only for leanSPHINCS can pin
just `leanSphincs.verifier` and use `...leanSphincsProvider(signer)`
directly with the new account profile.

```ts
import { referenceLeanSphincsAccount, type FrameAccountHost } from "@evmcrispr/module-frames"
import { leanSphincs, leanSphincsProvider, type LeanSphincsSigner,
         proofFrameCandidate } from "@evmcrispr/viem-frames"

export function mixedHost(host: FrameAccountHost, signer: LeanSphincsSigner): FrameAccountHost {
  const [existing] = host.profiles
  if (!existing || host.profiles.length !== 1) throw Error("Expected one account")
  const pq = referenceLeanSphincsAccount({
    chainId: existing.chainId, publicKey: signer.publicKey,
  })
  const adapter = leanSphincsProvider(signer)
  return {
    ...host, ...adapter,
    profiles: [{
      ...existing,
      validators: [...existing.validators, ...pq.profile.validators],
    }],
    async provider(review, signal) {
      const verifier = review.proofs[0]?.verifier.toLowerCase()
      if (verifier === leanSphincs.verifier) return adapter.provider(review, signal)
      if (verifier === proofFrameCandidate.provisionalVerifiers.secp256k1)
        return host.provider(review, signal)
      throw Error("Unexpected proof verifier")
    },
  }
}
```

Choose the installed validator explicitly in EVML. Substitute the current
account and destination. Use the same reviewed host gate shown below.

```evml
load frames
set $account 0x1111111111111111111111111111111111111111
set $validator 0x7309Af13D3E9A0CfaaF7D8757F856F8669332b43
frames:tx --account $account --validator $validator --gas 78700 --max-fee 1000000000000000 --max-priority-fee-per-gas 1 (
  send 0x3333333333333333333333333333333333333333 --value 1
)
```

The pin carries `scheme: "leanSPHINCS"` and `signer: publicKey`. Omitted
schemes retain the secp256k1 address format. The module checks the host
key, installed validator, account configuration, runtime and helper code
before review, signing and submission. Only the reference leanSPHINCS
validator is supported. Its validator data must be empty.

The adapter exposes `leanSphincsPublicKey()` for identity checks and verifies
each signature locally before submission. Both signing and verification
use the 32-byte signing hash followed by four zero bytes. This draft uses
[leanSPHINCS e03316d](https://github.com/ethereum/lean-sphincs/tree/e03316dff00781c6e11a9ddaba15d3f6b63a87d5)
with a 5,646-byte signature and verifier `0x…81a3`. Other parameter sets
require separate compatibility checks.

### Simulate a self-paid reference account

Run `bun run example:proof` to try both dispatch routes with ethereumjs and
revm. The example gives each account one test ETH and sets the base fee to
1 wei. On a fresh fork, two linked transfers of 7 and 12 wei increase the
recipient balance by 19 wei. In a separate run the second call invokes an
unknown method on the account. The first transfer rolls back, leaving the
recipient balance unchanged. Both signed runs consume a nonce and pay fees
on the fork. Anvil receives no proof transactions.

The EVML below uses the route 0 account and recipient from the example.
Change `--using` to `ethereumjs` to run the other backend. To try the
rollback, replace the second transfer with
`exec $account "unknownMethod()" --gas 95000`. Review the changed
`frames:tx` block again before preparing its signature.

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

For an **unsigned preview**, register `withFrameAccounts(host)` without
`simulation`. The simulator impersonates validation and budgets the full
PROOF and VERIFY limits. Execution shows what the body did. Authorization
and relay eligibility remain unknown. Gas and fees are estimates.

For a **signed run**, prepare the exact bytes outside the fork. The
[runnable host](https://github.com/EVMcrispr/evmcrispr/blob/next/modules/frames/test/examples/lean-sphincs.ts)
interprets the block once to obtain a reviewed ERC-8286 action. It pins the
local genesis, reference profile and verifier. It supplies the adapter's
identity and verification callbacks and disables signing and sending in
the simulation host. Only the disposable fixture signer prepares proofs.

```ts
import { proofReview, withFrameAccounts } from "@evmcrispr/module-frames"
import { finalizeProofFrameTransaction, leanSphincsProvider } from "@evmcrispr/viem-frames"

const adapter = leanSphincsProvider(signer)
const review = proofReview(action.data)
const proofs = await adapter.provider(review)
const { rawTransaction } = finalizeProofFrameTransaction(review, proofs)
const frames = withFrameAccounts({
  ...host,
  leanSphincsPublicKey: adapter.leanSphincsPublicKey,
  verifyLeanSphincs: adapter.verifyLeanSphincs,
  simulation: { rawTransaction },
})
```

Register `frames` and the sim module in a fresh EVML registry for the
fork. The simulator binds the bytes to the review, checks the signature,
nonce and reference code, and runs VERIFY. A matching `HASCLAIM` followed
by `APPROVE(3)` authorizes execution and payment. Invalid authorization
stops before the body runs. A valid authorization can still produce
reverted execution. **Relay eligibility remains unknown** in both modes.

This local path supports self-paid reference accounts. General state gas
refills across frames are outside the model. The simulator stops on
nested calls to protocol verifiers and on `SELFDESTRUCT` or `APPROVE`
in the transaction body, even in a nested call. The existing public
devnet profiles keep their legacy simulation rules.

### Rehearse a validator change at the same address

Use the signed migration example on disposable chain **31337**. In the
installed workspace, put Anvil on PATH and set `EELS_PYTHON` to a Python
3.12 interpreter with `py-lean-pq==0.23.0b3`. The setup and JSON format
are in `modules/frames/test/eels/README.md`.
Run from `modules/frames` with no wallet or external RPC.

```sh
bun --no-env-file run example:migration > migration.json
```

The example binds `$account` to the original direct ERC-8286 reference
account. It pins both validators, with only secp256k1 installed initially.
The host interprets the smart batch once and passes its data to
`prepareFrameMigration`. It keeps the returned block number, hash,
timestamp and base fee with the reviews. A throwaway secp256k1 key and
the public leanSPHINCS test signer finalize the transactions outside EVML.
Never fund these identities or share signed bytes.

Replace the placeholder account with the address configured in the fixture host.

```evml
load frames
set $account 0x1111111111111111111111111111111111111111
print @frames:inspect($account)
frames:migrate $account
```

`frames:rotate-key $account` runs the same rehearsal. Both commands need
the dedicated host and emit a report with zero actions. Neither signs,
sends, changes the host default nor retries through ERC-4337. The example
compares revm and EthereumJS on both dispatch routes and checks the
original Anvil state after each run.

1. **Check rollback.** A failed atomic installation leaves the old signer
   usable and the new validator unauthorized. The reverted body still costs
   a fee and consumes a nonce.
2. **Prove recovery.** On a separate fork, the old key installs leanSPHINCS.
   The new key proves access, then removes the old validator. A failed
   restoration leaves it removed. Restoration and successful old-key use
   require a surviving authority. Losing the new key defeats this recovery.
3. **Check removal.** On a fresh fork, repeat installation, proof and
   removal. A valid old signature at the current nonce now fails with
   `InvalidSelection` before execution. The new key uses that nonce to run
   the same executor batch tested with the old key before migration.
   It captures `seven()` and passes the result to `put(uint256)`.

For individual changes, `frames:install-validator` and
`frames:uninstall-validator` require a standalone self-call in a configured
proof transaction. Choose the surviving validator explicitly for removal.
The installed executor **can still act as the account**. An unrelated
caller cannot uninstall modules. Route 0 allows a direct external SENDER.
Route 1 requires the account's `execute` wrapper for that call.

Read the application checks separately from frame authorization. Before
and after removal, a native Safe with the external signer as owner accepts
its signature, and an ERC-2612 permit grants that signer's allowance.
Using the frame account as Safe owner instead reaches an unsupported
ERC-1271 path. The direct ERC-1271 probe also reverts. The permit for the
account fails with `ERC2612InvalidSigner`. These results apply to the
tested proxies and token only. Broader compatibility and relay eligibility
remain unknown. Removing a validator cannot disable an EIP-7702 key.
EIP-7851 and EIP-8151 enforcement remain unverified.

For other accounts, start with `@accounts:inspect($account)`. The current
Kernel, Nexus and Safe7579 profiles support only their verified ERC-4337
routes. Kernel's root validator and hooks, Nexus's built-in K1 authority,
and Safe7579's owners, threshold, adapter, guards and fallback handler
each need separate review. None has a registered same-address frame
upgrade with verified storage layout and recovery. Keep the existing
route unless an independently reviewed migration is available. For a new
address, inventory assets, permissions and approvals separately.

### Send from a configured account

The following example assumes a host that has pinned the illustrated account
and validator. Replace both addresses and the call destinations with your
fixture addresses. Omit `--validator` to use the configured default. Without
a default, the account must enumerate exactly one validator matching a
trusted pin. The module checks the selected validator's installation, code
and context again before requesting a proof and before each submission.

```evml
load frames
set $account 0x1111111111111111111111111111111111111111
set $validator 0x2222222222222222222222222222222222222222
set $target 0x3333333333333333333333333333333333333333
frames:tx --account $account --validator $validator --gas 90000 --max-fee 1000000000000000 --max-priority-fee-per-gas 1 (
  exec $target "add(uint256)" 1
  batch (
    exec $target "add(uint256)" 2
    exec $target "add(uint256)" 3
  )
)
```

The account is both `@me` and `@sender` inside the block and pays for the
transaction. The required `--max-fee` caps the total gas charge in wei.
Call values are additional. Supply the priority cap in wei per gas and
`--gas` for VERIFY and calls without their own limit. The prefix contains
one PROOF for the selected scheme and one self-paid VERIFY that
approves execution and payment. Leave out explicit verification, sponsorship,
`--mempool`, `--max-fee-per-gas` and `post-verify`. For a local rehearsal,
[simulate the reference account](#simulate-a-self-paid-reference-account)
with ethereumjs or revm.

The draft public mempool allows a validation prefix of 100,000 execution
gas. A secp256k1 PROOF uses 3,100, leaving at most 96,900 for VERIFY.
A leanSPHINCS PROOF uses 21,300, leaving at most 78,700 for VERIFY.
The reference account inspects every frame to check the SENDER modes and
targets, so large batches can exceed the budget. Rehearse the exact frames
and split a batch only if separate transactions are acceptable. A larger
fee cap cannot fix a frame gas shortage. Execution and state budgets are
separate. Fund the account for the gas budget and call values before
sending. Passing a rehearsal does not guarantee public mempool admission.

The same script works on both routes. Protocol dispatch (0x00) sends
each SENDER frame directly to its destination. Validation must enforce
all call policy. Contract dispatch (0x01) sends each SENDER frame to the
account with zero outer value. Its ERC-7579 `execute` carries the original
target, value and data in single-call revert mode. DEFAULT calls retain
their own targets. A smart batch uses the installed ERC-7579 executor and
its authenticated callback. Review its individual steps and any runtime
values before approval.

On contract dispatch, the reference account's ERC-7579 implementation
treats a zero target as a privileged call to the account itself.
`frames:tx` rejects SENDER calls to the zero address before review on
this route. To call the account itself, use its address explicitly.
DEFAULT calls and protocol dispatch still target the address you provide.

In this example, the account needs both `0x0301` for the first SENDER and
`0x0300` for both group members. A single SENDER uses `0x0201` independently
or `0x0200` in a group. Mode checks right-pad these prefixes to 32 bytes.
The report numbers frames from 1. If the last call reverts, the first
call commits and the second rolls back. The run reports each result before
raising the error. A skipped frame never ran.

### Register the host

`withFrameAccounts` returns the frames module for one EVML registry. Supply
the same uncached RPC transport for script reads and account checks. This
example accepts the deployment, reviewed profiles and callbacks from the
host. Display the full description, including the inner calls, fee cap
and transaction hash, before accepting approval.

```ts
import { createEvml } from "@evmcrispr/core"
import { withFrameAccounts, type FrameAccountHost } from "@evmcrispr/module-frames"
import type { ModuleActionDescription, TransactionAction } from "@evmcrispr/sdk"
import { createPublicClient, type Transport, type WalletClient } from "viem"

export function runFrames(
  source: string,
  wallet: WalletClient,
  transport: Transport,
  host: Omit<FrameAccountHost, "rpc">,
  confirmReview: (review: ModuleActionDescription | TransactionAction) => Promise<boolean>,
) {
  const rpc = createPublicClient({ transport, cacheTime: 0, ccipRead: false })
  const chainId = Number(host.deployment.chainId)
  return createEvml()
    .use(withFrameAccounts({ ...host, rpc }))
    .with({ chainId, transports: { [chainId]: transport }, onLog: console.log })
    .script(source)
    .execute(wallet, {
      prepareChains: false,
      signal: host.signal,
      handlers: {
        async transaction(action, ctx) {
          if (!await confirmReview(action)) throw Error("Cancelled")
          return ctx.next(action)
        },
        async module(action, ctx) {
          if (action.module !== "frames" || action.kind !== "erc8286")
            throw Error("Unexpected module action")
          if (!await confirmReview(action.description)) throw Error("Cancelled")
          return ctx.approveReviewed!(action)
        },
      },
    })
}
```

- Pin `deployment` to the exact `proofFrameCandidate` revision, fixture
  release, chain ID, genesis, fork name and activation timestamp, verifier
  addresses and RPC methods. No compatible public network is supplied.
  Use the same deployment for every callback.
- Supply `profiles` as an array of `Erc8286Profile` from
  `@evmcrispr/sdk/onchain/compiler`. Each identifies a direct deployment by
  `chainId`, `account`, `accountId`, `accountCodeHash`, numeric `route` and
  `encoding`. Pin each validator's `address`, `codeHash`, installation
  `context`, `signer` and optional `validatorData`. The optional
  `defaultValidator` is an address. The account receives `verify(bytes)`
  with either ABI-encoded `(address,bytes)` (`abi`) or the 20-byte validator
  address followed by its data (`packed`). A proxy's code hash alone cannot
  establish its implementation.
- Implement `rehearse(review)` to validate the exact request on that route,
  including the SENDER policy and payment approval. Only a successful
  rehearsal returning `true` enables `provider(review)`. For secp256k1, return a one-item
  array containing the 65-byte proof over `review.sigHash` (parity 0 or 1,
  then 32-byte r and low s), or the full canonical signed transaction.
- Optional `preflight(raw, review)` checks signed bytes. An omitted check
  is reported as unavailable. `send(raw, review)` returns the transaction
  hash, which must match `review.txHash`. `wait(hash)` returns a normalized
  `ProofFrameReceipt` from `@evmcrispr/viem-frames` or `"dropped"`. Only
  an explicit drop permits a retry using identical signed bytes. Set
  `maxRetries` from 0 to 3. Observe the abort signal inside callbacks.
  Cancellation cannot recall a submitted transaction.

### What the client tests cover

The [local execution checks](https://github.com/EVMcrispr/evmcrispr/blob/next/modules/frames/test/eels/README.md)
exercise 27 secp256k1 cases and a separate 24-case leanSPHINCS suite with unmodified Nethermind `Evm t8n` using
`Eip8141Prototype` from [PR #17101](https://github.com/NethermindEth/nethermind/pull/17101)
at `cd4c64c9fbc3f5056c0a5c9b5626baf581f3d2f9`. This is a local state
transition. It tests neither RPC submission nor mempool propagation.

The EELS comparison uses [Bogota PR #4209](https://github.com/ethereum/execution-specs/pull/4209)
at `23830a1999da3dcdb1b4b64254d53e42c0aa3df4`. Its unchanged client
rejects the control at the zero-message claim query. The test harness adapts
proof elision, transaction ID and `HASCLAIM` to the pinned December draft.
The account and adapted harness use the same 32-byte zero message to
select the canonical transaction digest. The two clients share the same
lean-pq release. Their intrinsic gas and calldata floor schedules differ,
so compare fee settlement against each client's own gas usage.

After setting up both pinned clients, run `bun run test:compare` from
`modules/frames`. Both simulators replay the same 24 signed cases starting
from the Nethermind setup state. They must match native aggregate gas,
fees, balances, nonces and logs, and adapted EELS frame status and gas.
For the 5,646-byte proofs that hit the calldata floor, EELS charges
93,336 extra gas. The comparison checks this difference separately.
These local tests enable no public deployment. Pin a compatible fixture
independently before using a signing provider.

### Try a threshold sender with a separate payer

On local chain 31337, a sender can authorize two native transfers while a
second account authorizes only the fee. Follow the pinned client setup
in `modules/frames/test/eels/README.md` under “Sponsored EVML settlement”.
Run the example from `modules/frames` with its disposable test identities.

```sh
bun --no-env-file run example:sponsored > sponsored.json
```

The example interprets these commands offline under the sender account.
Running the commands by themselves would omit the threshold review.

```evml
send 0x9999999999999999999999999999999999999999 --value 7
send 0x2222222222222222222222222222222222222222 --value 12
```

The host passes the two actions to `reviewThresholdTransaction` along with
trusted deployment details, nonce, fee limits and selected keys. Both direct
ERC-8286 accounts use protocol dispatch (route 0) and the same type 11
`ThresholdFrameValidator`. Both allow these targets and at most 19 wei
in total. Empty calldata can still invoke a contract's receive or fallback
function. The fixture uses two recipients without code.

Read `review.authorities` in the JSON report. The sender selects one
secp256k1 and one leanSPHINCS key from three configured keys. A separate
secp256k1 key authorizes payment for this specific sender.
`finalizeThresholdTransaction` checks the ordered signatures. The host
must independently check deployed code and policy. The signed envelope
binds chain 31337 because this pinned Nethermind transition tool returns
1 from the EVM `CHAINID` instruction.

Compare the proposed roles with `eels.approvals`. The sender approves
execution (2) and the payer approves payment (1). Both clients move 19 wei
from the sender and advance only its nonce. With a signed ceiling of
5,000,000,000,000 wei, the payer spends 1,593,600 wei in adapted EELS
and 1,441,576 wei in native Nethermind. EELS names the payer in the receipt.
The native check identifies the account charged from its balance change.

The same signed transaction fails Nethermind's local pool gas filter with
`FrameTxVerifyGasTooHigh`. It requests 1,027,500 validation gas against
a default limit of 300,000. A self-paid control passes this filter. The
example exercises only these pinned local clients. It makes no public
submission and relies on neither a default account nor vouching.

## Combining with

- [Simulation](/guides/simulation): `sim:fork --using ethereumjs` (or `revm`)
  runs `frames:tx` frame by frame. Legacy frame networks impersonate the
  sender's verification. A configured reference account can also run
  [with a signed proof](#simulate-a-self-paid-reference-account).
- [Smart Batches](/guides/smart-batches): a smart batch is EVMcrispr's
  equivalent on contract-based accounts, and `frames:tx` cannot be nested in one.
- [Operating a Safe](/guides/safe): a Safe collects many owners' approvals for
  one execution, where a frame transaction collects verify frames for one.
