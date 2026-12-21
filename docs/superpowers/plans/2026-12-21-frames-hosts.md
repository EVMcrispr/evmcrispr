# Local Frames hosts implementation plan

> Use Superpowers subagent-driven development with independent review. Track each step in this checklist.

**Goal** — Run one explicitly approved ERC-8286 batch through the CLI and the terminal on disposable local state.

**Architecture** — The Frames module creates a per-run read configuration for the worker and a privileged handler for the host. The interfaces share a reviewed estimate and receipt model. Local examples use an external test signer and a signed simulation harness.

**Tech stack** — TypeScript, Bun, viem, EVML workers, Vite, Playwright, Anvil and py-lean-pq.

**Spec** — [Phase 11 host design](../specs/2026-12-21-frames-hosts-design.md)

## Global Constraints

Work on `phase11-frames-hosts`, based on `frames` at `94a12550`. Follow AGENTS.md. Keep the existing root codec and both dispatch routes. Only chain 31337, a configured local genesis and loopback RPC for the new Frames hosts. No public sends, new default signers, Devnet 1 or changes to the existing custom host API. Preserve ERC-4337 and wallet behavior. Keep authority, signed bytes, credentials and raw external errors out of workers, scripts, storage and output. Use a fresh tag for configured runs. Run tests before and after each change and commit each task. Use local fixtures only.

### Task 1: Shared host contract, rehearsal and receipt status

**Files** — Add `modules/frames/src/local-host.ts` and focused helpers if needed, export them from `modules/frames/src/index.ts`, test in `modules/frames/test/unit/local-host.test.ts`. Reuse frame-action, proof-account, describe, send and viem-frames.

**Interfaces** — Export `LocalFrameConfig` (public loopback rpcUrl, pinned deployment, profiles, public signer key), `LocalFrameAdapter` (config and privileged callbacks), `localFrameReader(config)` for worker registration and `createLocalFrameHost(adapter)` returning `{ config, module, prepare, ... }`. The module is a configured Frames class. `await host.prepare(action, signal)` returns a public estimate, review and digest for display before approveReviewed. Expose read-only status recovery from public context. Document final signatures for both consumers.

- [x] Fail tests on a missing host, invalid endpoints or profiles, invalid rehearsal, cancellation, changed input, digest mismatch, missing approval and cross-run reuse. Run `cd modules/frames && bun test test/unit/local-host.test.ts`.
- [x] Snapshot an allowlist of public data. Build an uncached viem client without CCIP or redirects. Keep worker configuration free of signer paths. Validate again on the host. Route privileged work through existing proof checks and per-run module registration. Bind one prepared action to the original review. Example invariant for the host test is `expect(signer.calls).toBe(0)` after a changed nonce.
- [x] Compute `proofFrameBudget(review.request, baseFee)` and display estimates, fee caps and rehearsal results. Use the existing send machinery for post-approval revalidation, verification, accepted hashes, confirmed drops and normalized receipts. Ensure cancellation prevents new requests. Preserve atomic outcomes. Track only public receipt context, never authorize from it.
- [x] Test both dispatch routes, tampering, retry and pending recovery without resubmission. Run Frames and viem-frames unit suites and package type checks. Commit the public and privileged host separation.

### Task 2: CLI configuration and explicit approval

**Files** — Modify `packages/cli/src/commands/run.ts`, `packages/cli/src/bin.ts` and add a focused helper under `packages/cli/src/lib/`. Test under `packages/cli/test/`. Declare the Frames dependency as needed.

**Interfaces** — Consume Task 1's host and a trusted local ESM adapter factory. Expose `run --frames-host /absolute/adapter.mjs`, `--approve-frame DIGEST` and a documented read-only status lookup using the shared recovery API.

- [x] Run failing subprocess tests for path validation, a frame review without approval, a changed digest, mixed UserOperation approval, cancellation and safe output. Run `cd packages/cli && bun test test`.
- [x] Require explicit operator selection, a local absolute path and an isolated registry. Display the prepared review on stderr. Keep stdout usable for scripts. Only accept interactive yes or one matching digest per action. Call `ctx.approveReviewed(action)` on the original input. Never label Frames as UserOperations.
- [x] Surface accepted versus pending and per-frame outcomes, provide read-only recovery, scrub errors and stop on interruption. Build and verify the packaged CLI and existing tests. Commit.

### Task 3: Browser worker, approval, status and bundler integration

**Files** — Modify `apps/evmcrispr-terminal/src/runs/{worker,run-manager}.ts`, `src/workers/evml.worker.ts`, `src/config/`, the review surface and `vite.config.ts` as needed. Add terminal tests under `test/{config,runs,review}`. Reuse core worker transport and the existing action gate.

**Interfaces** — Consume the shared host per run. Use an optional operator-selected build-time adapter only on the experimental main thread. Pass a validated public snapshot directly to the dedicated worker. Use `bundlerUrls` for terminal ERC-4337 per-chain settings.

- [x] Test configured and unconfigured workers, disabled experimental builds, configuration isolation, bundler routing, approval invalidation, cancellation and recovery. Confirm failures before wiring the host.
- [x] Make worker startup register the read-only Frames class before interpreting. Keep main-thread senders bound to their own run. Rehearse before the gate. Attach the estimate and outcomes to the review UI without mutating the original action. Require the exact held review and original approval.
- [x] Show acceptance and pending distinctly, recover by read-only lookup on reload and preserve per-frame rollback information. Never auto-resume signing. Test terminal runs, config, review and wallet regressions, build with and without experimental modules and commit.

### Task 4: Local end-to-end examples and documentation

**Files** — Add a disposable harness under `modules/frames/test/examples/`, CLI and Playwright coverage in the existing test trees, update `apps/evmcrispr-website/src/content/docs/guides/frame-transactions.md` and relevant package help.

**Interfaces** — Use the adapter entry points from Tasks 1–3. Reuse `modules/frames/test/eels/signer.ts` and the signed local simulator from `test/examples/lean-sphincs.ts`. Use the original local py-lean-pq 0.23.0b3 fixture.

- [x] Demonstrate the missing end-to-end path with a failing packaged CLI and browser scenario. Set up isolated loopback fixtures, public test identities, a disposable funded account and external signing outside the worker. Keep the harness test-only.
- [x] Run an approved successful batch and a reverting atomic batch, prove the signature locally and compare frame outcomes with local execution. Check refusal, cancellation, changed review, retry after confirmed drop and read-only recovery. Label transport fixtures and simulated outcomes explicitly.
- [x] Document setup, trust boundary, both interfaces, review, recovery, local verification and the remaining verified-network milestone. Run the linked examples and docs validation. Commit.
