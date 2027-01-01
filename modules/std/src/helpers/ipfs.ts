import { defineHelper, ErrorException, text as evmlText } from "@evmcrispr/sdk";
import type Std from "..";

const IPFS_VAR_NAME = "ipfsJwt";

export default defineHelper({
  name: "ipfs",
  description: "Upload text content to IPFS and return the CID.",
  returnType: "string",
  args: [
    {
      name: "text",
      type: "string",
      description: "Content to upload",
    },
  ],
  async run(module: Std, { text: { value: text } }, { interpreters }) {
    if (module.context.preview)
      throw new ErrorException("An IPFS upload cannot run while editing");
    const { signal } = module.context;
    signal?.throwIfAborted();
    if (interpreters.simulation) {
      const cid = await module.ipfsResolver.textCid(text);
      module.offchain.set(`std:ipfs:${cid}`, text);
      return evmlText(cid);
    }
    if (module.context.dryRun)
      throw new ErrorException(
        "An IPFS upload cannot run during a dry run. Use simulate() for a local CID or execute the script to upload.",
      );
    const jwt = module.getConfigBinding(IPFS_VAR_NAME);

    if (!jwt) {
      throw new ErrorException(
        `${module.buildConfigVar(
          IPFS_VAR_NAME,
        )} is not defined. Go to pinata.cloud and obtain your API key, please`,
      );
    }

    // pinFileToIPFS stores the text byte-exact (unlike pinJSONToIPFS, which
    // JSON-encodes the content), so @ipfs.get(@ipfs(text)) round-trips.
    const body = new FormData();
    body.append(
      "file",
      new Blob([String(text)], { type: "text/plain" }),
      "evmcrispr-file",
    );
    body.append("pinataOptions", JSON.stringify({ cidVersion: 0 }));
    body.append(
      "pinataMetadata",
      JSON.stringify({
        name: "evmcrispr-file",
        keyvalues: { type: "evmcrispr/text", version: "1" },
      }),
    );

    try {
      return evmlText(
        await module.ipfsResolver.pin(body, { jwt: String(jwt), signal }),
      );
    } catch (error) {
      signal?.throwIfAborted();
      throw new ErrorException(
        `an error occurred while uploading data to IPFS: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  },
});
