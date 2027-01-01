# Phase 11.5 · Devnet 0 format in both local hosts

## Scope and evidence

Extend the [Phase 11 host design](2026-12-21-frames-hosts-design.md) on
`phase11-devnet0` from `c7deec10`. The operator selected local execution
only. Exercise the packaged CLI and experimental browser terminal with
a real Devnet 0 leanSPHINCS envelope, a disposable self-paid ERC-8286
account and a loopback execution fixture. Label every run as simulated.
The separate captured transaction in block 50,341 is public evidence for
the previous example only. Decode and verify it offline. Make no public
RPC calls, load no faucet keys and submit nothing to a public chain.
Keep the roadmap's public checks deferred.

## One shared adapter

Keep the existing chain 31337 adapter and checks intact. Add a distinct,
explicit Devnet 0 fixture option in the Frames module. Shared host
selection supplies the module, review, approval and recovery functions
to the CLI and terminal. Use the existing absolute trusted adapter path
and the experimental terminal's operator build setting. EVML, shared
documents and URLs cannot choose an adapter. Preserve ordinary wallets,
ERC-4337 and the unconfigured path.

Use chain 705632405 for the format and the disposable Anvil node's
actual, independently pinned local genesis. Reject public genesis,
non-loopback endpoints, redirects and changed network pins. The fixture
uses local finalization and verification. Keep the public signer's
network checks intact. Build the route 0 reference profile from a
36-byte test public key and verify the account, validator, helpers,
installed signer, route, balance and nonce. Limit this fixture to
self-paid direct SENDER batches. Reject unsupported modes and account
changes before signing.

The worker sees only validated public configuration. Keep signing,
proof verification, execution, retry and status lookup in the host.
Use disposable test keys outside the browser. Pass no proof bytes,
callbacks or credentials to a worker or persistent browser storage.

## Review and execution

Interpret the existing `frames:tx` command with an atomic batch. Bind
the exact action, network, signer, nonce, calls, fees, limits and
unsigned rehearsal to a single-use approval digest. Display the Devnet 0
signing hash and predicted outcomes including a visible rollback warning.
A transaction ID exists only after proof finalization.

Recheck the approval and state before signing and dispatch. Verify the
leanSPHINCS proof against the reviewed request. Use a fresh local revm
fork, the Devnet 0 validator and its stack-based HASCLAIM convention,
the reviewed digest and Devnet 0 gas accounting. Verify account approval
and compare signed execution with the preview. Exercise actual contract
calls and atomic checkpoints. Keep the existing draft's proof and
opcode rules isolated. No public raw-transaction transport is added.

## Recovery and failure behavior

Save a minimal public lookup context before local submission. Validate
network, account and transaction identity and decode individual outcomes.
Show submission, acceptance, pending and simulated inclusion separately.
Stop new signatures and dispatches on cancellation. A lost acknowledgement
or missing receipt stays uncertain. Allow one retry of identical bytes
only after a controlled, confirmed fixture drop. Recheck state first.
CLI status and browser reload are read-only and require no new approval.
Reject malformed, cross-profile or conflicting receipt context.

## Acceptance checks

- Use the actual packaged CLI and browser worker on disposable fixtures.
  For both, confirm that a successful group credits 7 + 12 wei. A second
  call to an unknown account method must revert, roll back the first
  transfer and leave the recipient unchanged. Compare nonce, charged fee
  and all frame outcomes with local execution.
- Test cancellation, lost acknowledgement, confirmed-drop retry, and
  status after process restart or page reload. Count signatures and
  dispatches. Distinguish synthetic transport tests from chain evidence.
- Reject wrong network or code, stale approvals, changed calls or quotes,
  mismatched keys and proofs, and unsafe recovery. Check worker and
  storage isolation. Verify the checked-in public proof, transaction ID
  and receipt independently without a network connection.
- Recheck local draft hosts and relevant wallet and ERC-4337 tests,
  builds, types, lint and guide examples. Document reproducible commands,
  what was simulated and the remaining public-network milestone.
