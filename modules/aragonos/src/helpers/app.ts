import {
  defineHelper,
  ErrorException,
  address as evmlAddress,
  Num,
} from "@evmcrispr/sdk";
import { isAddress } from "viem";
import type AragonOS from "..";
import { countApps, getKernel, resolveApp } from "../dao";

export default defineHelper({
  name: "app",
  description:
    "Resolve an app name to its proxy address within the connected DAO.",
  returnType: "address",
  args: [
    {
      name: "appName",
      type: "string",
      description: "App name (e.g. `vault`, `voting.open`)",
    },
    {
      name: "index",
      type: "number",
      optional: true,
      description: "Instance index when multiple apps share a name (0 = first)",
    },
  ],
  async run(
    module: AragonOS,
    { appName: { value: appName }, index: rawIndex },
  ) {
    const dao = module.currentDAO;

    if (!dao) {
      throw new ErrorException(
        '@app() must be used within a "connect" command',
      );
    }

    const exact = Num(rawIndex ?? 0);
    const index = exact.toNumber();
    if (!exact.isInteger() || !Number.isSafeInteger(index) || index < 0) {
      throw new ErrorException(
        `@app() index must be a non-negative safe integer, got ${exact.isInteger() ? exact.toBigInt() : exact.toFractionString()}`,
      );
    }
    if (index !== 0 && isAddress(appName))
      throw new ErrorException(
        "@app() cannot select another index by address. Specify an app name",
      );

    const app = resolveApp(dao, appName, index);
    if (!app) {
      const daoLabel = dao.name ?? getKernel(dao).address;
      const count = countApps(dao, appName);

      if (count === 0) {
        throw new ErrorException(
          `app "${appName}" not found in DAO ${daoLabel}`,
        );
      }

      throw new ErrorException(
        `app "${appName}" has only ${count} instance(s) in DAO ${daoLabel} (requested index ${index})`,
      );
    }

    return evmlAddress(app.address);
  },
});
