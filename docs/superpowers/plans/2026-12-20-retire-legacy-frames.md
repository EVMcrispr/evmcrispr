# Retire legacy Frames implementation plan

> Use Superpowers subagent-driven development and test-driven development. Mark each task complete after review.

**Goal** — Run Frames scripts only through a configured ERC-8286 proof account. Remove old runtime, signer, client APIs, contracts and network tooling.

**Architecture** — Narrow the existing EVML module first. Drop legacy wallet and network integrations and their underlying viem exports once the module no longer consumes them. Retire the separate devnet simulator rules while keeping both proof engines.

**Tech stack** — Bun, TypeScript, viem, Solidity 0.8.28, EthereumJS, Rust and revm WASM.

**Spec** — [Approved removal boundary](../specs/2026-12-20-retire-legacy-frames-design.md)

## Global Constraints

Keep every proof fixture, reference code hash, proof host check, ERC-4337 path and local sponsorship boundary. No broadcast, live keys, new network or deployment defaults. Preserve ordinary wallet operations and generic chain identity protections. Read AGENTS.md. Keep generated metadata synchronized. Use red then green regression tests, retire only legacy coverage and preserve tests of shared behavior. Change manifests in each task with a minimal Bun lockfile update. Do not edit historical plans. Work on retire-legacy-frames.

## Task 1. ERC-8286 as the only EVML Frames runtime

Files in modules/frames include src/commands, helpers, actions.ts, index.ts, frame-action.ts, layout.ts, marks.ts, addresses.ts, send.ts, describe.ts, simulate, contracts, scripts, test, README and package.json. Also update modules/sim/test/integration/commands/fork-frame.test.ts, modules/sim/src/commands/fork.md and the old ABI imports in apps/evmcrispr-terminal/src/wallet/test-wallet/wallet.ts as needed. Keep src/chains.ts and network declarations for Task 2. Task 2 also owns the standalone viem library and removal of the dev-wallet signer and scripts. Task 3 owns SDK and simulator internals.

- [x] In modules/frames/test/unit use the interpreter fixtures to expect old syntax, missing profiles and owner deployment to reject without effects. For example, assert `await expect(run("load frames\\nframes:tx --gas 100000 ( send @me --value 1 )")).rejects.toThrow()` with the actual fixture helper. Cover old commands, aliases, flags, action lookup and missing account. Run the tests and record the failing assertions.
- [x] Remove unconfigured fallback, legacy owner helper, deploy, sponsor, verify, post-verify, obsolete flags, old frame action, send, simulation, artifacts, tests and exports. Keep `actions = { erc8286: proofAction }` and `withFrameAccounts(host)`. No fabricated old action should execute. Require explicit account, gas, fee caps and configured profile before evaluating the body. Preserve default frames, smart batches, errors for duplicate/unsafe inputs, strict call validation, source lines, migration and threshold APIs. Retain all supported TS types for proof consumers.
- [x] Remove only legacy Solidity builds and obsolete dependencies. Rebuild with `bun run build:contracts` from modules/frames. Compare the retained generated artifacts with the original. Remove old frame ABIs from the terminal test-wallet adapter. Update command docs, the simulation guide and related active references. Preserve local EELS/Nethermind and simulation tests. Keep ordinary simulator and shared command behavior covered.
- [x] Regenerate types, docs and module registry. Run `bun test --timeout 40000 ./modules/frames/test/unit` and check module types. Commit scoped changes.

## Task 2. Remove legacy signing, networks, client APIs and tooling

Files in packages/viem-frames, packages/dev-wallet, apps/evmcrispr-terminal, scripts/frame-devnet*.ts, scripts/test/frame-devnet-config.test.ts, modules/frames/src/chains.ts, package manifests, lockfile, remaining active docs and generated registration. Task 1 removed old EVML commands and contracts. Keep proof bytecode and simulator internals untouched.

- [x] Add failing tests for legacy transaction shapes on both eth_signTransaction and eth_sendTransaction before confirmation, RPC forwarding or signing. Include numeric and hex type 6, frame-shaped requests missing or disguising the type and ordinary transaction controls. Check the removal of legacy aliases and public exports such as `expect("withFrames" in api).toBe(false)`. Run tests and record failures.
- [x] Remove the old dev-wallet signer, request types, UI, gallery data, live devnet tests, associated ABI/dependency plumbing and stale documentation. Explicitly refuse old requests before ordinary signing. Continue to sign ordinary supported transactions and generic typed data. Preserve loopback-only constraints and ordinary chain switching tests using independent fixtures.
- [x] Delete legacy alias registration, devnet launchers, sidecar config, CLI scripts and dependencies. Keep generic shared chain handling. Update scripts and terminal tests for the changed network inventory. Remove ethrex, wallet, sidecar and old transaction exports, types, sources, tests and README instructions from viem-frames. Keep `printable`, proof APIs, historical deployment denials, proof vectors, receipt grouping and atomic flag 0x04 independent of old builders. Remove @forshtat/hegota-support throughout the workspace. Do not delete operational proof checks.
- [x] Run `bun test --timeout 40000 ./packages/dev-wallet/test/unit ./packages/viem-frames/test/unit ./scripts/test ./apps/evmcrispr-terminal/test/wallet`, check affected builds and types, refresh the lockfile and registrations and commit.

## Task 3. Remove obsolete simulator schedules

Files in packages/sdk/src/utils/defineAction.ts, modules/sim/src/lib, modules/sim/rust/src, modules/sim/src/lib/revm/pkg and related tests. Task 1 and 2 removed all supported producers of pre-PROOF frames. Keep normal EVM simulation with no schedule and the proof schedule used by simulateProofFrameTransaction on both engines.

- [x] Add a red regression for stale JS callers passing `schedule: "hegota"` to both engines. Reject it instead of running with default pricing. Verify the failure on the old implementation.
- [x] Narrow the SDK to `schedule?: "proof"`. Remove the ethrex schedule and obsolete schedule branches from EthereumJS and revm including Rust, preserving normal calls, proof pricing, refund and rollback accounting. Do not break the general module-action or trace API. Preserve relevant tests under proof and ordinary dispatch. Update explanatory comments.
- [x] Run `cargo test --locked --manifest-path modules/sim/rust/Cargo.toml`, `bun scripts/build-wasm.ts`, `bun scripts/build-wasm.ts --check` and focused simulator tests. Commit updated source, tests and WASM together. Controller verifies both proof backends, integration examples, workspace tests, documentation and clean builds.
