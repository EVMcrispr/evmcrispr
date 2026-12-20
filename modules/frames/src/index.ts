import { defineModule } from "@evmcrispr/sdk";
import { chains, commands, configs, helpers } from "./_generated";
import { actions } from "./actions";
import type { FrameAccountHost, FrameAccountReads } from "./frame-action";
import { configured } from "./proof-account";
import { sendProofAction } from "./send";

export default class Frames extends defineModule({
  name: "frames",
  commands,
  helpers,
  configs,
  chains,
}) {
  /** The actions the module sends: `frames:tx`'s frame transaction. */
  static readonly actions = actions;
  /** How many `frames:tx` blocks are being interpreted right now. */
  depth = 0;
  readonly frameAccounts?: FrameAccountReads;
}

export {
  FRAME_ACCOUNT_DOMAIN_NAME,
  frameAccountTypedData,
  sendAccountFrameTransaction,
} from "./account";
export { frameAction } from "./actions";
export {
  leanSphincsFrameValidatorAddress,
  referenceFrameAccount,
  referenceLeanSphincsAccount,
  secp256k1FrameValidatorAddress,
} from "./addresses";
export {
  frameAccountAbi,
  frameAccountFactoryAbi,
  frameSponsorAbi,
} from "./contracts/artifacts";
export { describeFrameAction } from "./describe";
export type {
  FrameAccountHost,
  FrameActionData,
  FrameModuleAction,
  FrameSpec,
  ProofActionData,
} from "./frame-action";

/** Register per-host frame accounts without changing another EVML registry. */
export function withFrameAccounts(input: FrameAccountHost): typeof Frames {
  const host = {
    ...input,
    profiles: structuredClone(input.profiles),
    deployment: structuredClone(input.deployment),
    leanSphincsPublicKey:
      typeof input.provider === "function" &&
      typeof input.verifyLeanSphincs === "function"
        ? input.leanSphincsPublicKey
        : undefined,
  };
  return class extends Frames {
    override readonly frameAccounts = {
      profiles: host.profiles,
      leanSphincsPublicKey: host.leanSphincsPublicKey,
      rpc: host.rpc,
      deployment: host.deployment,
    };
    static override readonly actions: typeof actions = {
      frame: {
        ...actions.frame,
        async send(action, ctx) {
          if (configured(host, action.from))
            throw Error("Configured ERC-8286 account requires proof frames");
          return actions.frame.send(action, ctx);
        },
      },
      erc8286: {
        ...actions.erc8286,
        send: (action, ctx) => sendProofAction(action, ctx, host),
      },
    };
  };
}
