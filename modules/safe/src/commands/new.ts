import { defineCommand, ErrorException, phrase } from "@evmcrispr/sdk";
import type Safe from "..";
import { safeDeployment } from "../addresses";
import { toBigInt } from "../utils";
import {
  checkInitialOwners,
  encodeSafeDeployment,
  multichainSafe,
  predictSafeAddress,
  requireSafeCode,
  SAFE_PROXY_CREATION_CODE,
} from "../utils/deployment";
import { safeUint } from "../utils/offline";

export default defineCommand({
  smartSupport: {
    kind: "static",
    reason: "Owners, threshold and salt determine the predicted Safe address.",
  },
  name: "new",
  description:
    "Deploy a Safe v1.5.0 at an address determined by the deployment contracts, owners, threshold and salt.",
  args: [
    {
      name: "owners",
      type: "address",
      rest: true,
      description: "Owner addresses",
    },
  ],
  opts: [
    {
      name: "threshold",
      exactInteger: true,
      type: "number",
      description: "Signature threshold (defaults to 1)",
    },
    {
      name: "salt",
      exactInteger: true,
      type: "number",
      description: "Deployment salt nonce (defaults to 0)",
    },
  ],
  async run(module: Safe, { owners }, { opts, report }) {
    if (!owners?.length) {
      throw new ErrorException("at least one owner is required");
    }

    const addresses = owners.map((owner) => owner.value);
    checkInitialOwners(addresses);
    const threshold =
      opts.threshold !== undefined ? toBigInt(opts.threshold) : 1n;
    if (threshold < 1n || threshold > BigInt(owners.length)) {
      throw new ErrorException(
        `threshold must be between 1 and ${owners.length} (the number of owners)`,
      );
    }
    const saltNonce = safeUint(opts.salt ?? 0n, "salt nonce");
    const client = await module.getClient();
    const deployment = await safeDeployment(client);
    if (!module.context.dryRun || report.simulation)
      await requireSafeCode(client, {
        factory: deployment.proxyFactory,
        singleton: deployment.singleton,
        SafeToL2Setup: deployment.toL2Setup,
        // SafeToL2Setup checks this even on mainnet.
        "L2 singleton": deployment.l2Singleton,
      });
    const { singleton, initializer } = multichainSafe(
      deployment,
      addresses,
      threshold,
    );
    const predicted = predictSafeAddress(
      deployment,
      SAFE_PROXY_CREATION_CODE,
      initializer,
      saltNonce,
      singleton,
    );

    report.note(
      phrase("Deploying new Safe at $address", { address: predicted }),
    );

    return report
      .task(phrase("Deploy Safe $address", { address: predicted }))
      .send(
        "deploy",
        encodeSafeDeployment(deployment, initializer, saltNonce, singleton),
        { noun: "deployment" },
      );
  },
});
