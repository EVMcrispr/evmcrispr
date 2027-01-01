import { address, defineHelper } from "@evmcrispr/sdk";
import type Std from "..";

export default defineHelper({
  name: "me",
  description: "Connected wallet address.",
  returnType: "address",
  args: [],
  async run(module: Std) {
    return address(await module.getConnectedAccount(true));
  },
});
