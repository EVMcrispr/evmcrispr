/**
 * The Safe v1.5.0 contracts of the module's CREATE2 deployment
 * (`CREATE2_DEPLOYMENT` in `src/addresses.ts`), as their creation bytecode:
 * the same bytecode as Safe's canonical deployment, salted with zero through
 * the Arachnid CREATE2 deployer, so the addresses are the same on every
 * chain it is put on.
 *
 * Data only: `contracts:install safe` puts them on a chain, from the set
 * `modules/contracts/scripts/sync-known-contracts.ts` writes from this list
 * (checking every address against `CREATE2_DEPLOYMENT`).
 */
import CompatibilityFallbackHandler from "@safe-global/safe-smart-account/build/artifacts/contracts/handler/CompatibilityFallbackHandler.sol/CompatibilityFallbackHandler.json";
import MultiSend from "@safe-global/safe-smart-account/build/artifacts/contracts/libraries/MultiSend.sol/MultiSend.json";
import MultiSendCallOnly from "@safe-global/safe-smart-account/build/artifacts/contracts/libraries/MultiSendCallOnly.sol/MultiSendCallOnly.json";
import SafeMigration from "@safe-global/safe-smart-account/build/artifacts/contracts/libraries/SafeMigration.sol/SafeMigration.json";
import SafeToL2Setup from "@safe-global/safe-smart-account/build/artifacts/contracts/libraries/SafeToL2Setup.sol/SafeToL2Setup.json";
import SignMessageLib from "@safe-global/safe-smart-account/build/artifacts/contracts/libraries/SignMessageLib.sol/SignMessageLib.json";
import SafeProxyFactory from "@safe-global/safe-smart-account/build/artifacts/contracts/proxies/SafeProxyFactory.sol/SafeProxyFactory.json";
import Safe from "@safe-global/safe-smart-account/build/artifacts/contracts/Safe.sol/Safe.json";
import SafeL2 from "@safe-global/safe-smart-account/build/artifacts/contracts/SafeL2.sol/SafeL2.json";
import type { Address, Hex } from "viem";
import {
  concatHex,
  encodeAbiParameters,
  getCreate2Address,
  padHex,
} from "viem";

const ARACHNID_CREATE2: Address = "0x4e59b44847b379578588920ca78fbf26c0b4956c";
const SALT: Hex = padHex("0x0", { size: 32 });

export const predicted = (bytecode: Hex): Address =>
  getCreate2Address({ from: ARACHNID_CREATE2, salt: SALT, bytecode });

const singleton = Safe.bytecode as Hex;
const l2Singleton = SafeL2.bytecode as Hex;
const fallbackHandler = CompatibilityFallbackHandler.bytecode as Hex;

// Ordered: SafeMigration's constructor requires the singletons and the
// fallback handler to have code already.
export const CONTRACTS: { name: string; bytecode: Hex }[] = [
  { name: "Safe", bytecode: singleton },
  { name: "SafeL2", bytecode: l2Singleton },
  { name: "SafeProxyFactory", bytecode: SafeProxyFactory.bytecode as Hex },
  { name: "CompatibilityFallbackHandler", bytecode: fallbackHandler },
  { name: "MultiSend", bytecode: MultiSend.bytecode as Hex },
  { name: "MultiSendCallOnly", bytecode: MultiSendCallOnly.bytecode as Hex },
  { name: "SafeToL2Setup", bytecode: SafeToL2Setup.bytecode as Hex },
  { name: "SignMessageLib", bytecode: SignMessageLib.bytecode as Hex },
  {
    name: "SafeMigration",
    bytecode: concatHex([
      SafeMigration.bytecode as Hex,
      encodeAbiParameters(
        [{ type: "address" }, { type: "address" }, { type: "address" }],
        [
          predicted(singleton),
          predicted(l2Singleton),
          predicted(fallbackHandler),
        ],
      ),
    ]),
  },
];
