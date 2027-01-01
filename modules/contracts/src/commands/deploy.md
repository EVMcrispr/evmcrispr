---
title: "contracts:deploy"
---

Deploy a contract from raw creation bytecode. Mirror an existing deployment with --mirror-chain / --mirror-address (fetches the original creation bytecode from Etherscan).

Supports runtime fields inside smart blocks. Use explicit `@helper!` expressions or captured outputs; other fields are evaluated at build time.

## Syntax

```evml
contracts:deploy [bytecode] [=> [$contract]]
```

## Arguments

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `[bytecode]` | `bytes \| array` | Runtime in smart blocks | Creation bytecode, or the compilation @contracts:solidity returns (runtime values require --create3). Constructor args are appended automatically when --constructor is set. Omit when using --mirror-chain / --mirror-address to mirror an existing deployment. |

## Options

| Name | Type | Evaluation | Description |
|------|------|------------|-------------|
| `--mirror-chain` | `chain` | Build time | Chain (id or viem name like `optimism`) to fetch the creation bytecode from (Etherscan V2). Defaults to the current chain when only --mirror-address is set. Requires --mirror-address. |
| `--mirror-address` | `address` | Build time | Address of an existing deployment to mirror. The original creation bytecode (with constructor args already appended) is fetched from Etherscan and used as the init code for this deployment. |
| `--constructor` | `string` | Build time | Constructor signature like `constructor(uint256,address)`. Requires --constructor-args. Mutually exclusive with --mirror-address. |
| `--constructor-args` | `array` | Runtime in smart blocks | Constructor arguments as an array literal, e.g. [100e18 @me true]. Requires --constructor; runtime inputs require --create3. |
| `--create2` | `bytes32` | Build time | Salt for CREATE2 deployment. Defaults to the Arachnid deterministic deployer; override factory with --via. |
| `--create3` | `bytes32` | Build time | Salt for CREATE3 deployment. Defaults to the CreateX factory; override with --via. |
| `--via` | `address` | Build time | Override the default factory address used by --create2 / --create3. |
| `--from` | `address` | Build time | Deprecated: run the command inside `switch --as <address> ( … )`. Sender address. Defaults to the acting account. For plain CREATE this is also the prediction deployer. |
| `--value` | `number` | Runtime in smart blocks | ETH to send with the deployment (in wei) |
| `--gas` | `number` | Build time | Gas limit |
| `--max-fee-per-gas` | `number` | Build time | Max fee per gas (EIP-1559) |
| `--max-priority-fee-per-gas` | `number` | Build time | Max priority fee per gas (EIP-1559) |
| `--nonce` | `number` | Build time | Transaction nonce override. For plain CREATE deployments it also pins the predicted contract address. |

## Outputs

Name them after the line with `=> [$name]`.

| Name | Type | Description |
|------|------|-------------|
| `contract` | `address` | The address the contract gets |

<!-- HAND-WRITTEN -->

## Examples

```evml
load contracts

# Plain CREATE deployment from raw bytecode
contracts:deploy 0x6080604052348015600f57600080fd5b50603f80601d6000396000f3fe => [$addr]

# Deploy with constructor arguments
contracts:deploy 0x6080604052348015600f57600080fd5b50603f80601d6000396000f3fe --constructor "constructor(string,string,uint8)" --constructor-args ["My Token" "MTK" 18] => [$token]

# CREATE2 via the Arachnid deterministic deployer (default)
contracts:deploy 0x6080604052348015600f57600080fd5b50603f80601d6000396000f3fe --create2 0x0000000000000000000000000000000000000000000000000000000000000001 => [$vault]

# CREATE2 via a custom factory (must accept salt || initCode calldata)
contracts:deploy 0x6080604052348015600f57600080fd5b50603f80601d6000396000f3fe --create2 0x0000000000000000000000000000000000000000000000000000000000000001 --via 0x4e59b44847b379578588920ca78fbf26c0b4956c => [$vault2]

# CREATE3 via the CreateX factory (default)
contracts:deploy 0x6080604052348015600f57600080fd5b50603f80601d6000396000f3fe --create3 0x0000000000000000000000000000000000000000000000000000000000000002 --constructor "constructor(address)" --constructor-args [@me] => [$proxy]

# Mirror an existing deployment from another chain — fetches the
# original creation bytecode (with constructor args already baked in)
# from Etherscan and replays it byte-for-byte on the current chain.
contracts:deploy --mirror-chain 1 --mirror-address 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2 => [$clone]

# Same flow, deterministically pinned to a CREATE2 address so the
# clone lands at the same address on every chain that runs this script.
contracts:deploy --mirror-chain 1 --mirror-address 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2 --create2 0x0000000000000000000000000000000000000000000000000000000000000003 => [$clone2]

# Use the bound address in subsequent calls
exec $token "transfer(address,uint256)" @me 1e18
```

## Modes

- **CREATE** (default): the EVM derives the address from `(sender, nonce)`. The
  sender is the acting account: the connected one, or the account of an
  enclosing `switch --as <address> ( … )` or `sim:fork --as <address>`. The
  command accounts for earlier deployments and individual transactions
  prepared for that sender on that chain. A wallet batch can use a separate
  account or nonce scheme. Check the sender's nonce again after a batch.
  If a mined receipt reports a different address, the script stops before
  using the prediction. The deployment has already happened. Check its
  receipt before retrying.
- **CREATE2** (`--create2 <salt>`): tx is sent to a CREATE2 factory with calldata
  `salt(32) || initCode`. The default factory is the Arachnid deterministic
  deployer at `0x4e59b44847b379578588920ca78fbf26c0b4956c`. The predicted address
  depends on `(factory, salt, initCode)` only, so the sender does not
  affect it.
- **CREATE3** (`--create3 <salt>`): tx calls `deployCreate3(bytes32,bytes)` on a
  CreateX-compatible factory (default `0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed`).
  The deployed address depends only on `(factory, salt)`, not on the bytecode.
  Permissioned salts (first 20 bytes equal the sender, or zero-prefixed with
  `0x01` in byte 20) are rejected so client-side prediction stays deterministic.
- **Mirror** (`--mirror-address <addr> [--mirror-chain <id>]`): fetches the
  original creation bytecode of an existing deployment from Etherscan V2's
  `getcontractcreation` endpoint and uses it as the init code for this
  deployment. The explorer must return one record naming the requested
  address. The fetched bytecode already includes the original ABI-encoded
  constructor arguments, so `--constructor` / `--constructor-args` are not
  allowed in this mode. Combine with `--create2` / `--create3` to pin the
  cloned contract to a deterministic address. Needs access to
  Etherscan: the terminal has it through the EVMcrispr API, the CLI reads
  `VITE_ETHERSCAN_API_KEY`.

## Caveats

- `--from` is deprecated: to deploy from another account, run the command
  inside `switch --as <address> ( … )`. The address prediction follows.
- A command and all of its options must be written on a single line — EVML
  has no `\` line continuation.
- A `deploy` action is a CREATE transaction (no `to` field) when neither
  `--create2` nor `--create3` is set. Such actions cannot be executed inside a
  `batch (...)` block via EIP-5792 wallet batching — use `--create2` or
  `--create3` if you need to batch deployments together with other calls.

## See Also

- [@contracts:next](../helpers/next.md) — predict the next CREATE address for an account
- [exec](../../../std/src/commands/exec.md) — call a contract function on the deployed address
- [send](../../../std/src/commands/send.md) — send a pre-encoded transaction or value transfer to an existing address
