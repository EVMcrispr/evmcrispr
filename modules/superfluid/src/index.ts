import { defineModule } from "@evmcrispr/sdk";
import { commands, configs, helpers } from "./_generated";
import { types } from "./argTypes";

export default class Superfluid extends defineModule({
  name: "superfluid",
  commands,
  helpers,
  types,
  configs,
}) {}
