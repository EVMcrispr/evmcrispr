import { defineCommand, encodeAction, phrase } from "@evmcrispr/sdk";
import type Safe from "..";
import { ROLES_MASTERCOPIES } from "../addresses";
import {
  encodeDeployModule,
  encodeSetUp,
  pickDeployedMastercopy,
  predictZodiacModuleAddress,
  toBigInt,
} from "../utils";

export default defineCommand({
  smartSupport: {
    kind: "static",
    reason:
      "Deployment salt and initializer determine the predicted module address.",
  },
  name: "install-roles",
  description:
    "Deploy a Zodiac Roles modifier (fine-grained permissions) owned by the Safe and enable it as a module.",
  args: [],
  opts: [
    {
      name: "salt",
      exactInteger: true,
      type: "number",
      description: "Deployment salt nonce (defaults to 0)",
    },
  ],
  async run(module: Safe, _args, { opts, report }) {
    const safe = await module.resolveSafe();
    const salt = opts.salt !== undefined ? toBigInt(opts.salt) : 0n;
    const mastercopy = await pickDeployedMastercopy(
      await module.getClient(),
      ROLES_MASTERCOPIES,
      "Roles modifier",
    );

    const initializer = encodeSetUp(
      "address owner, address avatar, address target",
      [safe, safe, safe],
    );

    const roles = predictZodiacModuleAddress(mastercopy, initializer, salt);

    report.note(phrase("Installing Roles modifier at $roles", { roles }));

    return report
      .task("Install the Roles modifier")
      .send("deploy it", encodeDeployModule(mastercopy, initializer, salt), {
        noun: "deployment",
      })
      .send(
        "enable it on the Safe",
        encodeAction(safe, "enableModule(address)", [roles]),
        { noun: "change of the Safe" },
      );
  },
});
