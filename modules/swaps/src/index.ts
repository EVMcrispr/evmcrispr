import { defineModule } from "@evmcrispr/sdk";
import { commands, configs, helpers } from "./_generated";

export default class Swaps extends defineModule(
  "swaps",
  commands,
  helpers,
  undefined,
  undefined,
  configs,
) {}
