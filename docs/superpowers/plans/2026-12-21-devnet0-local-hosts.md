# Devnet 0 local hosts implementation plan

> **For agentic workers:** Use superpowers:subagent-driven-development or superpowers:executing-plans. Track each checkbox.

**Goal** — Run the same signed local Devnet 0 batch in the packaged CLI and experimental browser terminal.

**Architecture** — Keep the existing draft host isolated. Select a distinct loopback fixture in the operator adapter and share the new host across the interfaces. Reuse the Devnet 0 codec and revm executor.

**Tech stack** — Bun, TypeScript, viem, Anvil, revm, py-lean-pq and Playwright.

**Spec** — [Approved design](../specs/2026-12-21-devnet0-local-hosts-design.md)

## Global constraints

Local execution only. No public RPC calls, public dispatch, faucet keys or public genesis. Use disposable keys on loopback chain 705632405. Run commands from the repository root with Anvil on PATH and EELS_PYTHON pointing to the existing test interpreter. Preserve chain 31337, experimental gating and ordinary wallet and ERC-4337 behavior.

### Task 1 · Simulate the frozen envelope

Files in `modules/frames/src/simulate` include `proof.ts` and `proof-opcodes.ts`. Test with `modules/frames/test/integration/devnet0-validator.test.ts`.

- [x] Extend the deployed-account test for a signed route 0 batch and bad proof. Check `expect(result.authorization).toBe("verified")` and the 19 wei recipient delta.
- [x] Run `bun test modules/frames/test/integration/devnet0-validator.test.ts` and observe missing Devnet 0 execution.
- [x] Expose `simulateDevnet0Transaction(review: Devnet0Review, sim: ModuleActionSimCtx, options?: ProofSimulationOptions)` returning the same settlement and frame fields as the draft simulator. Check original review, proof, validator code, stack claim, TXPARAM digest and approval evidence. Use `devnet0Budget(review.request, sim.baseFee)` and the shared atomic checkpoint loop.
- [x] Rerun the test and draft proof tests. Commit the simulator changes.

### Task 2 · Bind public reads and descriptions

Files in `modules/frames/src` include `devnet0-fixture.ts`, `commands/tx.ts`, `describe.ts` and `index.ts`. Test in `modules/frames/test/integration/devnet0-fixture.test.ts`.

- [x] Test `expect(() => snapshotDevnet0Fixture({...config, rpcUrl:"https://example.org"})).toThrow()` and reject public genesis, wrong nonce, mismatched code or signer. Interpret the real EVML command on a local deployment.
- [x] Run `bun test modules/frames/test/integration/devnet0-fixture.test.ts` and confirm no fixture reader.
- [x] Define `Devnet0FixtureConfig = {format:"devnet0-local",rpcUrl:string,publicKey:Hex,deployment:{chainId:705632405n,genesisHash:Hex}}`. Export `snapshotDevnet0Fixture(config)`, `devnet0FixtureReader(config): typeof Frames`, `checkDevnet0Action(config,action,signal?): Promise<ProofActionData>` and `fixtureReview(data: ProofActionData): Devnet0Review`. Rebuild all pins. Allow direct route 0 SENDER only. Derive the description from the signing hash and calls without predicting a transaction ID.
- [x] Run the integration and standard account tests. Commit reader and tests.

### Task 3 · Share approvals, execution and recovery

Create `modules/frames/src/fixture-host.ts` and `modules/frames/test/unit/fixture-host.test.ts`. Export selectors in `modules/frames/src/index.ts`.

- [x] Assert malformed status and stale approval fail, a timeout is pending and `expect(new Set(dispatched).size).toBe(1)` after a confirmed-drop retry.
- [x] Run `bun test modules/frames/test/unit/fixture-host.test.ts` and confirm missing selectors.
- [x] Implement `createFrameHost(adapter, notify?)`, `frameReader(config)` and `recoverFrame(adapter, context)`. Dispatch by validated config. Devnet adapter supplies config, signer, openFork, send, wait and maxRetries. Recheck the approved estimate before signing, finalize via `finalizeDevnet0Transaction(review,[concatHex([publicKey, signature])])`, verify and rerun signed preflight. Record public context before dispatch, decode receipts, allow at most one explicit confirmed drop and guard cancellation. Never persist proof bytes.
- [x] Rerun unit tests and the local fixture. Commit host and tests.

### Task 4 · Exercise both entry points and verify evidence

Use `packages/cli/src/{commands/run,lib/frames}.ts`, `apps/evmcrispr-terminal/src/{app/boot,workers/worker-tag,runs/worker,runs/frames,runs/run-manager,config/frames-operator}.ts`, the respective existing CLI and Playwright Frames tests and `modules/frames/test/examples/hosts`.

- [x] Run each interface test with a Devnet 0 fixture and confirm rejection by the old local-only adapter. Expect `["committed","committed","rolled-back","reverted"]` for the failing group.
- [x] Resolve the configured local chain via `Number(host.config.deployment.chainId)`. Use the shared host selectors and union types. Label simulated receipts, test lost acknowledgements and reload, compare signature counts and actual recipient balances.
- [x] Build and run `bun run example:cli` and `bun run example:terminal` from modules/frames plus their Devnet 0 variants. Verify the earlier receipt with `verifyDevnet0Signatures(parseDevnet0Transaction(batchTx), verify)` offline. Confirm block 50341 and gas 397344.
- [x] Update `apps/evmcrispr-website/src/content/docs/guides/frame-transactions.md` and the external roadmap. Run regression tests, package builds, type checks, lint, `bun run validate-docs` and `git diff --check`. Review both scope and correctness independently. Commit the interface work and documentation.

## Verification record

Both profiles passed the five scenarios through the packaged CLI and
through the built terminal in Chromium. The Devnet 0 cases used a local
genesis and the real signature format. Anvil provided account state and
revm ran the signed frames. A drop was a controlled transport event.
The offline example verified the two recorded public receipts. No new
public transaction was sent.

The simulator suite used a disposable chain 100 Anvil node with the
cached WXDAI runtime from Gnosis block 49,893,000. This covered the
local simulator behavior without fetching public chain state. Public
verification through the packaged interfaces remains deferred.
