import {
  defineHelper,
  ErrorException,
  address as evmlAddress,
} from "@evmcrispr/sdk";
import type AragonOSx from "..";

export default defineHelper({
  name: "dao",
  description: "Resolve the connected DAO to its address.",
  returnType: "address",
  args: [],
  async run(module: AragonOSx) {
    const dao = module.currentDAO;

    if (!dao) {
      throw new ErrorException(
        '@dao() must be used within a "connect" command',
      );
    }

    return evmlAddress(dao.address);
  },
});
