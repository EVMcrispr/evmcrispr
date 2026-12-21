import type { AccountBuild } from "./runtime";

// Build-level evidence only. Rehearsals use disposable wallets on chain
// 31337. The same runtime on another wallet says nothing about its state.
const rehearsals = {
  "kernel-0.3.1-fixture": "kernel-fallback",
  "nexus-1.2.0-fixture": "nexus-fallback-executor",
  "safe-1.5.0-safe7579-1.0.0": "safe-singleton",
  "safel2-1.4.1-safe7579-1.0.0": null,
  "safel2-1.5.0-safe7579-1.0.0": null,
  "kernel-0.3.1-ethereum": null,
  "nexus-1.2.0-ethereum-4f43": null,
  "nexus-1.2.0-ethereum-383e": null,
} as const satisfies Record<AccountBuild, string | null>;

export function migrationEvidence(
  build: AccountBuild | null,
  threshold: string | null,
  ownerCount: number | undefined,
) {
  const strategy = build && rehearsals[build];
  // K1 has one signer even when the underlying Safe has a higher threshold.
  const untestedSafe =
    strategy === "safe-singleton" &&
    !(
      (threshold === "1" && ownerCount === 1) ||
      (threshold === "2" && ownerCount === 3)
    );
  const method = untestedSafe ? null : strategy;
  const blocker = !build
    ? null
    : untestedSafe
      ? "The local Safe rehearsal covers only 1-of-1 and 2-of-3 owner thresholds."
      : !method
        ? "No local Frames rehearsal covers this implementation and validator build."
        : "The local rehearsal does not verify this deployment. Independent client replay is pending.";
  const nextStep = !build
    ? "Resolve the account verification error before choosing a route."
    : !method
      ? "Rehearse this exact build and authority locally before considering Frames."
      : "Recheck the wallet configuration and replay the signed batch on an independent client.";
  return {
    blocker,
    profile: build,
    framesAvailable: false,
    evidence: {
      version: 1,
      scope: "build",
      localRehearsal: !build ? "unknown" : method ? "modeled" : "untested",
      method,
      clientReplay: "unverified",
    },
    nextStep,
  } as const;
}
