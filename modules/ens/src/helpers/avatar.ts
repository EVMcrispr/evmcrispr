import { defineHelper, HelperFunctionError, text } from "@evmcrispr/sdk";
import { normalize } from "viem/ens";
import type Ens from "..";
import { avatarInTime, ensClient } from "../utils";

export default defineHelper({
  name: "avatar",
  batchable: false,
  description: "Avatar URI of an ENS name.",
  returnType: "string",
  args: [
    {
      name: "name",
      type: "string",
      description: "ENS name (e.g. vitalik.eth)",
    },
  ],
  async run(module: Ens, { name: { value: name } }, { node }) {
    const client = await ensClient(module);
    const avatar = await avatarInTime(
      client.getEnsAvatar({ name: normalize(name) }),
      name,
    );
    if (!avatar) {
      throw new HelperFunctionError(node, `no avatar found for ${name}`);
    }
    return text(avatar);
  },
});
