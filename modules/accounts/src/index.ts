import { defineModule } from "@evmcrispr/sdk";
import { helpers } from "./_generated";

export default class Accounts extends defineModule({
  name: "accounts",
  helpers,
}) {}
