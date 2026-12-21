# Phase 12.4 · Native wallet payments in a shared local session

## User experience

A CLI payment and the next terminal payment use the same local wallet state.
The operator starts a persistent session for a verified fixture and connects
both experimental hosts to it. An EVML script can select a wallet and route.
Only the operator can select the session, client build and signing service.

```evml
load accounts
set $account 0x1111111111111111111111111111111111111111
print @accounts:inspect($account)
accounts:tx $account --via frames --max-fee 10000000000000000 (
  send 0x000000000000000000000000000000000000beef --value 7
  send 0x000000000000000000000000000000000000dead --value 12
)
```

Replace the example address with the configured single-signer account. Show **Local Frames**
and a short session identifier throughout review, execution and recovery.
After success, both hosts see the same receipt, new balances and next native
nonce. The Anvil deployment used to initialize the session remains unchanged.
A session runs Nethermind state transitions locally. It provides no public
submission, block production or mempool evidence.

## Verified deployments

Start with the exact [replayed profiles](../../../modules/frames/test/eels/README.md#native-wallet-replay)
on chain 31337. The operator creates a fresh session from an installed fixture.
A session can be used repeatedly. Switching fixtures requires a different
session identity, even when the wallet address or chain ID repeats.

| Deployment | Authority | Signed payment body |
| --- | --- | --- |
| Kernel 0.3.1 | Current ECDSA root | One reverting Kernel batch self-call |
| Nexus 1.2.0 without hooks | Installed K1 owner | Atomic SENDER group |
| Plain Safe 1.5.0 | Two current owners out of three | Atomic SENDER group |
| Safe 1.5.0 with Safe7579 1.0.0 | Two of three owners or explicit installed K1 | Atomic SENDER group |
| Protected Safe7579 | Same two alternatives | One Safe7579 batch self-call through the pinned guards and hook |

Pin the local genesis, initial allocation digest, fixture revision, wallet,
proxy, implementation or singleton, module code and installation, authority,
threshold and applicable guard, hook and policy configuration. Derive these
from actual installed state and compare with trusted fixture expectations.
Check both Nexus roles and the Kernel selector. Refuse unrecognized controls,
unexpected hooks, SafeL2, 1-of-1 Safe and other untested combinations. Never
infer eligibility from a family name, address, chain ID or ERC-4337 result.

Use Nethermind `cd4c64c9` with the [chain-ID CLI fix](../../../modules/frames/test/eels/t8n-chain-id.patch).
Probe EVM CHAINID at startup. The stock tool returns 1 and must fail closed.
Run a signed payment, receiver rollback, unauthorized signer and duplicate
against disposable copies of the initial state for each enabled authority.
Verify receipts, actual fees, nonce and EntryPoint isolation. For protected
Safe also require policy and hook controls. Use only disposable test signers
during qualification. Discard these transitions. Persist the evidence with
the initial state and invalidate it on any incompatible configuration change.

Keep `@accounts:inspect`'s top-level `verified` scoped to ERC-4337. Report
local Frames eligibility under `migration`, with the session ID, revision,
tested authority, native nonce, balance and exact blockers. Verify the active
Safe singleton independently of the original Safe ERC-4337 profile.
Ordinary inspection keeps its current behavior outside the configured host.

## Command and review

Extend [accounts:tx](../../../modules/accounts/src/commands/tx.ts) to accept
the literal `frames` alongside existing numeric `4337`. Require exactly one
route. Dispatch before any bundler, UserOperation builder or wallet prompt.
Keep the existing 4337 path explicit. Never retry through another route.

- Accept one to eight ordered positive ETH payments with empty calldata.
  Reject zero and self recipients. Preserve the wallet sender and flatten
  ordinary same-wallet batches into one atomic payment group. Reject
  arbitrary execution, deployment, smart batches, nested transactions,
  event captures and per-call gas overrides.
- Require a positive total `--max-fee` in wei, at most 0.01 ETH. Use the
  replayed gas limits, 1 wei base fee and 1 wei priority fee per gas. Check
  funding for value and the cap. Refuse ERC-4337 quotes, signatures and
  sign-only options. Require two distinct current owners via `--signers` for
  Safe owner mode. Use `--validator` for the installed Safe7579 K1 path.
  Reject inconsistent or ambiguous selection. Collect the required proofs
  for the selected authority in the local signer, never through an ERC-4337
  signature exchange.
- Extract shared request builders from the fixtures. Keep test imports,
  client processes, filesystem state and signing capabilities out of the
  worker. Independently validate the action in the trusted host and session.
  Preserve existing ERC-8286 and Devnet 0 host behavior.
- Rehearse the unsigned batch against the current session revision. Show
  wallet, signers, route, payments, nonce, digest, gas limits, fee cap and
  predicted outcome. Block failed verification. Clearly warn about predicted
  rollback and its fee. Simulation alone never signs or advances state.
- Bind one explicit host approval to the exact request, session, revision,
  deployment evidence and preview. Recheck before signing and again before
  committing. Reject changed state or terms and require fresh review. Verify
  each proof locally. No general-purpose signing or raw forwarding endpoint.

## One state owner

Use a single local operator process around the [transition runner](../../../modules/frames/test/eels/nethermind.ts).
CLI and terminal use the same versioned adapter protocol. Restrict its
transport to the pinned loopback endpoint with explicit operator authorization
for mutations. Reject unexpected browser origins, redirects and mismatched
session identities. Keep signing keys outside the browser. The worker gets
only public configuration and read access. EVML, shared spaces and URLs
cannot change the adapter or receive its credentials.

Store the current allocation, transition environment, monotonic revision,
session identity and receipt history together. Seed predeploys once. Each
new transition consumes the last committed output. Serve wallet reads,
review and simulation from that same revision, using a disposable read-only
view for contract calls. Never silently read the bootstrap Anvil state.
Unsupported reads fail explicitly. The existing ERC-4337 route stays on its
own configured backend and cannot spend the session balance.

Serialize commits across hosts. Under an exclusive session lock, compare the
reviewed revision, run the signed bytes in a temporary state and validate the
transaction ID, receipt, fee, nonce and resulting allocation. Atomically
persist the new state and receipt before acknowledging. On a client mismatch
or invalid output, stop the session for diagnosis. Never substitute simulated
results. Protect against a second writer and partial writes across restart.

| Client result | Persistent effect |
| --- | --- |
| Rejected or cancelled before dispatch | No state change or charge |
| Included success | Commit the client allocation, fee, nonce and receipt |
| Included rollback | Commit the client allocation including fee and nonce. The failed batch transfers no value. |
| Lost acknowledgement | Look up the original operation before considering any retry |

Show the aggregate client status, hash, gas and charged fee. Label modeled
per-call outcomes separately. Do not invent individual client receipts.
Persist only public recovery context in the hosts. Scope lookup to the
session, wallet and transaction identity. A committed duplicate returns its
stored result without a second transition. Allow one identical-byte retry
within the live run only on a confirmed pre-dispatch drop with unchanged
state. Bind recovery to the reviewed revision and hash.
Cancellation stops new work. After dispatch, recover by read-only
lookup. Never persist approved capabilities, proof bytes or private keys
in browser storage or receipt history.

## Acceptance

1. Reproduce the seven signer paths with the configured client. Refuse
   stock CHAINID, wrong deployment, altered authority, changed protections,
   insufficient funds and malformed route options before user signing.
2. Run the packaged CLI and experimental browser terminal against one
   session. Pay 7 + 12 wei in one host, observe the updated balance and
   nonce in the other, then reverse direction. Include receiver rollback,
   protected denial, fee accounting and unchanged EntryPoint state.
3. Race two approvals of the same revision. Only one may advance it. Check
   cancellation, drop, retry, lost acknowledgement, service restart and
   browser reload. Recover the same receipt without signing again. Verify
   no writes to the original Anvil deployment and no worker secrets.
4. Retest explicit ERC-4337, existing Frames hosts, inspection, CLI and
   terminal builds. Update guides and the Phase 12 checklist. Obtain
   independent review of deployment checks, session persistence and host
   behavior before calling the local route complete.
