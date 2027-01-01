---
title: "sim:fork"
---

Fork the blockchain and execute commands in a simulation.

Smart blocks: cannot be nested. This command performs an immediate wallet, RPC, external-service or control-flow operation and cannot run inside an atomic batch.

## Syntax

```evml
sim:fork <block>
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `block` | `block` | Build time | Commands to execute in the fork |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--block-number` | `number` | Build time | Block number to fork from |
| `--as` | `address` | Build time | Account the block is run by: `@me` inside the fork, impersonated for every transaction that names no other sender. Defaults to the connected account. |
| `--on` | `chain` | Build time | Chain to fork (name or id), and the chain --block-number is a block of. Defaults to the current chain. |
| `--from` | `address` | Build time | Deprecated: use --as. |
| `--auth-token` | `string` | Build time | RPC provider authentication token |
| `--using` | `simulation-mode` | Build time | Simulation backend (anvil, hardhat, tenderly, tenderly-multichain, ethereumjs, revm, rpc: the chain's own node, through eth_simulateV1) |

## Examples

```evml
# Fork and set account balance
sim:fork --using anvil (
  sim:set-balance @me 100e18
)

# Run the block as another account
sim:fork --as 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 (
  sim:set-balance @me 100e18
)
```

<!-- HAND-WRITTEN -->

## Account and chain

`--as` names the account the block is run by, and `--on` the chain the
fork is of. They are the options of [`switch`](../../../std/src/commands/switch.md),
which works the same way inside a fork:

```evml
load sim

set $who 0x44fA8E6f47987339850636F88629646662444217

sim:fork --as $who --on gnosis (
  sim:set-balance @me 100e18
  exec 0xe91D153E0b41518A2Ce8Dd3D7944Fa863463a97d "deposit()" --value 1e18
)
```

- Inside `--as`, `@me` is that account and every transaction that names no
  other sender is sent from it (impersonated). `--from` did the same and
  is deprecated.
- `--on` forks the named chain whatever chain the script is on, and
  `--block-number` is a block of that chain. Without it the fork is of the
  current chain.
- When the block ends, the script is back on the chain and the account it
  had before the fork.
- A `switch` without a block inside the fork holds until the end of the
  block it is written in: the fork itself, or an `if` or `loop` inside it.
- The fork's block is a block like any other: when it ends, the fork is
  back on the chain it started on (nothing happens if it never left it).

## A fork inside a simulation

A script that is simulated as a whole, or a `sim:fork` inside another one,
starts the block from what was done before it: the transfers, storage edits
and clock changes made so far are there. When the block ends, also when it
fails, all of what it did is undone. Variables it set keep their value.

- Without `--using` the block runs on the backend of what is around it.
- Another backend or `--block-number` is accepted while nothing has been
  changed yet. After that the block is refused before it starts, since the
  changes cannot be carried over.
- A bridge transfer still on its way when the block ends is said in its box.
  That is not a failure.

## The chain a fork makes

- Each transaction is in a block of its own, one block interval of its chain
  after the last one (a second where that is not known). `wait` adds its time
  and nothing more. Reading or estimating moves no clock.
- The receipts, blocks and logs of the fork can be read by hash and number.
  What the real chain did after the forked block is not in them.
- A transaction needs its sender's next nonce and the value it sends. With
  `--nonce`, the number given has to be that one: use
  [`sim:set-nonce`](./set-nonce.md) to change it first. Nobody is funded
  silently: use [`sim:set-balance`](./set-balance.md).
- One that gives no fee is free. One that does pays for the gas it used, and
  needs no more than that.
- One that reverts is in its block: its nonce is used and its fee paid, and
  the rest is undone.

## Notes

- Supported backends: `anvil`, `hardhat`, `tenderly`, `tenderly-multichain`, `ethereumjs`, `revm` (default), `rpc`
- The `ethereumjs` and `revm` backends run entirely in the browser — no external node needed
- `revm` executes on the Rust EVM compiled to WebAssembly: much faster opcode
  execution than `ethereumjs` on compute-heavy simulations, with identical
  semantics (state still streams lazily from the upstream RPC)
- `rpc` has the chain's own node run the simulation through
  `eth_simulateV1`, on top of the pinned block: nothing is fetched or
  executed in the browser, and the chain's own client decides every opcode
  (an L2's system contracts and precompiles included). The node keeps no
  session, so each transaction and each read sends the run so far again;
  `sim:set-*` become state overrides and `wait` a later block. It needs an
  RPC that offers `eth_simulateV1` (Geth, Nethermind and Reth implement
  it; providers differ), and one that keeps the pinned block's state (an
  archive node for an old `--block-number`). A run is limited to the
  node's maximum number of simulated blocks: each `wait`, `mine`, and each
  `sim:set-*` after a transaction opens one
- All commands inside the fork block execute against the simulated state
- Changes do not affect the real chain
- `batch (...)` inside a fork simulates an EIP-7702 batch: if the sender EOA
  has no delegation yet, the fork installs a delegation to MetaMask's
  EIP7702StatelessDeleGator (`0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B`) and
  executes all batched calls atomically in a single self-call transaction. An
  existing delegation on the EOA is reused as-is.

## Fees

On the `ethereumjs`, `revm` and `rpc` backends a transaction pays a fee only
when it gives one. `exec` and `send` with `--max-fee-per-gas` or
`--max-priority-fee-per-gas` pay what their gas used costs at the EIP-1559
price, `min(max fee, base fee + priority fee)`, against the base fee of the
forked block. A missing priority fee is 0, and a missing max fee is the base
fee plus the priority fee. A max fee below the base fee is refused, as is a
sender that cannot pay for the gas it used (nothing of the transaction is
kept). Contracts read that price with `GASPRICE`, and the block's base fee
with `BASEFEE`.

A transaction that gives no fee runs free, at a gas price of 0, so an
impersonated account needs no funds for gas. No block producer is paid (the
fork's coinbase is the zero address), and the base fee stays the forked
block's for the whole fork.

A contract reads the forked block as the chain answers it: its chain id,
number, timestamp, gas limit, `PREVRANDAO` (the block's mixHash), blob base
fee (the chain's own, e.g. Gnosis' 1 gwei minimum) and the hashes of the
blocks before it, in a call and in a transaction alike (the fork's
transactions run in the forked block; `wait` moves its number and
timestamp on). The gas limit is not a cap: a transaction may ask for more.
On `rpc` the node simulates the blocks after the forked one, so a contract
reads their number, timestamp and hashes instead.

On these three backends, `@block()` follows the fork's height and clock.
You can read a previous `wait` block by number. Simulated blocks have no
canonical hash. A height beyond the fork's head is unavailable even if the
upstream chain has already reached it.

`ethereumjs` and `revm` run the rules the chain has at the forked block
(Prague, Osaka or Amsterdam, the execution layer's name for Glamsterdam).
When `wait` takes the fork past the time the chain activates Amsterdam, they
run Amsterdam's from then on: its gas, and a log for each transfer of the
native currency. That time is read from the node (`eth_config`); a node that
has none scheduled, or does not answer, keeps the forked block's rules.

```evml
load sim

sim:fork --using revm (
  sim:set-balance @me 1e18
  send 0x000000000000000000000000000000000000dEaD --value 1 --max-priority-fee-per-gas 1e9
  sim:expect @bool(@balance(ETH @me) < 1e18 - 1)
)
```

## Cross-chain simulation

A fork is **multichain**: `switch` inside a fork block moves between one fork per chain instead of failing, and each chain keeps its own state, so switching back and forth is safe.

```evml
load sim
load bridges

sim:fork --using anvil (
  bridges:bridge 100e6 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 to base --using CCTPv2 => [$transfer]
  switch base
  sim:set-balance @me 1e18
  bridges:claim $transfer
  set $balance @get(0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913 "balanceOf(address)(uint256)" @me)
  sim:expect @bool($balance > 0)
)
```

When a transaction sends a bridge transfer, the fork finds it in its receipt, whoever sent it. `bridges:bridge` makes it arrive before the next line runs, or makes it claimable if it has to be claimed with [`bridges:claim`](../../../bridges/src/commands/claim.md) on the destination chain. With `--async true`, or sent by another command, it stays on its way: changing chain, reading or letting time pass do not deliver it. `wait for $transfer` ([wait](../../../std/src/commands/wait.md)) does. [`sim:trigger`](./trigger.md) says something else of it.

The simulation stands in for what only the real chains can give: a mocked Circle attestation drives the real `receiveMessage` mint for CCTP, a withdrawal to Ethereum is finalized as its portal does once it accepts the proof, and there is an impersonated relayer fill for Across, an impersonated endpoint calling `lzReceive` for LayerZero and a replayed deposit for the canonical bridges. What is still on its way or left to claim is reported when the block ends.

An order of [`cow:sell`](../../../cow/src/commands/sell.md) is filled in the same way before the next line runs, and with `--async true` it is open until the script fills it, or lets it expire.

On a fork of Arbitrum, `ArbSys` (`0x64`) is a stand-in: the real one is part of Arbitrum's node, not a contract that can be forked. It sends messages to Ethereum, which is what withdrawals use, and answers `arbBlockNumber`, `arbBlockHash` and `arbChainID`. Arbitrum's other built-in contracts (`ArbGasInfo`, `ArbRetryableTx`…) are not there. The `rpc` and Tenderly backends run on nodes of their own, and get no stand-in.

Some Anvil versions implement only `arbBlockNumber` at `0x64`. When the
local node rejects `arbChainID` with `PrecompileError`, `--using anvil`
automatically replays the Arbitrum leg through that same node's
`eth_simulateV1`. Each simulated block overrides the code at `0x64`,
including for calls made by token gateways. The fork retains its history
across chain switches. This leg has a 256-block replay limit and uses
synthetic receipts. Features that require mined transactions, such as
transaction tracing and same-block composition, are unavailable on it.

Each backend hosts the extra chains differently:

| Backend | How it goes multichain |
|---------|------------------------|
| `ethereumjs` | One in-memory fork per chain, created on the first `switch` |
| `revm` (default) | Same as `ethereumjs`: one in-memory (WASM) fork per chain |
| `rpc` | One run per chain, each simulated by that chain's own node |
| `tenderly` | One Virtual TestNet per chain |
| `tenderly-multichain` | A single multichain Virtual Environment holding every chain the script switches to (one dashboard, one teardown). Its networks are attached when the environment is created, so `switch` targets must be literal |
| `anvil` / `hardhat` | The single local node is re-forked on each switch, saving and restoring each chain's state (needs `dumpState`/`loadState`, which Anvil supports) |

Limitations: secondary chains fork at their latest block (`--block-number` pins only the starting chain), each fork keeps its own clock (`wait` advances the active one), and a delivered destination leg is not itself relayed onward.

## See Also

- [set-balance](set-balance.md) — set account ETH balances
- [expect](expect.md) — assert conditions
- [wait](../../../std/src/commands/wait.md) — advance time
