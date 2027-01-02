import { address, defineHelper } from "@evmcrispr/sdk";
import type Giveth from "..";
import { fetchProject, getRecipientAddress } from "../utils/graphql";

export default defineHelper({
  name: "project",
  description:
    "Resolve a Giveth project slug to its donation recipient address on the current chain.",
  returnType: "address",
  args: [
    {
      name: "slug",
      type: "giveth-project",
      description: "Giveth project slug",
    },
  ],
  async run(module: Giveth, { slug: slugArg }) {
    const slug = String(slugArg);

    const project = await fetchProject(module, slug);
    return address(
      await getRecipientAddress(project, await module.getChainId()),
    );
  },
});
