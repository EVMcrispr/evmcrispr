# ERC-8286 local execution checks

From `modules/frames` in an installed Bun workspace, run either client independently. Both tests deploy the checked-in contracts with type-2 transactions and submit raw signed type-6 frames to a disposable local state on chain 31337. The test keys and the permissive modules in `Probe.sol` are public fixtures. The tests use no RPC or network. Only the explicit setup steps below download sources and dependencies.

## Native Nethermind replay

With .NET SDK 11 (tested with 11.0.101), build the pinned [Nethermind PR #17101](https://github.com/NethermindEth/nethermind/pull/17101) source.

```sh
export NETHERMIND_ROOT="$(mktemp -d)"
rev=cd4c64c9fbc3f5056c0a5c9b5626baf581f3d2f9
curl -fsSL "https://codeload.github.com/NethermindEth/nethermind/tar.gz/$rev" | tar -xz --strip-components=1 -C "$NETHERMIND_ROOT"
dotnet build -c Release "$NETHERMIND_ROOT/tools/Evm/Evm/Evm.csproj"
bun run test:nethermind
```

This runs the unchanged `Evm t8n` tool with `Eip8141Prototype` and the client's request predeploys. It checks rejection indices and reasons, transaction hashes, aggregate receipt status, fees, balances and nonces. A reverted frame gives aggregate status zero even when other frames commit. The transition tool does not exercise RPC, block propagation or mempool admission.

## EELS traces

With uv and Python 3.12, use the [execution-specs Bogota PR #4209](https://github.com/ethereum/execution-specs/pull/4209) checkout as a source tree.

```sh
work="$(mktemp -d)"
rev=23830a1999da3dcdb1b4b64254d53e42c0aa3df4
curl -fsSL "https://codeload.github.com/ethereum/execution-specs/tar.gz/$rev" | tar -xz --strip-components=1 -C "$work"
uv venv --python 3.12 "$work/env"
export PYTHONPATH="$work/src" EELS_PYTHON="$work/env/bin/python"
uv pip install --python "$EELS_PYTHON" -r "$work/pyproject.toml"
bun run test:eels
```

The unchanged PR first rejects an upstream-signed control at the zero-message claim query. For the remaining tests, `execute.py` applies three process-local changes from [EIP-8141 c1f411a](https://github.com/ethereum/EIPs/blob/c1f411a6865502735085d31db56703b33103ff21/EIPS/eip-8141.md). Proof elision sets flag `0x40` and appends the four-byte big-endian proof length. The transaction ID equals the signature hash. `HASCLAIM` resolves a zero message in the query. EELS still verifies each proof, executes all opcodes and settles fees.

The fixture checks the pinned hash vectors, individual frame receipts, attempted approval operands, revert selectors and settlement. It prints every call and storage access in both ordinary self-payment prefixes and checks the public trace restrictions and gas caps for those two prefixes. The other cases deliberately exercise behavior outside that admission policy.

`bun run test:eels --fixtures` writes the signed JSON plan to stdout without requiring either client. The `upstream` case uses the older EELS preimage and is excluded from Nethermind replay.

## Opt-in leanSPHINCS replay

Use the Python environment above for **both** clients and for fixture export. The pinned EELS dependencies include `py-lean-pq==0.23.0b3` (protocol 6). For Nethermind alone, a Python 3.12 environment with that package installed and `EELS_PYTHON` pointing to its interpreter suffices alongside the .NET setup.

```sh
bun run test:eels --pq --fixtures > /tmp/frames-pq.json
bun run test:eels --pq
bun run test:nethermind --pq
```

All three commands build the same deterministic plan. The Python child in `signer.py` holds the public test seeds and takes requests over stdin. Never use these identities for real funds. The suite checks the public key and signature digest for [ethereum/lean-sphincs e03316d, python_key0_0](https://github.com/ethereum/lean-sphincs/blob/e03316dff00781c6e11a9ddaba15d3f6b63a87d5/evm/test/LeanSphincs.t.sol) and uses `leanSphincsProvider` to sign and locally verify the transaction digest extended with four zero bytes. The wrong-target control signs directly because the adapter refuses that profile.

On each route a fresh PQ account and a secp256k1 account that installs the validator in a signed frame pay for two linked transfers. PQ authorization then removes the original validator. Both clients must refuse legacy-only authorization and a stale nonce. The cases also check changed calldata, atomic rollback, a different valid PQ key, nonempty validator data, a secp256k1 claim presented to the PQ validator and a PQ proof sent to the secp256k1 verifier.

Both runs print accepted transaction IDs, payer, gas and status. Replays repeat an ID, so use the transaction index for rejections. EELS traces check the 70-byte `HASCLAIM` query at `0x81a3`, both key storage words and the 21,300 PROOF plus 78,700 VERIFY execution limit. Only the three EELS adjustments above apply. The pinned clients have different intrinsic gas and calldata floor schedules, so each payer balance is checked against that client's own gas usage.
