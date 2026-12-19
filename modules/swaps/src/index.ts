import { defineModule } from "@evmcrispr/sdk";
import { commands, configs, helpers } from "./_generated";

export default class Swaps extends defineModule({
  name: "swaps",
  commands,
  helpers,
  configs,
}) {}
