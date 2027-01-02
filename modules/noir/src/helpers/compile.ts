import { defineHelper, text } from "@evmcrispr/sdk";
import type Noir from "..";
import { compileNoirCached } from "../utils/noir";

export default defineHelper({
  name: "compile",
  description:
    "Compile Noir source in-place and return the compiled program artifact as JSON (the nargo target/*.json shape, debug payload stripped), ready to host and prove later with noir:prove --artifact. Single-file circuits with the stdlib only; shares the compile cache with the other @noir helpers and noir:prove --noir.",
  returnType: "string",
  args: [
    {
      name: "source",
      type: "string",
      description: "Noir source code, or a http(s)/ipfs URL to fetch it from",
    },
  ],
  async run(module: Noir, { source: { value: source } }, { report }) {
    const { artifactJson } = await compileNoirCached(String(source), {
      report,
      fetchIpfs: (cidPath) => module.ipfsResolver.bytes(cidPath),
    });
    return text(artifactJson);
  },
});
