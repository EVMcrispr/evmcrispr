# Fixes in the release pass

[Handoff](README.md) · [Plan](plan.md) · [Open mutation results](mutations.md)

This inventory covers the session changes from `00c31726e` through `c16355bc3`. Each row groups related defects. Multiple tests can exercise one issue, and one shared change can fix several commands. The commit for each section includes its regression tests. Use `git show <commit> -- <path>` to inspect a change in isolation.

## Values and execution · adfffad3d

| Area | Failure addressed and expected behavior |
| --- | --- |
| Template interpolation | Tiny or recurring fractions lost precision. Unscaled `Num` values round-trip exactly. Choose `toScaledBigInt()` or `scale(1n)` explicitly for a scaled amount. Typed text and bytes retain their kind, even at address length. |
| Numbers | Decimal whitespace, malformed fractions, overflow and underflow of intermediate values, and halfway rounding could change a result. Conversion now preserves the ratio through rounding. Quoted and calculated fractions get checked before truncation for fields that require it. |
| ABI input | Packed booleans accepted values such as 2. Invalid hex, half bytes, ambiguous overloads and out-of-range transaction values now fail. Scalar and array booleans follow the same rule. |
| ABI output | Decoding preserves signed integers, hex-like strings, nested bytes and escaped text. Uppercase selector digits work. Struct reads, explicit word zero, overloaded events, and error captures respect the declared ABI and action chain. |
| Expressions and helpers | Comparisons handle operator-like text. Byte indexing rejects broken pairs, 256-bit complement preserves leading zeros, descending sorts preserve ties and tiny comparator signs, and integer square root rounds down. ENS coin types must be nonnegative integers. |
| HTTP JSON | Large integers, tiny finite decimals and exponent values survive nested extraction and formatting. Repeating fractions, duplicate keys, surplus values and bad paths fail explicitly. Root arrays, negative and chained indices and wildcards agree with completions. |
| Smart execution | Validate return indices, fixed-size recipient and loop bounds, and tolerance applicability, signedness and precision for both fixed and live values. Refused cross-chain calls roll back partial plans. Resolve the token once across recipients and snapshot live options before approvals. |
| Assertions | An empty core address could let a false check pass. Verify code for supported standalone checks and regular batches. Read-only standalone assertions keep the sender nonce unchanged on forks. |
| Scope | Global updates, shadowed locals, checkpoints, refused commands and destructured config assignments now affect only their intended bindings. Validate all targets before changing any. JavaScript prototype names no longer act as implicit commands, options or arguments. |
| Run lifecycle | Reused interpreters restore host settings and bindings without carrying script variables or a stale read window into a new run. Overlapping runs stop. Captured reverts still advance the minimum readable block. |
| Chains | Shorthand reads and captures use chain-specific ABIs. Chain preparation follows reassignment, aliases and scaled IDs such as `1e2`. Reject imprecise IDs and unknown clients. Simulation wrapping distinguishes commands from comments. |
| Editing | Fix stale loaded schemas, removed imports and alias collisions. Keep private helpers and live markers intact on rename. Preserve incomplete imports and avoid changing dispatch through auto-import. Signature help follows the cursor. Hover follows scoped chains, current token lists and literal types. |
| Preview and dry runs | Block HTTP writes, pins, explorer submissions and Safe queue changes during preparation where those operations would have side effects. Keep configured credentials out of preview evaluation. Simulated small IPFS files can be read locally. Check returned CIDs, service errors and cancellation. The IPFS integration fixture now uses a mock. |
| Signing | Plain text, including hex-looking text and the Semaphore identity message, reaches `personal_sign` as UTF-8 bytes. Signing, verification and review reject lossy JSON numbers. Use quoted integers outside the safe JavaScript range. |
| Wallet requests | Check sender, chain, target, operation, fees, nonce and value before prompting. Keep explicit zero gas. Reject unsupported per-call settings. Respect a declined chain switch. Cancellation stops callbacks, retries, waits and pending work. Long waits use bounded timers. |
| Outcomes | Check transaction hashes, receipt identity, raw RPC status and logs. A revert stops later sends unless explicitly captured. Hash-only replies can supply their fetched receipt to captures. Same-call fee bumps follow the mined hash. Cancellation and changed replacements stop the script. |
| Batch execution | Check submission identity, chain, atomicity, receipt completeness and duplicates. Partial execution cannot masquerade as a caught revert. Preserve ordered hashes for `-*>` and the last hash for `->`. Observing another signer now checks value, deduplicates results and retries failed block reads. |
| Workers | Preserve sender and replacement status. A result that cannot cross the worker boundary stops execution. Cancellation, stale worker errors and progress-listener failures no longer leave the run active or trigger another prompt. |

## Signing review and terminal · 47a313df3 with core changes in adfffad3d

- Review includes every wallet call, batch sender and network. Matching handles uppercase hex and nested Safe calls. Keep the original calldata available. Native transaction value follows the project's wei convention.
- Clear-signing descriptions keep same-named fields in separate groups distinct. Array pairs, negative indices and slices get bounds checks. Malformed descriptors or missing registry data fall back to available details.
- Show invisible characters and leading byte order marks without rewriting the signed payload. Preserve exact integers and highlight unlimited approvals and permits.
- Closing a review, starting a newer check or editing the script invalidates an older validation result. Failed validation or simulation startup clears the busy state.
- Safe Apps verifies the connected Safe, honors the outer chain and checks cancellation after lookup. Ambiguous submission replies stop after one attempt so the operator can check the queue. Added coverage for assistant attribution after timeline cleanup.

## Deployments, explorer data and verification · 91b5dc618 with shared SDK changes in adfffad3d

- CREATE predictions track chain, normalized sender, explicit nonces and previously prepared sends. A refusal releases the reservation. A mined sender revert consumes its nonce. Deploy and clone stop before initialization if the mined address differs. Factory calls inside proposals use the acting Safe.
- Reject missing creation code, incomplete bytes, unresolved library placeholders and incompatible factory overrides. Live CREATE3 accepts the same constructor forms as ordinary deployments.
- Distinguish source code from comments and strings when reading pragmas and imports. Refresh URL compilations on a new run and reject outstanding requests when a compiler worker fails.
- Require the requested contract's creation record for mirror deployment. Preserve source paths, qualified names, zero optimizer runs, libraries and EVM version. Reject collisions and malformed settings. Distinguish bytecode comparison in simulation from explorer verification.
- Stop polling on cancellation or deadline. A negative explorer message containing “pass” no longer reports success.
- Proxy ABI discovery preserves leading zeros, detects cycles and tolerates one invalid provider. Match contract, chain and provider before caching results. Retry malformed or partial responses and allow a later Sourcify lookup.

## Simulation, receipts and bridges · d68d49fee

- Honor genesis, validate returned blocks, endpoints, accounts and override widths, and use the fork's current nonce and clock. Preserve earlier blocks across waits, round positive fractional fork waits up and keep zero waits inert.
- Estimate gas against fork state as the effective sender. Clear transient storage access state, enforce intrinsic gas and refunds, preserve full storage words, and unwind unfinished calls, temporary balances and nonce overrides. The revm Rust source and generated WebAssembly travel together.
- Simulated hashes distinguish chains and agree with receipt logs. Receipt helpers distinguish missing, pending, reverted, unavailable and inconsistent results. Retry failed lookups. Include blob and L1 data fees and use the appropriate historical fee or pinned fork value.
- History queries honor zero limits, account, ordering and provider changes. Uppercase topics and overloaded events decode consistently. Updated simulation guide examples run as tests.
- Require matching source chain, transaction, log emitter and adapter. Disambiguate multiple transfers. Distinguish unavailable status from a refund, failed relay or confirmed delivery. Match CCIP and LayerZero evidence to the requested message.
- CCTP claims match the attestation to the burn. Only direct live claims request renewal. A reverted simulated batch leaves the claim retryable. Across quotes must agree on destination token, output, fee, pool and deadlines. Reject negative fee caps and zero-output sends.
- Arbitrum simulation credits ETH and WETH to the intended account using the actual gateway call. Match grouped inbox tickets and redeem only open ones. OP Stack checks token direction and exact messenger delivery, including failed relays and successful replays. See the [remaining rollback limitation](../../modules/bridges/src/commands/claim.md).

## Governance and Safe · 3e74a34e7

- Safe proposal and delegate pagination handles capped and repeated pages and version-specific module cursors. Validate Safe, nonce, status, message and proposal identity. Reject imprecise JSON, contradictory pages and unrelated confirmations before choosing a nonce.
- Nested owners with multiple valid routes require `--via`. Preserve competing routes and check version compatibility. Offline proposals cannot discard a sender or transaction settings. Removed, truncated or unrelated events cannot confirm execution.
- Preserve inner receipt checks through wrapper commands and custom hosts. A successful outer execution can contain a failed inner Safe call. Merely proposing it keeps the inner transaction queued in simulation.
- Check owners, threshold, salt, delays and the selected deployment profile. `@safe:address` can now read singleton code. Check for required factory, singleton, handler, migration and Zodiac factory code before dispatch. Code presence alone does not establish contract behavior.
- AragonOS separates DAO caches by chain, keeps case-insensitive roles through copies, resolves app addresses and ENS suffixes, and rejects malformed EVMScripts. Empty forwarding paths and unsupported inner fees stop. Choose a unique initializer by arity. Factory reservations distinguish a refused creation from a failed follow-up.
- AragonOSx ties execution to the newly created proposal, including ID zero. Reject ambiguous immediate execution options, invalid failure bitmaps and fractional IDs. Governor and ACL commands validate votes and delays before rounding could select another proposal or disable a delay.

## Tokens, trading and DeFi · c1504af7b

- A live zero address selects native currency for token reads and conversions. Preserve long symbols, deduplicate holdings, filter invalid records and keep failed lookups retryable. Permits check amount, signer, nonce and expiry again as needed after the wallet prompt.
- Vault, lending, swaps, bridges and Superfluid preserve live recipients and limits across approvals. Exact allowance caps can reduce an existing unlimited approval. Sufficient existing approvals no longer grow unnecessarily.
- Swaps keep exact slippage through final rounding. Reject expired trades, invalid amounts, minima that round to zero, malformed routes and splits with zero input. V4 exact-output swaps settle ETH versus WETH correctly and refund unused input in the original currency.
- CoW checks quote tokens, order IDs, precise EthFlow IDs, limits, deadlines, fills and settlement evidence. Recheck time after approvals and signing. Dry runs avoid order submission. TWAP lookup tracks Safe and registration across pages and delayed indexing, honors the final trading window and requires matching events.
- Lending resolves each plan's own market consistently. Aave max repayment follows the intended approval and debtor rules. Compound withdrawals cannot silently open debt. Reject sentinel amounts that change supply or borrow semantics. Validate e-mode and repayment inputs before approval.
- Giveth checks recipients, wrapper identity and login before sending. Correct tip rounding, conflicting streams, boost allocation rounding and repeated claim, unlock and refused lock accounting. Preserve a confirmed donation if the tip fails and honor cancellation before saving.
- Superfluid distinguishes explicit zero from tiny signed rates, checks wrapper identity and approval options, and uses the correct start window for an end-only schedule.

## Distribution and testing · c16355bc3

- Fix clean generation order and missing public builds. Test packed JavaScript and declarations outside the workspace under NodeNext and bundler resolution. CLI documentation works when experimental features change after build.
- Large CLI validation and simulation responses now finish writing before exit. Package checks include large JSON responses and run in CI.
- Mutation runs isolate mutable caches and separate confirmed test failures from timeouts and startup failures. The historical [miss list](mutations.md) still needs triage.
