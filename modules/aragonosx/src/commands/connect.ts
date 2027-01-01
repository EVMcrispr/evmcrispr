import type { Action, BlockExpressionNode } from "@evmcrispr/sdk";
import {
  defineCommand,
  ErrorException,
  passedOnContext,
  passOn,
} from "@evmcrispr/sdk";
import type AragonOSx from "..";
import { loadDao } from "../dao";

export default defineCommand({
  smartSupport: {
    kind: "static",
    reason:
      "DAO selection and ABI discovery happen at build time; the block expands into the surrounding execution context.",
  },
  name: "connect",
  description:
    "Connect to an Aragon OSx DAO and execute commands within its context.",
  createsBatchContext: true,
  args: [
    {
      name: "dao",
      type: "dao",
      description:
        "DAO address or ENS subdomain (e.g. `mydao` for mydao.dao.eth)",
    },
    {
      name: "block",
      type: "block",
      description: "Commands to execute in DAO context",
    },
  ],
  async run(
    module: AragonOSx,
    { dao: daoAddressOrNameArg, block },
    { interpreters },
  ) {
    const daoAddressOrName = String(daoAddressOrNameArg);

    const { interpretNode } = interpreters;

    if (module.currentDAO) {
      throw new ErrorException(
        'nested "connect" commands are not supported; use sequential top-level connect blocks and `set $var` to share values',
      );
    }

    const dao = await loadDao(module, daoAddressOrName);

    let actions: Action[];
    try {
      actions = (await interpretNode(block as BlockExpressionNode, {
        blockInitializer: async () => {
          module.setCurrentDAO(dao);
        },
        batchContext: await passedOnContext(module, interpreters, "connect"),
      })) as Action[];
    } finally {
      module.clearCurrentDAO();
    }

    return passOn(actions);
  },
});
