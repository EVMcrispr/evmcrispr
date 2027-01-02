import { address, defineHelper } from "@evmcrispr/sdk";
import type Giveth from "..";
import { fetchProject, getAnchor } from "../utils/graphql";

export default defineHelper({
  name: "anchor",
  experimental: true,
  description:
    "Resolve a Giveth project slug to its anchor contract on the current chain: the receiver of recurring donations, streamed with the superfluid module. Anchor contracts exist on Optimism and Base only.",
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
    return address(await getAnchor(project, await module.getChainId()));
  },
});
