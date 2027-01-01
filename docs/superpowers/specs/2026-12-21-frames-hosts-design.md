# Phase 11 · Frames in the CLI and terminal

## Goal and boundary

Run the same self-paid ERC-8286 batch from a packaged CLI and an experimental terminal with a trusted host. Start at `frames` commit `94a12550`. Keep `phase10-devnet1` separate. Preserve the existing proof profile, both dispatch routes, the EVML syntax, ordinary wallet execution and ERC-4337. The local milestone uses disposable accounts on chain 31337, a pinned local genesis and loopback RPC. No default signer, public Frames submission, public deployment pins, automatic fallback or devnet aliases.

The network milestone stays open until a separately verified deployment accepts the batch and supplies usable receipts. A local rehearsal or a fixture receipt cannot establish inclusion on that network.

## Trusted configuration and isolation

- Use one shared Frames host contract in the Frames module. Separate the cloneable deployment, account profiles, public signer identity and local RPC settings from the operator's capabilities. Validate and snapshot public fields. Check chain, genesis, fork, verifier, account runtime, validator pins, route and installed signer through the existing checks. Reject mismatches and ambiguous selections. Leave unconfigured runs unchanged.
- The CLI operator explicitly selects a trusted local adapter using an absolute file path with `--frames-host`. Loading it executes trusted code. Never discover adapters from a script, workspace, current directory, URL or shared link. For the terminal, the operator supplies a build-time adapter to the experimental app. Keep the signer outside the browser bundle. Include the adapter only in the main thread. The adapter can call an external signer with the reviewed request and must independently verify returned proofs. Provide a usable local example for each interface.
- Create a registry per configured run. The worker receives only validated public configuration for reads and unsigned simulation. The main thread owns rehearsal, approval, signing and receipt tracking. Do not send callbacks, credentials or signed transaction bytes to the worker. Prevent cross-run state leaks. Preserve experimental module gating.
- Use the existing per-chain bundler configuration in the core worker client for ERC-4337. Configure public endpoints through terminal deployment settings. Any endpoint that needs upstream credentials must sit behind an operator-provided relay. Do not build a new proxy or put secrets in browser settings. Missing configuration must never redirect an operation to another route.

## Review and execution

1. Reuse the checked action, account selection and proof review. Keep explicit EVML limits and fee caps. Derive gas and cost estimates from the local rehearsal and existing budget calculation. Identify estimates and distinguish them from the maximum fee and call values.
2. Before asking for approval, rehearse the exact unsigned request. Show the network, account, dispatch route, validator, public signer, payer, nonce, calls with values and data, atomic groups, gas, fee caps and transaction hash. Block approval on failed validation and show any predicted call reverts before approval. An unsigned preview cannot establish authorization.
3. The terminal uses its existing review gate. The CLI accepts interactive confirmation or a one-use `--approve-frame` digest of the complete public review. Preserve `--approve-user-op` exclusively for ERC-4337. Bind the review to the original action, rehearsal result and checked configuration. Refuse stale approvals, changed quotes and cancellation. Revalidate before signing and submission. No signing from simulation.
4. Use the existing host callbacks and proof verification. The local adapter handles signed bytes through a disposable local execution harness. Never forward a Frames transaction to a public RPC. Distinguish acceptance, pending, inclusion, committed, reverted, rolled-back and skipped frames. An aggregate success alone cannot establish call success.
5. On cancellation stop new signer and send requests. Retain the identity of an already accepted transaction. Only an explicit confirmed drop permits the existing bounded identical-byte retry within a live run. A timeout is pending. Recover status after reload using public transaction and network identifiers and the minimum public receipt context. Never persist proof bytes, signing capabilities, approvals, credentials or raw host errors. Recovery may query status only.

## Verification

- Negative tests cover unconfigured and untrusted hosts, changed network, account, validator, fees or calls, wrong approval type, signer refusal, invalid proof, cancellation, stale worker requests and conflicting runs. Check that CLI output, worker traffic, terminal storage and errors contain no private inputs.
- Exercise a real CLI subprocess and browser worker against local fixtures. Use a funded disposable reference account and the pinned leanSPHINCS test signer for success and atomic rollback. Verify signed bytes with the local verifier. Compare normalized frame outcomes with local execution. Keep synthetic drop, timing and reload cases explicitly labeled as transport tests.
- Test both dispatch routes, existing wallet and ERC-4337 behavior, terminal bundler selection and the packaged CLI. Check the guide examples, build, types and lint. Document local setup, trust assumptions, remaining public-network requirements and the difference between rehearsal and inclusion.
