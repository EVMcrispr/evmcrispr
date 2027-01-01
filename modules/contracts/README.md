# contracts module

Contract lifecycle commands and helpers for EVML scripts: deploy creation bytecode (CREATE, CREATE2, CREATE3, or mirroring an existing deployment), verify source code on Etherscan V2, inspect deployed code and storage, and compile Solidity from inline source or a URL with the @solidity helpers.

```evml
load contracts
```

## Commands

| Command | Description |
|---------|-------------|
| [contracts:deploy](src/commands/deploy.md) | Deploy a contract from raw creation bytecode. Binds the predicted address to <variable>. Mirror an existing deployment with --mirror-chain / --mirror-address (fetches the original creation bytecode from Etherscan). |
| [contracts:install](src/commands/install.md) | Put well-known contracts on the current chain at their canonical addresses, the ones missing only: the CREATE2 deployer, Multicall3, CreateX, the smart-batch executor, the assertions contracts, the ERC-4337 EntryPoint, Permit2 and Safe. Nothing is installed into an account. |
| [contracts:verify](src/commands/verify.md) | Submit Solidity Standard JSON Input source code to Etherscan V2 for verification at <address>. Mirror an existing verification with --mirror-chain / --mirror-address, or supply source explicitly with --source. Inside sim:fork this becomes a local dry-run: the source is compiled and checked against the fork's deployed bytecode instead of being sent to Etherscan. |

## Helpers

| Helper | Returns | Description |
|--------|---------|-------------|
| [@contracts:account](src/helpers/account.md) ⚗️ | `string` | Human-readable summary of an address: EOA / contract / EIP-7702-delegated EOA, verified contract name, proxy implementation, ENS name, balance and tx count. |
| [@contracts:codeAt](src/helpers/codeAt.md) | `bytes` | Deployed bytecode at an address. |
| [@contracts:codeHash](src/helpers/codeHash.md) | `bytes32` | Code hash of an address, with EXTCODEHASH semantics: `bytes32(0)` for a nonexistent account (zero nonce, balance and code), `keccak256` of the code otherwise. |
| [@contracts:next](src/helpers/next.md) | `address` | Predict the next contract address deployed by a given account. |
| [@contracts:slot.array](src/helpers/slot.array.md) | `bytes32` | Derive the storage slot of element index of a dynamic array declared at a base slot: keccak256(base) + index. |
| [@contracts:slot.erc7201](src/helpers/slot.erc7201.md) | `bytes32` | Derive the root slot of an ERC-7201 namespaced storage layout: keccak256(abi.encode(uint256(keccak256(id)) - 1)) & ~0xff. |
| [@contracts:slot.mapping](src/helpers/slot.mapping.md) | `bytes32` | Derive the storage slot of mapping[key] for a mapping declared at a base slot: keccak256(h(key) . base). |
| [@contracts:slot.mapping.string](src/helpers/slot.mapping.string.md) | `bytes32` | Derive the storage slot of mapping[key] for a mapping with string keys declared at a base slot. |
| [@contracts:solidity](src/helpers/solidity.md) ⚗️ | `array` | Compile Solidity source (inline text or a http/ipfs URL) and return `[bytecode json name compiler]`: the creation bytecode, the solc Standard JSON Input, the qualified contract name and the long compiler version. Pass it whole to `deploy` and to `verify --source`, or destructure it. Options: version:<x.y.z>, runs:<n>, optimizer:false, via-ir:true, evm:<version>, contract:<Name>, libraries:[[Name 0x…]]. |
| [@contracts:storageAt](src/helpers/storageAt.md) | `bytes32` | Read a raw storage slot of a contract. |

