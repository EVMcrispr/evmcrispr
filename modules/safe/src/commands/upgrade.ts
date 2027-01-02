import {
  defineCommand,
  ErrorException,
  encodeAction,
  phrase,
} from "@evmcrispr/sdk";
import { type Address, isAddressEqual, parseAbi, zeroAddress } from "viem";
import type Safe from "..";
import {
  FALLBACK_HANDLER_STORAGE_SLOT,
  KNOWN_FALLBACK_HANDLERS,
  KNOWN_L2_SINGLETONS,
  safeDeployment,
} from "../addresses";
import { assertSafeVersion, getSlotAddress } from "../utils";
import { requireSafeCode } from "../utils/deployment";

const migrationAbi = parseAbi([
  "function SAFE_SINGLETON() view returns (address)",
  "function SAFE_L2_SINGLETON() view returns (address)",
  "function SAFE_FALLBACK_HANDLER() view returns (address)",
]);

export default defineCommand({
  smartSupport: {
    kind: "static",
    reason:
      "The Safe's current singleton and fallback handler select the migration function at build time.",
  },
  name: "upgrade",
  description:
    "Upgrade the Safe to v1.5.0 with Safe's SafeMigration contract (a delegatecall from the Safe), keeping its L2 or plain flavour and any custom fallback handler.",
  args: [],
  opts: [
    {
      name: "l2",
      type: "bool",
      description:
        "Upgrade to the L2 (true) or plain (false) singleton; defaults to the flavour of the current one",
    },
    {
      name: "keep-fallback-handler",
      type: "bool",
      description:
        "Keep the current fallback handler even when it is an official one",
    },
  ],
  async run(module: Safe, _, { opts, report }) {
    if (!module.currentSafe)
      throw new ErrorException(
        "safe:upgrade can only be used inside a safe:propose, safe:propose-offline or safe:execute block",
      );
    const safe = await module.resolveSafe();
    const client = await module.getClient();
    const version = await assertSafeVersion(client, safe);
    if (version.startsWith("1.5.")) {
      report.note(
        phrase("Safe $safe is already on v$version", { safe, version }),
      );
      return;
    }
    const deployment = await safeDeployment(client);
    const [singleton, handler] = await Promise.all([
      getSlotAddress(client, safe, "0x0"),
      getSlotAddress(client, safe, FALLBACK_HANDLER_STORAGE_SLOT),
    ]);
    const l2 =
      opts.l2 ?? KNOWN_L2_SINGLETONS.some((a) => isAddressEqual(a, singleton));
    // Like Safe{Wallet}: an official (or missing) fallback handler moves to
    // the v1.5.0 one; a custom handler is the owners' choice and stays.
    const resetHandler =
      !opts["keep-fallback-handler"] &&
      (isAddressEqual(handler, zeroAddress) ||
        KNOWN_FALLBACK_HANDLERS.some((a) => isAddressEqual(a, handler)));
    const newSingleton = l2 ? deployment.l2Singleton : deployment.singleton;
    await requireSafeCode(client, {
      SafeMigration: deployment.migration,
      [l2 ? "L2 singleton" : "singleton"]: newSingleton,
      ...(resetHandler && { "fallback handler": deployment.fallbackHandler }),
    });
    // SafeMigration takes no arguments. Its constructor fixed the targets
    // that the selected method will write to this Safe.
    const checkTarget = async (
      functionName: (typeof migrationAbi)[number]["name"],
      expected: Address,
    ) => {
      const actual = await client.readContract({
        address: deployment.migration,
        abi: migrationAbi,
        functionName,
      });
      if (!isAddressEqual(actual, expected))
        throw new ErrorException(
          `SafeMigration ${deployment.migration} sets ${functionName} to ${actual}, expected ${expected}.`,
        );
    };
    await Promise.all([
      checkTarget(l2 ? "SAFE_L2_SINGLETON" : "SAFE_SINGLETON", newSingleton),
      resetHandler &&
        checkTarget("SAFE_FALLBACK_HANDLER", deployment.fallbackHandler),
    ]);
    const method = `${l2 ? "migrateL2" : "migrate"}${resetHandler ? "WithFallbackHandler" : "Singleton"}`;
    const keptHandler = phrase("$handler (kept)", { handler });
    const newHandler = phrase(
      "$handler → $fallbackHandler\n  Note: the v1.5.0 fallback handler drops the legacy EIP-1271 check, so Safes below v1.5.0 that this Safe owns can no longer use its off-chain signatures (on-chain confirmations still work).",
      { handler, fallbackHandler: deployment.fallbackHandler },
    );
    report.note(
      phrase(
        "Upgrading Safe $safe from v$version to v1.5.0 through SafeMigration $migration ($method):\n  singleton:        $singleton → $newSingleton\n  fallback handler: $newHandler",
        {
          safe,
          version,
          migration: deployment.migration,
          method,
          singleton,
          newSingleton,
          newHandler: resetHandler ? newHandler : keptHandler,
        },
      ),
    );
    // Later commands in the block (safe:set-guard --module) check the
    // version on chain, which still reads the old one until the block runs.
    module.markUpgraded();
    return report.task(phrase("Upgrade Safe $safe to v1.5.0", { safe })).send(
      "upgrade the Safe to v1.5.0",
      {
        ...encodeAction(deployment.migration, `${method}()`, []),
        operation: 1 as const,
      },
      { noun: "upgrade" },
    );
  },
});
