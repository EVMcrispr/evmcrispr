---
title: "@contracts:solidity"
experimental: true
sidebar:
  label: "@contracts:solidity ⚗️"
---

Compile Solidity source (inline text or a http/ipfs URL) and return `[bytecode json name compiler]`: the creation bytecode, the solc Standard JSON Input, the qualified contract name and the long compiler version. Pass it whole to `deploy` and to `verify --source`, or destructure it. Options: version:<x.y.z>, runs:<n>, optimizer:false, via-ir:true, evm:<version>, contract:<Name>, libraries:[[Name 0x…]].

⚗️ **Experimental** — available at [next.evmcrispr.com](https://next.evmcrispr.com).

**Returns**: `array`

## Syntax

```evml
@contracts:solidity(source version:<value> runs:<value> optimizer:<value> via-ir:<value> evm:<value> contract:<value> libraries:<value>)
```

## Arguments

| Name | Type | Description |
|------|------|-------------|
| `source` | `string` | Solidity source code, or a URL to fetch it from |
| `version:` | `string` | Compiler release, e.g. `version:0.8.26` (default: from the pragma) |
| `runs:` | `number` | Optimizer runs, e.g. `runs:1000` (default: 200) |
| `optimizer:` | `bool` | `optimizer:false` disables the optimizer |
| `via-ir:` | `bool` | `via-ir:true` compiles through the IR pipeline |
| `evm:` | `string` | EVM version, e.g. `evm:cancun` |
| `contract:` | `string` | Target contract name when the source defines several |
| `libraries:` | `any` | Deployed library addresses to link, as an entries array: `libraries:[[LibName 0x…] …]` — needed when the source's libraries have external functions |

## Examples

```evml
# Compile and deploy an inline contract
set $src <<<SOL
pragma solidity 0.8.26;
contract Counter {
  uint256 public n;
  function inc() public { n++; }
}
SOL
contracts:deploy @contracts:solidity($src) => [$counter]

# Compile a contract hosted at a URL with custom compiler options
set $url 'https://sources.example.com/Counter.sol'
contracts:deploy @contracts:solidity($url runs:1000 via-ir:true) => [$counter]

# Take the pieces of the compilation
set $url 'https://sources.example.com/Counter.sol'
set [$bytecode $json $name $compiler] @contracts:solidity($url)
print $name $compiler
```

<!-- HAND-WRITTEN -->

## Compiler options

Options are passed as named arguments, in any order:

| Option | Effect | Default |
|--------|--------|---------|
| `version:0.8.26` | Pin a compiler release | Newest release satisfying the root file's `pragma solidity` |
| `runs:1000` | Optimizer runs (implies the optimizer is enabled) | `200` |
| `optimizer:false` | Disable the optimizer | Optimizer enabled |
| `via-ir:true` | Compile through the Yul IR pipeline (`settings.viaIR`) | Off |
| `evm:cancun` | Target EVM version (`settings.evmVersion`) | Compiler default |
| `contract:MyToken` | Pick the target contract when several are deployable | Auto: single deployable contract in the root file, else root file-name match |

Unknown option names throw, so typos never silently change compiler settings. The oldest supported release is `0.6.0`.

## Imports

Imports are prefetched transitively before compiling:

- **Absolute URLs** (`import "https://…/Lib.sol";`) are fetched as written.
- **Relative imports** work when the importing file lives at a URL (resolved against it). In inline source they throw — flatten the contract or host it.
- **npm-style imports** must pin an exact package version inside the import path (`import "@openzeppelin/contracts@5.4.0/token/ERC20/ERC20.sol";`). The package tarball is downloaded from the npm registry and verified against its published integrity hash before any file is used — which is why unpinned or ranged paths throw (mutable content has no stable hash to verify).

Compiler builds are verified too: each downloaded `soljson` release is checked against a hash pinned in the EVMcrispr repo before it is instantiated.

## What it returns

| Position | Value | Used by |
|----------|-------|---------|
| 1 | Creation bytecode | `deploy` |
| 2 | The exact solc Standard JSON Input that was compiled | `verify --source` |
| 3 | Qualified contract name, `File.sol:Contract` | `verify --contract-name` |
| 4 | Long compiler version, `0.8.26+commit.8a97fa7a` | `verify --compiler` |

Destructure it when you need a piece, with `_` for the ones you don't: `set [$bytecode _ $name] @contracts:solidity($src)`.

## Deploy + verify pipeline

`deploy` and `verify --source` both take the whole list, so the options are written once and what is verified is what was deployed. `verify` needs access to Etherscan, so the full pipeline is not runnable as a doc example:

```evml
load contracts
set $url 'https://raw.githubusercontent.com/me/repo/main/Token.sol'
set $build @contracts:solidity($url runs:1000)
contracts:deploy $build => [$token]
contracts:verify $token --source $build
```

The compiler itself (~9 MB) is downloaded from [binaries.soliditylang.org](https://binaries.soliditylang.org) on first use and cached for the session.

Within one run, compiling the same source with the same options reuses
the first build. A new run fetches URL sources and their imports again.
Keep the returned list if you need to verify exactly what you deployed.

## See Also

- [deploy](../commands/deploy.md) — deploy the compiled bytecode
- [verify](../commands/verify.md) — submit the source for verification
