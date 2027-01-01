# Frames on the execution redesign

Status: proposal, for the owner to review. Nothing here is built.

Frame transactions (PR #79, `origin/frames`, 31 commits) were written before
the execution redesign (PR #89 and #90), and for devnets that came before the
official ones. This says how to bring them onto both. It replaces the Frames
items left open in the
[execution design](2027-01-01-execution-state-design.md).

## Decided by the owner (2027-01-01)

- **Only the official Hegota devnets:** `hegota-devnet-0` and
  `hegota-devnet-1`.
- **What was experimental goes**, `post-verify` (POST_TX, EIP-7906) first.
- **PR #81 is closed.** Frame assertions may come back later.
- **`frames:tx` stays a command of its own.**

## The two networks

| | devnet-0 | devnet-1 |
| --- | --- | --- |
| Chain id | 705632405 | 702633016 |
| RPC | `https://rpc.hegota-devnet-0.ethpandaops.io` | `https://rpc.hegota-devnet-1.ethpandaops.io` |
| Explorer | `https://dora.hegota-devnet-0.ethpandaops.io` | `https://dora.hegota-devnet-1.ethpandaops.io` |
| [EIP-8141](https://eips.ethereum.org/EIPS/eip-8141) at | `2a8d5a46` | `19ca3abf` |
| Spec | [notes](https://notes.ethereum.org/@ethpandaops/hegota-devnet-0) | [notes](https://notes.ethereum.org/@ethpandaops/hegota-devnet-1) |

Both RPCs answered on 2027-01-01, and the chain ids are what they said. Each
has an id of its own, so nothing has to tell them from a local node.

Devnet-1 is meant to supersede devnet-0, and they are **not** compatible: the
claim of a signature, the signature hash, the transaction hash, the default
code's operations and the mempool rules all differ. Each is a profile. Devnet-1
is built first, so that devnet-0 can be dropped by deleting its profile.

Where the EIP and a devnet disagree, the devnet counts: the EIP at `19ca3abf`
says 9,000 gas for a frame transaction, and devnet-1 charges 12,000.

## What the official format changes

`origin/frames` speaks an older EIP-8141.

| `origin/frames` | Official devnets |
| --- | --- |
| A list of signatures beside the frames | `PROOF` frames (mode 3), before all others |
| An account's code reads the signature | It asks `HASCLAIM` whether a key signed |
| `POST_TX` frames and `TXTRACE` | Do not exist |
| Nonce keys | Reserved, and must be empty |
| A maximum fee for each gas | One `max_fee` for the whole transaction |
| Account deployed in the validation prefix | Not in devnet-1's public mempool |
| Another account pays | Not in devnet-1's public mempool |

So `@forshtat/hegota-support`, which encodes the old format, goes too. viem
2.58.19 has no frame transactions, and ox's support for devnet-1 is an open pull
request (wevm/ox #772). `viem-frames` gets a small encoder of its own, tested
against the vectors of the EIP, to be replaced by viem's when it is released.

## What is removed

- `frames:post-verify`, `TXTRACE`, the event reader, the step tracing that
  served it, and the contracts `FrameAccountHegota` and `FrameSponsorHegota`.
- The ethrex Hegota devnet (3151908; its RPCs answered 502 on 2027-01-01) and
  the Alt-mempool devnet (1337), with the ERC-8421 sidecar and its gateway.
- The three local devnets and `scripts/frame-devnet.ts`, which run the old
  client build.
- Shared chain ids: `sharedId`, `chain-identity.ts`, `shared-chain.ts`.
- **Sponsors** (`frames:new-sponsor`), for now. See the questions below.

## What stays

- `frames:tx`, `frames:verify`, `frames:default` and `frames:new-account`.
- Accounts without code, which sign with their own key through the default code.
- The test wallet of the terminal. A browser wallet cannot sign type 0x06, so
  without it nobody could send one from there.
- `FrameAccount`, written again over `HASCLAIM`. It gets a new address, and is
  deployed by an ordinary transaction before its first frame transaction.

## Approach

**A new branch on top of #90, by theme.** The 31 commits are not replayed:
about 43 files were changed by both sides, the early commits build a simulator
that #90 rewrote, and much of the rest is now removed. `origin/frames` stays as
it is until this is done.

### The simulator

`SimContext` of #90 already has checkpoints, calls, nonces, balances, warm
addresses, one origin for the transaction, and transient storage that lasts as
long as it. Frames adds, in Revm and in EthereumJS:

- **Extra opcodes**, decided by the module: `APPROVE`, `TXPARAM`,
  `FRAMEDATALOAD`, `FRAMEDATACOPY`, `FRAMEPARAM` and `HASCLAIM`.
- **The steps of a call**, for the mempool's rules on the `VERIFY` frame only.
- **The devnets' gas**, behind one named schedule: state gas with a pool for
  each frame, its refills, and EIP-7708's transfer logs.

Each goes into the shared backend suite first. The Revm part is merged in Rust
and its WASM is built again.

Not simulated at first, and said so when a script meets them: leanSPHINCS
proofs, contract verifiers, `SETSELFDELEGATE` and `VOUCH`.

### Recording a frame transaction

Core opens the transaction, the module runs its frames, and core reads the
balance changes, closes it and records it as any other: block, receipt, hash,
the tasks its events start, suggested assertions.

```ts
type SimulatedOutcome =
  | {
      kind: "included";
      status: "success" | "reverted";
      logs: SimLog[];
      gasUsed: bigint;
      /** Why the line fails, when the chain keeps the transaction. */
      failure?: string;
      /** What its receipt also has: the payer, each frame's status. */
      details?: Record<string, unknown>;
    }
  | { kind: "rejected"; reason: string };
```

| Case | Receipt | Fee | The line |
| --- | --- | --- | --- |
| Every frame succeeds | success | paid | goes on |
| A frame of the body fails | reverted; what succeeded outside its atomic group stays | paid | fails; `-!>` captures it |
| The proof or validation fails, or the mempool refuses it | none | none | fails before it is sent; `=!>` captures it |

The protocol's receipt has no status for the whole transaction, only one for
each frame. Ours is `reverted` as soon as one frame failed or was skipped.

### Reads inside the block

In `frames:tx ( … )` a command reads what the calls before it leave, as in a
batch since #90. The block is a batch context with its own `route`, which says
who makes each call: the sender, or the entry point for `frames:default`.
`frames:verify` is not read through, as it runs before the calls.

## Order

Each step builds by itself and keeps the tests green.

1. **`viem-frames` for devnet-1**: format, hash, signing, receipts.
2. **Simulator pieces**, in both backends.
3. **Module actions and recording**, tested with an action of a test module, so
   that core is not tested through Frames.
4. **The `frames` module**: networks, commands, simulation, `FrameAccount`.
5. **Devnet-0's profile.**
6. **Terminal**: review, sending, the test wallet.
7. **Reads inside the block.**
8. **Guide and changelog.**

## Tests that decide it is done

- The EIP's vectors for the format and the hash, for each devnet.
- Every test of `origin/frames` whose subject stays, on both backends.
- The same transactions sent to each devnet and simulated: same frame statuses,
  logs and gas. Run by hand, with a key funded by the devnet's faucet.
- What the mempool refuses is refused in the fork. The public RPCs offer neither
  `eth_simulateV1` nor a simulation of frames, so this is compared by sending.
- The same transfer with `exec` and with `frames:tx` under `suggest: true`: the
  same suggestion, and one fee.
- A frame that fails after a transfer: one reverted receipt and its fee, and no
  suggestion that says otherwise.
- `vault:deposit` then `vault:redeem max` in one `frames:tx` block.
- `cow:sell` and `bridges:bridge` in it ask for `--async true`, as in a batch.

## Questions for the owner

1. **Sponsors.** Devnet-1's public mempool takes only transactions whose sender
   pays for itself. Devnet-0's rules still have paymasters, but one that is not
   the canonical one may have a single transaction pending. *Recommended: leave
   them out until the newer mempool takes them.*
2. **Local devnets.** They could come back with the official client images.
   *Recommended: not now; `sim:fork` covers tests without a network.*
