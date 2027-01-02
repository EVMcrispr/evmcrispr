import { defineModule } from "@evmcrispr/sdk";
import { commands, helpers } from "./_generated";
import { types } from "./argTypes";
import type { CompileResult } from "./utils/solcLoader";

export default class Contracts extends defineModule({
  name: "contracts",
  commands,
  helpers,
  types,
}) {
  // Source URLs and their imports can change between runs.
  readonly compilations = new Map<string, Promise<CompileResult>>();
}
