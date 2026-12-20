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
