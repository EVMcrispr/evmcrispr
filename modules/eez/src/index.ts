import { defineModule } from "@evmcrispr/sdk";
import { chains, commands, configs, helpers } from "./_generated";
import { types } from "./argTypes";
import { eezForkComposer } from "./utils/forkComposer";

export default class Eez extends defineModule({
  name: "eez",
  commands,
  helpers,
  types,
  configs,
  chains,
}) {
  /** Composes calls through EEZ proxies inside `sim:fork`. */
  readonly forkComposer = eezForkComposer;
}
