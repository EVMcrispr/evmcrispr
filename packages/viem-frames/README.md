# @evmcrispr/viem-frames

Experimental EIP-8141 proof frames for viem. Prepare and review transactions
offline or use a host that independently verifies the deployment and supplies
the proof provider. Select the [Hegotá Devnet 0 format](#hegotá-devnet-0)
explicitly for chain 705632405. The default codec uses a later draft.

## Hegotá Devnet 0

The [frozen revision](https://github.com/ethereum/EIPs/blob/2a8d5a46622e01fe04eb602965c33fdd1cc6d57f/EIPS/eip-8141.md)
encodes a 32-byte key and a 32-byte message followed by proof bytes.
For leanSPHINCS the key is `keccak256(publicKey)` and the proof is the
36-byte public key followed by a 5,646-byte signature. The message to the
signer is the 32-byte digest with four trailing zero bytes. For secp256k1
the key is the left-padded signer address and the proof is `yParity || r || s`.

Use the RPC results directly, without a standard Ethereum transaction
formatter that might drop the frames. Here `rpcTx` and `receipt` are the
results of `eth_getTransactionByHash` and `eth_getTransactionReceipt` for
the same included, self-paid transaction. Supply an independent local
leanSPHINCS verifier for PQ signatures.

```ts
import {
  parseDevnet0Transaction, hashDevnet0Transaction,
  verifyDevnet0Signatures, decodeDevnet0Receipt,
} from "@evmcrispr/viem-frames"

const tx = parseDevnet0Transaction(rpcTx)
const { serialized, sigHash, txHash } = hashDevnet0Transaction(tx)
await verifyDevnet0Signatures(tx, verifyLeanSphincs)
const { frames, gasUsed } = decodeDevnet0Receipt(tx, receipt)
```

- `encodeDevnet0Transaction` and `decodeDevnet0Transaction` handle full
  type-0x06 bytes. `devnet0Request(tx)` replaces each proof with its length.
  `devnet0SigningInput(request)` hashes the typed RLP with Keccak-256,
  replacing proof data with the pair `[claim, proofLength]`.
- `reviewDevnet0Transaction(request)` freezes a chain-bound request.
  `devnet0Budget(request, baseFee, blobBaseFee?)` uses the 12,000 base
  and a floor of 64 gas per encoded frame byte.
- After approval, `signDevnet0Transaction(review, { request, signer })`
  accepts one self-paid protocol signature. Here `request` is a trusted,
  uncached RPC callback. The helper checks the chain, genesis and fork
  before signing and again before returning the verified bytes. The host
  must check account code, signer policy, nonce, funds and rehearsal.
- For external proofs, `finalizeDevnet0Transaction(review, proofs)` checks
  the signing input against the original review. Verify signatures separately.
  The transaction ID includes ordered proof digests and can only be computed
  after proofs arrive. Use `txHash` for receipt lookup. No helper broadcasts.

The [five upstream vectors](https://github.com/ethereum/EIPs/blob/2a8d5a46622e01fe04eb602965c33fdd1cc6d57f/assets/eip-8141/transaction-hash-vectors.json)
are copied unchanged under [CC0](https://github.com/ethereum/EIPs/blob/2a8d5a46622e01fe04eb602965c33fdd1cc6d57f/LICENSE.md)
in `test/fixtures/devnet0/vectors.json`. The adjacent `transaction.json` and `receipt.json` capture the
recorded [Devnet 0 transaction and receipt](https://dora.hegota-devnet-0.ethpandaops.io/tx/0x07bca45e7307f34a83d773454dc785b63dd924cfd8d74891c34e4300fe92c9da)
from block 8510.

The public RPC results in `evmcrispr-transaction.json` and
`evmcrispr-receipt.json` record [EVMcrispr's ERC-8286 batch](https://dora.hegota-devnet-0.ethpandaops.io/tx/0x6c2b725b41f2b12ee3a56fa054c31527b1ae43eed1f8d134d4e058c8bc2a6cb2)
in block 50,341. All four frames committed. The transaction parser uses
`from` and requires the optional `sender` field to agree when present.
It recomputes the transaction ID in both cases.

## Offline proof frames

The offline codec follows the [EIP-8141 draft at c1f411a6](https://github.com/ethereum/EIPs/blob/c1f411a6865502735085d31db56703b33103ff21/EIPS/eip-8141.md).
The [13 upstream vectors](https://github.com/ethereum/EIPs/blob/c1f411a6865502735085d31db56703b33103ff21/assets/eip-8141/transaction-hash-vectors.json)
are copied unchanged into `test/fixtures/transaction-hash-vectors.json` under
[CC0](https://github.com/ethereum/EIPs/blob/c1f411a6865502735085d31db56703b33103ff21/LICENSE.md).

The seven-item envelope uses transaction type `0x06` and mode 3 for PROOF.
Older frame transactions and their signatures are incompatible. The codec
uses viem for RLP and Keccak and `@noble/hashes` for SHAKE256.

`ProofFrameTransaction` takes bigint `chainId` and `nonce`, empty
`nonceKeys: []`, a `sender`, `frames`, `fees` and `blobVersionedHashes`.
Use `fees.maxFeeWei` for the total fee budget across all gas dimensions and
`fees.maxPriorityFeePerGasWei` for the tip in wei per gas. Both are bigint.
The codec rejects extra fields, including `maxFeePerGas`.

Every frame takes numeric `mode` and `flags`, `target` (null resolves to
the sender), bigint `limits.execution` and `limits.state` in gas, and bigint
`valueWei`. Modes 0–2 take hex `data`. Leading proof frames (mode 3) take
hex `key`, `message` and `proof` instead. For a `ProofFrameRequest`, replace
each `proof` with `proofLength`, a number of bytes.

- `proofFrameSigningInput(request)` derives the typed `signingPreimage`
  from the claims and lengths alone. It returns the 40-byte SHAKE256
  `wideSigHash`, its 32-byte prefix as both `sigHash` and `txHash`, and
  each proof's verifier, claim, resolved claim, length and elided bytes.
- `encodeProofFrameTransaction(tx)` and `decodeProofFrameTransaction(raw)`
  convert between a complete transaction and canonical typed RLP.
  `hashProofFrameTransaction(tx)` returns the signing fields plus
  `rawTransaction` and its Keccak-256 `payloadHash`. Replacing a proof with
  different bytes of the same length changes only the wire bytes and payload hash.
- `hashProofFrameInput(raw)` also accepts partially or fully elided inputs
  for hashing. A transaction containing an elision flag always fails decoding.

These functions check structural constraints and static gas caps. They do
not verify proofs, check chain state, sign or broadcast transactions.

### Estimate and settle proof frame fees

Call `proofFrameBudget(request, baseFee, blobBaseFee?)` with a
`ProofFrameRequest` and bigint block base fees in wei per unit of gas.
A request with blobs requires the blob base fee. A total fee budget below
`requiredMaxFee` fails before execution. The frozen result includes

- `intrinsic` with `dataCost` and `valueCost`, and the execution `floor`.
  `proofBytes` counts only proof suffixes. Their contributions `proofCost`
  and `proofFloor` are already included in `dataCost` and `floor`.
- `executionLimit` and `stateLimit` summed across all frames. The
  `validationExecution` and `validationState` sums stop at the first
  frame allowed to approve payment, or include all frames if none can.
  This earliest possible payment point establishes neither actual
  approval nor eligibility for public relay.
- `standardGasLimit` including intrinsic gas, `maxGas` allowing for the
  floor plus state, `blobGas`, `blobFee`, `maxPriorityFee`, and the payer's
  reservation `maxCost` in wei. `gasPrice` is the EVM's GASPRICE value.
  Unused gas can free budget for a larger tip per gas at settlement.

Call `budget.settle(usage, refundCounter = 0n)` with one
`{ execution, state }` bigint pair per frame in order. Supply execution
before refunds (the full execution limit for every proof), final state
after refills and rollbacks, and only the surviving storage refund counter.
Use zeroes for skipped frames. The result gives `unusedGas`,
`gasUsedBeforeRefund`, the capped `appliedRefund`, `executionGas` after
the floor, `stateGas`, and total `gasUsed`. The final `fee` equals
`baseFeePaid` (including blobs) plus `priorityFeePaid`. The payer receives
`payerRefund` from the reservation. These calculations check gas limits
only. Use the receipt decoder below to check outcomes and logs.

### Review and finalize offline

Run this ES module with Bun or Node with `structuredClone`. The chain ID and
addresses are example data. No network or wallet is needed.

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

`reviewProofFrameTransaction` freezes a copy of the input along with the
signing fields and operations. Inspect every operation, its flags, resolved
target, gas limits and value, plus the chain ID, sender, nonce, blobs, total
fee budget and tip. A 32- or 40-byte zero message resolves to the corresponding
signing digest. Explicit messages remain literal. Show the resolved claims
and proof lengths in bytes before asking for proofs.

Pass the original review to `finalizeProofFrameTransaction` in the same
module instance. A copy or deserialized review must be reviewed again.
Provide either one byte string per proof in frame order or the entire
returned transaction as hex. Finalization checks the full signing preimage
including all claim bytes and proof lengths. **A match establishes byte
consistency only.** An invalid proof of the right length can still match.
Use `decodeProofFrameTransaction` directly for offline inspection of
compatible bytes from an unknown chain.

### Deployment boundary

`proofFrameCandidate` identifies this draft by commit. Its provisional protocol
verifiers end in `81a1` (secp256k1) and `81a3` (leanSPHINCS). The expiry
verifier is a separate contract. The compatible fixture release, chain ID,
genesis, fork and RPC methods are unknown. There is no built-in deployment,
default endpoint or Devnet 1 assignment.

`jointDevnet0` records the [older draft](https://notes.ethereum.org/@ethpandaops/hegota-devnet-0),
[execution fixtures](https://github.com/ethereum/execution-specs/releases/tag/tests-hegota-devnet%40v0.1.0)
and [network metadata](https://github.com/ethpandaops/hegota-devnets/tree/932e19dda3e72d6db196b9fec68432c4b2d73ff0/network-configs/devnet-0/metadata)
for chain 705632405. The Bogota fork timestamp is 1797254880 and Heze
activates at epoch 20. The older [leanSPHINCS key and proof layout](https://pq.ethereum.org/briefs/acdt107/)
is incompatible. The default deployment guard rejects this genesis and the historical
chain IDs 705632405, 1337, 3151908, 81411, 81412 and 81413.

For a **separately verified deployment**, a host can call
`await requestProofFrameTransaction(review, deployment, request, provider)`.
The host must independently verify a fixture release for the exact revision
and provision a trusted `ProofFrameDeployment` outside EVML. Pin the
candidate's `profileId` (from `proofFrameCandidate.id`) and `specCommit`,
`fixtureRelease`, bigint `chainId`, `genesisHash`, fork name and activation
timestamp in Unix seconds (bigint), supported `rpcMethods` and a list of
compatible `verifiers`, including custom verifier contracts. An empty list
is sufficient only for a proof-free request.

Supply a trusted uncached `request({ method, params })` returning the raw
RPC result. The guard reads `eth_chainId` and `eth_getBlockByNumber` for
genesis and latest, checks the fork timestamp, then calls the asynchronous
`provider(review)`. It finalizes the returned proofs or full bytes and
repeats the network checks before returning. RPC reads cannot establish
the release, verify contract behavior or detect a dishonest node. The
host controls both callbacks and must keep them bound to the trusted
configuration. The package supplies no private keys or broadcaster.

Before account deployment, call
`verifyProofFrameDeployment(deployment, chainId, request, verifier)` with
either protocol address from `proofFrameCandidate.provisionalVerifiers`.
A leanSPHINCS-only deployment may list just `leanSphincs.verifier`.
`verifySecp256k1Deployment(deployment, chainId, request)` still checks the
secp256k1 address.

### Host-managed proof submission

`await sendProofFrameTransaction(review, host)` requires the original frozen
review from `reviewProofFrameTransaction`. It accepts exactly one leading
proof, one self-paid VERIFY with flags 3 and one or more DEFAULT or SENDER
calls with flags 0 or 4. Both schemes use a 32-byte zero message marker
and zero proof state gas. The account paying for the transaction may differ
from the signer.

| Proof target | Key | Proof length in bytes | Minimum execution gas |
| --- | --- | ---: | ---: |
| secp256k1 (`0x…81a1`) | signer address left-padded to 32 bytes | 65 | 3,100 |
| leanSPHINCS (`0x…81a3`) | raw nonzero 36-byte public key | 5,646 | 21,300 |

The trusted host supplies a `ProofFrameHost` with the deployment and
uncached request described above. Bind every callback to that deployment
and the intended account. No endpoint or signing method is selected here.

1. `rehearse(review)` must successfully rehearse this exact request and
   return `true` before the provider runs. The optional
   `revalidate(review, stage)` should throw if account, nonce or other
   assumptions have changed. It runs before signing (`"sign"`) and each
   submission (`"send"`), followed by fresh deployment checks.
2. `provider(review)` returns a one-element array of proof bytes or the
   full canonical transaction. The sender checks the signing preimage.
   For secp256k1 it recovers the signer over `review.sigHash` from the
   proof's `v || r || s` (parity 0 or 1, 32-byte r and low s).
   For leanSPHINCS the sender also passes the host signal to the provider
   and requires local verification of the finalized proof before preflight.
3. Optional `preflight(raw, review)` checks the signed bytes before each
   submission. Only `true` permits submission when provided.
   `send(raw, review)` must return `review.txHash`. The sender checks this
   before calling optional `onSent(txHash)` and then `wait(txHash)`.
4. `wait` returns the normalized receipt below. Only the literal
   `"dropped"` authorizes an identical-byte retry within `maxRetries`
   (0 by default, maximum 3). Timeouts and unknown outcomes stop the
   sender. Check the transaction by hash before taking further action.

Callbacks are asynchronous except for the notification. Pass a `signal`
and use it inside callbacks to interrupt pending operations. The sender
checks cancellation at callback boundaries. Cancellation cannot recall a
submission. Callback failures omit transport details.

`decodeProofFrameReceipt(review, receipt)` accepts the following
`ProofFrameReceipt` projection. The host adapts its own node's response,
retaining frame order and omitting extra fields such as cumulative gas.

```ts
{
  transactionHash: Hex
  payer: Address
  frames: {
    status: 0 | 1 | 2
    gasUsed: { execution: bigint, state: bigint }
    logs: { address: Address, topics: Hex[], data: Hex }[]
  }[]
}
```

The hash must match the review and the payer must be the sender. Each
frame reports execution gas before refunds and final state gas, both
within its limits. PROOF consumes its full execution limit. Both prefix
frames must succeed without logs. A failed frame (0) reverts and the
rest of its atomic group is skipped (2) with zero gas. A successful
frame (1) rolls back if any later group member fails, including the
first member with a clear atomic flag. Reverted, skipped and rolled-back
frames retain no logs or state gas. Only proof frames can succeed at the
two reserved protocol verifier addresses. A committed transfer of nonzero
ETH to another account must start its logs with the EIP-7708 system event
for the reviewed sender, recipient and amount.

The result includes `txHash`, `payer` and `frames` with zero-based `index`,
`outcome` (committed, rolled-back, reverted or skipped) and the original
status, gas and logs. Inspect each frame for durable effects. The sender's
`ProofFrameResult` also reports `preflight` as `"passed"` or `"unavailable"`.

### Experimental leanSPHINCS signer

Use disposable keys for local tests only. The draft above pins
[ethereum/lean-sphincs at e03316d](https://github.com/ethereum/lean-sphincs/tree/e03316dff00781c6e11a9ddaba15d3f6b63a87d5).
The local test backend uses `py-lean-pq==0.23.0b3` (protocol 6).
Parameter sets with different key or signature lengths are incompatible.
The public key is the concatenation of the 18-byte public seed and the
18-byte root. The minimum proof budget includes 21,200 for verification
and 100 for warm access. Use `leanSphincs.executionGas` for this total.

Supply a trusted `LeanSphincsSigner` with `publicKey: Hex` and asynchronous
`sign(message, signal?)` and `verify(publicKey, message, signature, signal?)`.
All bytes are hex. Keep private material, signing limits and cancellation
handling inside the signer. Both methods receive the 32-byte `review.sigHash`
followed by four zero bytes. Sign those exact 36 bytes once, without an
additional hash or message prefix.

```ts
import {
  leanSphincs, leanSphincsProvider, sendProofFrameTransaction,
} from "@evmcrispr/viem-frames"
import { zeroHash } from "viem"

// Use this as frame 0 before reviewing the complete request.
const proof = {
  mode: 3, flags: 0, target: leanSphincs.verifier,
  limits: { execution: leanSphincs.executionGas, state: 0n },
  valueWei: 0n, key: signer.publicKey, message: zeroHash,
  proofLength: leanSphincs.signatureBytes,
} as const

// After review, with the trusted host callbacks and pinned deployment above.
const result = await sendProofFrameTransaction(review, {
  ...host,
  ...leanSphincsProvider(signer),
})
```

The adapter pins the public key and checks it against the review before
signing. Its `leanSphincsPublicKey()` returns the pinned key or throws
if the signer identity changed. The EVML module checks this before review,
signing and submission. The `verifyLeanSphincs(publicKey, message, signature, signal?)`
callback must perform cryptographic verification locally. Only the boolean
`true` authorizes progress. A custom provider, including one returning raw
transactions, still needs this trusted callback. Offline finalization and
`requestProofFrameTransaction` alone only establish byte consistency.
