import { address, defineHelper } from "@evmcrispr/sdk";
import type Safe from "..";
import { safeDeployment } from "../addresses";
import {
  checkInitialOwners,
  multichainSafe,
  predictSafeAddress,
  SAFE_PROXY_CREATION_CODE,
} from "../utils/deployment";
import { safeUint } from "../utils/offline";

export default defineHelper({
  name: "address",
  description:
    "Predict the single-owner Safe address for safe:new using the deployment contracts on the selected chain.",
  returnType: "address",
  args: [
    {
      name: "owner",
      type: "address",
      description: "Initial sole owner (threshold 1)",
    },
    {
      name: "salt",
      type: "number",
      optional: true,
      description:
        "Deployment salt nonce, matching safe:new --salt (defaults to 0)",
    },
  ],
  async run(module: Safe, { owner: { value: owner }, salt }) {
    checkInitialOwners([owner]);
    const deployment = await safeDeployment(await module.getClient());
    const { singleton, initializer } = multichainSafe(deployment, [owner], 1n);
    return address(
      await predictSafeAddress(
        deployment,
        SAFE_PROXY_CREATION_CODE,
        initializer,
        safeUint(salt ?? 0n, "salt nonce"),
        singleton,
      ),
    );
  },
});
