import { defineModule } from "@evmcrispr/sdk";
import { commands, helpers } from "./_generated";
import { actions } from "./actions";
import { snapshot } from "./native";
import type { NativeConfig } from "./native-types";

export default class Accounts extends defineModule({
  name: "accounts",
  commands,
  helpers,
}) {
  static readonly actions = actions;
  readonly native?: NativeConfig;
}

export type * from "./native-types";

export function nativeReader(config: NativeConfig): typeof Accounts {
  const native = snapshot(config);
  return class extends Accounts {
    override readonly native = native;
    static override readonly actions: typeof actions = {
      ...actions,
      userOperation: {
        ...actions.userOperation,
        async send() {
          throw Error("ERC-4337 requires a separate host");
        },
      },
    };
  };
}
export {
  createNativeHost,
  type NativeHost,
  recoverNative,
} from "./native-host";
