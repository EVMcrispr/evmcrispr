import { defineCommand, encodeAction, phrase } from "@evmcrispr/sdk";
import type Safe from "..";
import { SCOPE_GUARD_MASTERCOPIES } from "../addresses";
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
      "Deployment salt and initializer determine the predicted guard address.",
  },
  name: "install-scope-guard",
  description:
    "Deploy a Zodiac ScopeGuard owned by the Safe and set it as the transaction guard of the Safe, limiting which targets and functions owners can call.",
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
      SCOPE_GUARD_MASTERCOPIES,
      "ScopeGuard",
    );

    const initializer = encodeSetUp("address owner", [safe]);

    const guard = predictZodiacModuleAddress(mastercopy, initializer, salt);

    report.note(phrase("Installing ScopeGuard at $guard", { guard }));

    return report
      .task("Install the ScopeGuard")
      .send("deploy it", encodeDeployModule(mastercopy, initializer, salt), {
        noun: "deployment",
      })
      .send(
        "set it as the guard of the Safe",
        encodeAction(safe, "setGuard(address)", [guard]),
        { noun: "change of the Safe" },
      );
  },
});
