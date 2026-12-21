#!/usr/bin/env bun
import pkg from "../package.json";

const USAGE = `Usage: evmcrispr <command> [options]

Commands:
  run <file>                            Execute EVML (piped input/output; optional external wallet)
  frame-status <file>                    Check a local Frames transaction (see --help)
  simulate <file>                        Simulate an EVML script
  validate <file>                        Validate an EVML script (offline, no RPC)
  create-link <title> <file> [base-url]  Pin script to IPFS and print a shareable link

Options:
  --experimental             Enable experimental modules, commands and helpers
  --version, -v              Print the CLI version

Environment:
  VITE_DRPC_API_KEY          DRPC API key for RPC access
  VITE_PINATA_JWT            Optional: pin to IPFS with your own Pinata JWT
  VITE_ETHERSCAN_API_KEY     Etherscan V2 API key for verified-contract metadata
  VITE_PUBLIC_EXPERIMENTAL   Enable experimental features (same as --experimental)
  EVMCRISPR_DEFAULT_CHAIN_ID Default chain ID (default: 1)
  EVMCRISPR_RPC_URL          Global RPC URL override
  EVMCRISPR_RPC_URL_<ID>     Per-chain RPC URL override
  EVMCRISPR_BUNDLER_URL_<ID> Optional ERC-4337 bundler for accounts:tx
`;

/* Strip --experimental before dispatch: gating is read at import time by the
 * module registry, so the env must be set before any command module loads. */
const rawArgs = process.argv.slice(2);
const argv = rawArgs.filter((arg) => arg !== "--experimental");
if (argv.length !== rawArgs.length) {
  process.env.VITE_PUBLIC_EXPERIMENTAL = "true";
}

const [command, ...args] = argv;

switch (command) {
  case "--help":
  case "-h":
    console.log(USAGE);
    break;
  case "--version":
  case "-v":
    console.log(pkg.version);
    break;
  case "frame-status":
  case "run": {
    const { runScript } = await import("./commands/run.js");
    try {
      if (command === "frame-status") {
        const { frameStatus } = await import("./lib/frames.js");
        await frameStatus(args);
      } else await runScript(args);
    } catch (error) {
      console.error((error as Error).message);
      process.exitCode = 1;
    }
    break;
  }
  case "simulate": {
    const { runSimulate } = await import("./commands/simulate.js");
    await runSimulate(args);
    break;
  }
  case "validate": {
    const { runValidate } = await import("./commands/validate.js");
    await runValidate(args);
    break;
  }
  case "create-link": {
    const { runCreateLink } = await import("./commands/create-link.js");
    await runCreateLink(args);
    break;
  }
  default:
    console.log(USAGE);
    process.exit(command ? 1 : 0);
}
