import { defineHelper, normalizeEnsName, text } from "@evmcrispr/sdk";
import type Ens from "..";

export default defineHelper({
  name: "normalize",
  description: "Normalize an ENS name per ENSIP-15.",
  returnType: "string",
  args: [
    { name: "name", type: "string", description: "ENS name to normalize" },
  ],
  async run(_: Ens, { name: { value: name } }) {
    return text(normalizeEnsName(name));
  },
});
