import {
  defineCommand,
  ErrorException,
  fieldItem,
  words,
} from "@evmcrispr/sdk";
import type Lending from "..";
import { resolveAdapter } from "../adapters/registry";
import { rejectNative } from "../utils/amounts";

export default defineCommand<Lending>({
  smartSupport: { kind: "runtime" },
  name: "set-collateral",
  description:
    "Enable or disable a supplied token as collateral for the connected account's borrows.",
  args: [
    {
      name: "token",
      type: "address",
      runtime: true,
      description: "Supplied token to toggle (use @token(SYM))",
    },
    {
      name: "mode",
      type: "command",
      description: "`on` to use the token as collateral, `off` to stop",
    },
  ],
  opts: [
    {
      name: "using",
      type: "lending-adapter",
      description:
        "Lending protocol: AaveV3, Spark or CompoundV3 (default: the best available on the chain)",
    },
  ],
  completions: {
    mode: () => [fieldItem("on"), fieldItem("off")],
  },
  async run(module, { token, mode }, { opts, report }) {
    if (mode !== "on" && mode !== "off") {
      throw new ErrorException(`<mode> must be \`on\` or \`off\`, got ${mode}`);
    }
    rejectNative(token);
    const chainId = await module.getChainId();
    const adapter = await resolveAdapter(module, opts.using);
    if (!adapter.buildSetCollateral) {
      throw new ErrorException(
        `${adapter.name} manages collateral automatically and does not support set-collateral`,
      );
    }
    const plan = await adapter.buildSetCollateral(module, {
      chainId,
      token,
      enabled: mode === "on",
    });
    return report
      .task(
        words`${mode === "on" ? "Use" : "Stop using"} ${words.token(token)} as collateral on ${adapter.name}`,
      )
      .send("set the collateral", plan.actions, { noun: "change" });
  },
});
