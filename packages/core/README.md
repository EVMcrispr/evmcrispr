# @evmcrispr/core

[![](https://img.shields.io/npm/v/@evmcrispr/core.svg?logo=npm)](https://www.npmjs.com/package/@evmcrispr/core)

**_EVMcrispr is still in active development and its API might change until it reaches 1.0._**

EVMcrispr parses and runs **EVML** scripts — a DSL for encoding batches of on-chain actions (contract calls, DAO operations, token transfers, deployments) that can be simulated on a fork and then executed with any viem wallet.

## Quick start

```sh
bun add @evmcrispr/core viem
```

```ts
import { evml } from "@evmcrispr/core";

const script = evml`
  exec ${tokenAddress} transfer(address,uint256) ${recipient} 100e18
`;

const actions = await script.interpret();  // dry run: resolve Action[]
await script.execute(walletClient);        // sign & send with a viem WalletClient
```

A read after an action sees what that action leaves: it is answered by a
private fork, started only when something reads. That needs the `sim` module
registered, and an earlier action that fails stops the run at the read.

Calling `interpret()` without an action callback collects actions. Built-in
modules can still make RPC reads, fetch metadata and request quotes. They
refuse HTTP writes through `@fetch`, IPFS uploads, explorer submissions and
Safe queue writes. A contract's CoW order is prepared locally. Its
pre-signature alone cannot place the order.

Passing `onAction` to `interpret` enables execution, including off-chain
writes, even if the callback only logs actions. Use `simulate()` to exercise
a script on a fork. Module authors should check `module.context.dryRun` and
`interpreters.simulation` before writing to a service. Inside a batch the
local action callback can be absent even during execution.

The `evml` tag quotes and escapes interpolated strings, except for addresses and hex strings, which it inserts as literals. Use `text("0x01")` from `@evmcrispr/sdk` to keep hexadecimal text as text, or `bytes(payload)` to keep a 20-byte payload distinct from an address. Arrays become `[a b c]`, and nested `evml` fragments compose. Use `evml.raw("...")` to splice source verbatim.

Use `bigint` for integers outside JavaScript’s safe range. An unscaled `Num` keeps its exact value, using an `@std:num` calculation if the displayed decimal would lose digits. For a scaled `Num`, pass `amount.toScaledBigInt()` for base units or `amount.scale(1n)` for the unscaled value.

## Modules

Language modules ship as separate packages and are registered with `use()` — registration makes `load <name>` work inside scripts; `std` is always available:

```ts
import { evml } from "@evmcrispr/core";
import aragonos from "@evmcrispr/module-aragonos";

evml.use(aragonos); // eager

// or lazy, keeping code-splitting in bundled apps:
evml.use({ name: "aragonos", load: () => import("@evmcrispr/module-aragonos") });

const script = evml`
  load aragonos
  connect mydao (
    exec token-manager mint ${recipient} 100e18
  )
`;
```

## Configuration

Environment config lives on the tag; `with()` returns a derived tag that shares the module registry:

```ts
const gnosisEvml = evml.with({
  account: "0x...",                       // connected account (@me)
  sender: "0x...",                        // optional acting account (@sender)
  chainId: 100,                           // initial chain (default mainnet)
  transports: { 100: http("https://rpc.gnosischain.com") },
  onLog: (message) => console.log(message),
});

await gnosisEvml`print @token(WETH)`.interpret();
```

Per-run options go on the method instead:

```ts
await script.execute(walletClient, {
  signal: abortController.signal,
  maximizeGasLimit: true,
  handlers: { batched: mySafeBatchHandler }, // override any action type
});
```

For a wallet batch, the default handler checks the wallet's submission ID,
chain and receipts before continuing. Multiple transactions require explicit
confirmation of atomic execution. A partial failure stops the script, even
when the script expects a revert. Check the wallet before retrying.

A confirmed batch with several transactions returns `transactionHashes` in
wallet order. In the script, `-*>` captures all hashes and `->` captures
the last. When using a worker, return structured-cloneable data from custom
handlers. A result that cannot be sent back to the worker stops the run.

## Simulation

With `@evmcrispr/module-sim` registered, `simulate()` runs the script in a simulation (`anvil`, `hardhat`, `tenderly` or the in-process `ethereumjs` backend) and never throws on script failure:

```ts
import sim from "@evmcrispr/module-sim";
evml.use(sim);

const { success, logs, error } = await script.simulate({ blockNumber: 21000000 });
```

## Editor tooling

`evml.workspace()` returns a long-lived `EvmlWorkspace` with the LSP-style surface: `getCompletions`, `getHoverInfo`, `getSignatureHelp`, `getDiagnostics`, `getDocumentSymbols` and `prewarm`. Prewarm is incremental: it checkpoints per command and only re-resolves from the first edited command on each keystroke.

```ts
const workspace = evml.with({ transports }).workspace();
await workspace.prewarm(source);
const hover = await workspace.getHoverInfo(source, { line: 2, col: 10 });
```

## Low-level access

`Interpreter` is the underlying runtime (`new Interpreter(evml.registry, config)`), exposing `interpret`, `interpretNode`, `bindingsManager` and module accessors — useful for tests and advanced embedding. `parseScript(source)` returns the raw AST.

An interpreter runs one script at a time. Set any shared bindings before
the first run. Each subsequent run starts with those bindings and the
host's starting chain, account and sender. You can change the chain,
account or sender between runs. Inspect script variables and outcomes
before starting the next script.

When a host returns a reverted receipt, execution stops unless the script
captures the revert. A host can leave receipt collection to the interpreter
by returning a bare transaction hash, returning a single hash in a receipt
without a status, or calling `report.sent(hash)`. For batches with multiple transaction
hashes, the last receipt alone cannot confirm the batch.
Use `status: "queued"` for a proposal awaiting execution. If a host
supplies a receipt status, the interpreter accepts `success`, `reverted`,
or the corresponding RPC values. An unknown status, a malformed hash, or
logs identifying a different transaction stop the run before the next request.

## Other examples

- [Commons Upgrade script](https://github.com/CommonsSwarm/commons-upgrade)

## Contributing

We welcome community contributions!

Please check out our open [Issues](https://github.com/EVMcrispr/evmcrispr/issues) to get started.
