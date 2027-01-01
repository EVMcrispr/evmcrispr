import { defineHelper, ErrorException, text as evmlText } from "@evmcrispr/sdk";
import type Std from "..";

export default defineHelper({
  name: "ipfs.get",
  description:
    "Fetch content from IPFS, verified against its CID, and return it as text.",
  returnType: "string",
  args: [
    {
      name: "cid",
      type: "string",
      description: "Content identifier to fetch",
    },
  ],
  async run(module: Std, { cid: { value: cid } }) {
    try {
      return evmlText(await module.ipfsResolver.text(String(cid)));
    } catch (err: unknown) {
      throw new ErrorException(
        `@ipfs.get: ${err instanceof Error ? err.message : err}`,
      );
    }
  },
});
