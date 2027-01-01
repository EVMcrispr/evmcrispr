import { defineCommand, ErrorException, phrase } from "@evmcrispr/sdk";
import { isRuntimeValue } from "@evmcrispr/sdk/onchain";
import type AragonOSx from "..";
import { resolveAdapter } from "../plugins/registry";

export default defineCommand({
  smartSupport: { kind: "runtime" },
  name: "execute-proposal",
  description: "Execute a passed proposal on a governance plugin.",
  args: [
    {
      name: "plugin",
      type: "plugin",
      description: "Governance plugin holding the proposal",
    },
    {
      name: "proposalId",
      type: "number",
      runtime: true,
      description: "Proposal id",
    },
  ],
  async run(
    module: AragonOSx,
    { plugin: pluginIdentifierArg, proposalId },
    { report },
  ) {
    const pluginIdentifier = String(pluginIdentifierArg);

    const { plugin } = module.resolvePlugin(
      pluginIdentifier,
      "execute-proposal",
    );
    const adapter = resolveAdapter(plugin);

    if (!adapter.buildExecute) {
      throw new ErrorException(
        `the ${adapter.id} plugin doesn't support explicit execution`,
      );
    }

    return report
      .task(
        phrase("Execute proposal $proposal", {
          proposal: proposalId,
        }),
      )
      .send(
        "execute",
        adapter.buildExecute(
          plugin.address,
          isRuntimeValue(proposalId) ? proposalId : BigInt(String(proposalId)),
        ),
        { noun: "execution" },
      );
  },
});
