import {
  defineHelper,
  ErrorException,
  address as evmlAddress,
} from "@evmcrispr/sdk";
import type AragonOS from "..";
import { getKernel } from "../dao";

export default defineHelper({
  name: "nextApp",
  description:
    "Predict the address of the next app to be installed in the DAO.",
  returnType: "address",
  args: [
    {
      name: "offset",
      type: "number",
      optional: true,
      description: "Nonce offset from next install",
    },
  ],
  async run(module: AragonOS, { offset = 0 }) {
    const dao = module.currentDAO;
    if (!dao) {
      throw new ErrorException(
        '@nextApp must be used within a "connect" command',
      );
    }

    const kernel = getKernel(dao);

    return evmlAddress(
      await module.predictNextAddress(kernel.address, Number(offset ?? 0)),
    );
  },
});
