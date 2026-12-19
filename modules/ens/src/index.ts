import { defineModule } from "@evmcrispr/sdk";
import { commands, events, helpers } from "./_generated";
import { types } from "./argTypes";

export default class Ens extends defineModule({
  name: "ens",
  commands,
  helpers,
  types,
  events,
}) {}
