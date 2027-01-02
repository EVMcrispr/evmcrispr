import { defineModule } from "@evmcrispr/sdk";
import { chains, commands, configs, helpers } from "./_generated";
import { types } from "./argTypes";

export default class Eez extends defineModule({
  name: "eez",
  commands,
  helpers,
  types,
  configs,
  chains,
  /** Composes calls through EEZ proxies inside `sim:fork`. */
  relays: async () => [(await import("./utils/forkComposer")).eezRelay],
}) {}
