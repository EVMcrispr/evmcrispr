import type { Module } from "@evmcrispr/sdk";
import { defineModule } from "@evmcrispr/sdk";
import { zeroAddress } from "viem";
import { commands, configs, events, helpers } from "./_generated";
import { types } from "./argTypes";

export { tokenSymbolArgType } from "./argTypes";
export { definitionFrom } from "./commands/def";
export { getChainNativeCurrency, resolveToken } from "./helpers/token";
export {
  checkModuleDeclaration,
  IPFS_FROM_RE,
  isModuleDefNode,
  moduleDeclaration,
  validModuleName,
} from "./utils/evmlModules";
export { commands, helpers };
export const constants = { ZERO_ADDRESS: zeroAddress };

export default class Std extends defineModule({
  name: "std",
  commands,
  helpers,
  types,
  constants,
  configs,
  events,
}) {
  get modules(): Module[] {
    return this.context.modules;
  }
}
