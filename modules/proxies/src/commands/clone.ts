import { BindingsSpace, defineCommand, words } from "@evmcrispr/sdk";
import type { Address, Hex } from "viem";
import { concatHex, getContractAddress, pad } from "viem";
import type Proxies from "..";
import { ARACHNID_CREATE2, cloneInitCode } from "../utils";

export default defineCommand<Proxies>({
  smartSupport: {
    kind: "static",
    reason:
      "Implementation, factory and salt determine the bound clone address.",
  },
  name: "clone",
  description:
    "Deploy an ERC-1167 minimal proxy (clone) of an implementation contract. Binds the predicted clone address to <variable>. Pass --salt for a deterministic CREATE2 deployment.",
  batchable: (_args, opts) =>
    opts.salt !== undefined
      ? true
      : "plain CREATE clones cannot be batched (use --salt for CREATE2)",
  args: [
    {
      name: "variable",
      type: "variable",
      description: "Variable to bind the clone address to",
    },
    {
      name: "implementation",
      type: "address",
      description: "Implementation contract the clone delegates to",
    },
  ],
  opts: [
    {
      name: "salt",
      type: "bytes32",
      description:
        "Salt for deterministic CREATE2 deployment through the Arachnid deployer (override with --via)",
    },
    {
      name: "via",
      type: "address",
      description: "Override the CREATE2 factory address used with --salt",
    },
    {
      name: "from",
      type: "address",
      description:
        "Deprecated: run the command inside `switch --as <address> ( … )`. Sender address. Defaults to the acting account. For plain CREATE this is also the prediction deployer.",
      deprecated: "Wrap the command in `switch --as <address> ( … )` instead.",
    },
  ],
  async run(module, { variable, implementation }, { opts, report }) {
    const initCode = cloneInitCode(implementation as Address);
    const from =
      (opts.from as Address | undefined) ??
      (await module.getConnectedAccount());

    let predicted: Address;
    let action: { to?: Address; data: Hex; from: Address };

    if (opts.salt !== undefined) {
      const salt = pad(opts.salt as Hex, { size: 32 });
      const factory = (opts.via as Address | undefined) ?? ARACHNID_CREATE2;
      predicted = getContractAddress({
        opcode: "CREATE2",
        from: factory,
        salt,
        bytecode: initCode,
      });
      action = { to: factory, data: concatHex([salt, initCode]), from };
    } else {
      predicted = await module.reserveNextAddress(from);
      action = { data: initCode, from };
    }

    module.bindingsManager.setBinding(
      variable,
      predicted,
      BindingsSpace.USER,
      true,
      undefined,
      true,
    );

    return report
      .task(words`Deploy a clone of ${implementation} at ${predicted}`)
      .send("deploy the clone", action, { noun: "deployment" });
  },
});
