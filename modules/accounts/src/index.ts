import { defineModule } from "@evmcrispr/sdk";
import { commands, helpers } from "./_generated";
import { actions } from "./actions";

export default class Accounts extends defineModule({
  name: "accounts",
  commands,
  helpers,
}) {
  static readonly actions = actions;
}
