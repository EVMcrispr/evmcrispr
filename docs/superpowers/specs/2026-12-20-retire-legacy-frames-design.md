# Retire the pre-PROOF Frames runtime

## Decision

Remove the older EVML, TypeScript, wallet and devnet paths in one breaking
change. A legacy script must fail before its Frames block requests a
signature, creates a deployment transaction or executes a simulated call.
Never translate an owner signature into a proof or fall back to another
sender. Old mode 3 meant POST_TX. In the retained profile it means PROOF.

Dropping only the EVML syntax would leave direct signers and old actions
callable. Keeping a compatibility adapter would guess at the validator,
chain, signing format and fee policy. Remove those paths together.

## Boundaries

| Surface | Retire | Keep |
|---|---|---|
| EVML | Plain-wallet and owner dispatch, owner deployment, `@frames:account`, `new-sponsor`, manual `verify`, `post-verify`, paymaster, mempool and per-gas base fee options | Configured `frames:tx`, `default`, `batch`, smart batches, inspection, direct validator deployment, lifecycle and migration |
| Account module | `frames/frame` action, legacy simulation, owner accounts, sponsors and their contract artifacts | `frames/erc8286`, both routes, signed simulation, reference and threshold contracts with unchanged bytecode |
| viem-frames | Ethrex serializers, old transaction builders, RPC extensions, profiles, senders and wallet requests | Proof codec, signing, review, receipts, budgets, atomic flag and shared formatting |
| Wallet and terminal | Legacy type-6 signer, request model, signing UI, gallery data and legacy ABI registrations | Ordinary transaction and typed-data signing, loopback checks, generic action descriptions |
| Tooling | Five bundled legacy network aliases, launchers, sidecar configuration, obsolete suites and dependencies | Local chain 31337 fixtures, pinned EELS and Nethermind checks, general chain identity checks and historical incompatible-chain guards |

## Data flow and failure behavior

1. Require an explicit configured account and ERC-8286 gas and fee options
   before evaluating the transaction body. Reference deployment requires
   a pinned validator and initialization data. Reject removed syntax,
   including aliases, without contacting a wallet.
2. Build the review only through the existing proof-account checks. Preserve
   source lines, atomicity, chain and nonce binding, review approval,
   deployment checks and the simulation host's one-use binding.
3. Reject obsolete module action kinds and legacy wallet frame requests.
   In particular, type 6 must never be treated as an ordinary transfer by
   either transaction signing or sending. Keep the separate proof host.
4. Keep local threshold sponsorship outside the self-paid command. Leave
   Kernel, Nexus and Safe7579 on the existing ERC-4337 path. Do not enable
   any new network, public submission path or account migration.

## Verification

- Exercise removed commands, flags, wallet methods and stale actions as
  negative tests. Check for zero signing, submission and simulation effects.
- Check retained proof vectors, receipt grouping, deployment artifacts,
  account inspection, both dispatch routes, validator changes, mixed
  thresholds and the two local simulators. Rehearse migration and rollback.
- Check ordinary wallet and terminal flows after removing the devnet
  registry. Preserve tests of shared behavior with independent fixtures.
- Regenerate command metadata and documentation. Verify the public exports,
  package builds, lockfile, workspace tests and rendered references.
  Keep historical plans and pinned evidence separate from runtime support.

## Migration for script authors

Use a directly configured account, inspect its installed validators and
review a newly prepared proof request. An older wallet or owner script
cannot be replayed as a proof transaction. Public sponsorship and upgrades
of existing ERC-7579 accounts remain outside this change.
