import { defineModule } from "@evmcrispr/sdk";
import { commands, helpers } from "./_generated";
import { types } from "./argTypes";

export default class Bridges extends defineModule({
  name: "bridges",
  commands,
  helpers,
  types,
  relays: async () =>
    Object.values((await import("./adapters/registry")).ADAPTERS).map(
      (adapter) => adapter.relay,
    ),
}) {}
