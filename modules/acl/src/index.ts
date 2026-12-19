import { defineModule } from "@evmcrispr/sdk";
import { commands, events, helpers } from "./_generated";

export default class Acl extends defineModule({
  name: "acl",
  commands,
  helpers,
  events,
}) {}
