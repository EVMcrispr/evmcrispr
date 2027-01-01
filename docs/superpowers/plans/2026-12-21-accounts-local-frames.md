# Shared local Nethermind session implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Execute reviewed `accounts:tx --via frames` payments from both hosts against the same persistent local allocation.

**Architecture:** Keep the read-only public client, trusted host and state-owning process separate. Use the existing replay fixture to qualify initial state. Commit one checked transition and receipt atomically per revision.

**Tech Stack:** Bun, TypeScript, viem, Anvil, revm, Nethermind t8n, SQLite, existing EVML module actions.

**Spec:** [Approved session design](../specs/2026-12-21-accounts-local-frames-design.md)

## Global constraints

Only loopback chain 31337, pinned cd4c64c9 with the CLI fix, disposable fixture keys and explicitly selected authority. No public calls or alternate submission. Keep ERC-4337 independent. See the design for the seven allowed authorities, caps, approval and restart behavior.

## Interfaces

JSON uses decimal strings for wei and nonce, a safe integer revision and hex addresses. All endpoints POST to the configured rpcUrl with JSON-RPC 2.0. The independent public session ID is a random 32-byte hex string. Restrict HTTP to literal 127.0.0.1, no redirects. Use Bearer token only on commit from the trusted host. No private data in public config.

```ts
type NativeConfig = {format:"native-local",rpcUrl:string,sessionId:Hex,deployment:{chainId:31337,genesisHash:Hex}}
type NativeIntent = {sessionId:Hex, account:Address, calls:{to:Address,value:string}[],maxFeeWei:string,signers?:Address[],validator?:Address}
type NativeInfo = {sessionId:Hex,genesisHash:Hex,account:Address,profile:string,revision:number,nonce:string,balance:string,owners:Address[],threshold:number,validator?:Address,validatorSigner?:Address}
type NativeReview = {intent:NativeIntent,info:NativeInfo,txHash:Hex,digest:Hex,signers:Address[],gasLimits:{execution:string,state:string}[],execution:"success"|"reverted",priorityFee:string}
type NativeContext = {format:"native-local",chainId:31337,genesisHash:Hex,sessionId:Hex,payer:Address,revision:number,txHash:Hex}
type NativeReceipt = {context:NativeContext,status:"success"|"reverted",gasUsed:string,fee:string,revision:number}
```

RPC `native_info [sessionId]` returns NativeInfo. `native_prepare [intent]` returns NativeReview. `native_commit [intent,digest]` returns NativeReceipt. `native_receipt [context]` returns NativeReceipt or null. Use exact context matching. Standard read-only eth methods come from the current revision. Never expose a method to sign arbitrary data.

### Task 1 · Qualification and request builders

Files under `modules/frames/test/integration` and `modules/frames/scripts/session/wallet.ts`. Reuse existing wallet installation and Nethermind control tests. Produce an operator-only bootstrap file for the chosen fixture by opt-in qualification. The file contains no keys.

```ts
type Seed = {profile:"kernel"|"nexus"|"plain"|"safe7579"|"protected",genesisHash:Hex,account:Address,entryPoint:Address,owners:Address[],threshold:number,validator?:Address,validatorSigner?:Address,alloc:Accounts}
function walletRequest(seed:Seed,nonce:bigint,calls:{to:Address,value:bigint}[],maxFeeWei:bigint,signers:Address[],validator?:Address): ProofFrameRequest
// The operator resolves only known disposable accounts.
function fixtureSigners(seed:Seed): ProofSigner[]
```

- [x] First assert the extracted builders match the fixture requests and reject a wrong pin. Run the new checks before implementing them.
- [x] Export the verified seed only after every relevant authority passes. Separate the operator's fixture signers from the public record. Test `expect(walletRequest(...).nonce).toBe(2n)` with a supplied nonce of 2.
- [x] Run `bun --no-env-file run qualify:nethermind:wallets` in modules/frames, check all five seeds and the stock refusal. Review and commit the fixture changes.

### Task 2 · Accounts action and public client

Files under `modules/accounts/src` and `modules/accounts/test`. Export the above protocol types, `nativeReader(config:NativeConfig):typeof Accounts`, `createNativeHost(adapter:NativeAdapter,notify?: (status:NativeStatus)=>void)`, and `recoverNative(adapter:NativeAdapter,context:NativeContext):Promise<NativeStatus>`. NativeAdapter holds config and token:string. NativeStatus carries context, state ("submitting"|"included"|"pending") and optional receipt. Host returns config, module, prepare(action,signal?) resolving NativeReview, approve(action,digest). Use module accounts kind nativeFrames.

- [x] Add EVML tests for valid payment and invalid flags. Verify `expect(bundlerCalls).toBe(0)` and refusal without configuration.
- [x] Add the explicit flag, independent session inspection, validated action and trusted single-use approval. Verify the review binds the original action and session. No token in the reader.
- [x] Run accounts unit and routing tests, including wrong session, unsupported input and 4337 regressions. Review and commit.

### Task 3 · Persistent execution

Files under `modules/frames/scripts/session`, `modules/frames/test/eels/nethermind.ts` and session tests. Consume `{ seed, evidence }` and the JSON protocol above.

- [x] Write failing tests for unknown authority, stale digest, concurrent commits, cancelled work, duplicate lookup and restart. Check `expect(reopened.revision).toBe(1)` after two identical requests.
- [x] Provide the trusted bootstrap, loopback read view, unsigned rehearsal and signed transition. Store the environment, allocation, qualification identity, receipt and updated revision in one durable transaction. Check total cost, nonce, status, tip and storage isolation. Stop on mismatch.
- [x] Check the patched client identity and chain probe. Test signed transitions including rollback and recovery via the local service. Review and commit.

### Task 4 · Host integrations

Files under `packages/cli` and `apps/evmcrispr-terminal`. Reuse existing experimental adapter configuration, approval displays and status handling. Consume Task 2 exports.

- [x] Add a failing test in each interface with a native adapter and verify `expect(workerConfig).not.toHaveProperty("token")`.
- [x] Route only accounts/nativeFrames actions through native review. Preserve existing Frames and 4337 flows. Show aggregate receipts, fee, rollback warning and session identity. Store only public recovery context.
- [x] Run host tests and builds. Exercise the packaged CLI and actual worker against Task 3. Review and commit.

### Task 5 · Acceptance and independent review

- [x] Run a CLI success then browser rollback and the opposite direction. Compare `expect(after.nonce).toBe(String(BigInt(before.nonce)+2n))`, balances and receipts. Check cancellation, concurrent approval, reload, restart, and stale input.
- [x] Update both guides and the local execution README with reproducible commands. Run type checks, Biome, validate-docs, relevant regression suites and independent code review. Resolve findings and record limitations before marking the roadmap.


## Rerunning the checks

Use [fixture playback](../../../modules/frames/test/eels/README.md#rerun-from-fixtures)
for routine tests. `test:session` and `test:session:hosts` need no .NET or
Nethermind. The first covers seven signer paths and the second exercises
the shared Kernel session and compares all other qualified profiles across
both hosts, including protected Safe7579 denials. Live qualification, fixture refresh
and operator sessions use the configured transition tool. Public submission
and public relay eligibility remain outside this work.
