import {
  type Address,
  type CommandExpressionNode,
  defineModule,
  type ModuleAction,
} from "@evmcrispr/sdk";
import { commands, configs, helpers } from "./_generated";
import { actions, stageProofSimulation } from "./actions";
import type { Devnet0FixtureConfig } from "./devnet0-fixture";
import type {
  FrameAccountHost,
  FrameAccountReads,
  ProofActionData,
} from "./frame-action";
import {
  type FrameMigrationReport,
  rehearseFrameMigration,
  snapshotMigration,
} from "./migration";
import { sendProofAction } from "./send";

export default class Frames extends defineModule({
  name: "frames",
  commands,
  helpers,
  configs,
}) {
  /** The actions the module sends: `frames:tx`'s frame transaction. */
  static readonly actions = actions;
  /** How many `frames:tx` blocks are being interpreted right now. */
  depth = 0;
  /** Only the sole top-level statement of a configured proof transaction may change validators. */
  validatorContext?: { node: CommandExpressionNode; account: Address };
  readonly frameAccounts?: FrameAccountReads;
  readonly devnet0Fixture?: Devnet0FixtureConfig;
  rehearseMigration?(account: Address): Promise<FrameMigrationReport>;
  stageSimulation?(action: ModuleAction<ProofActionData>): void;
}

export {
  leanSphincsFrameValidatorAddress,
  referenceFrameAccount,
  referenceLeanSphincsAccount,
  secp256k1FrameValidatorAddress,
} from "./addresses";
export type {
  FrameAccountHost,
  FrameMigration,
  FrameSpec,
  MigrationSnapshot,
  ProofActionData,
} from "./frame-action";
export {
  frameMigrationFixture,
  type MigrationBranch,
  prepareFrameMigration,
} from "./migration-plan";
export { proofReview } from "./proof-account";
export {
  type ProofSimulationOptions,
  simulateProofFrameTransaction,
} from "./simulate/proof";
export {
  decodeValidatorChange,
  encodeValidatorChange,
  type ValidatorChange,
} from "./validator-change";
export { type FrameMigrationReport, rehearseFrameMigration };

/** Register per-host frame accounts without changing another EVML registry. */
export function withFrameAccounts(input: FrameAccountHost): typeof Frames {
  const host = {
    ...input,
    migration: snapshotMigration(input.migration),
    simulation:
      input.simulation === undefined
        ? undefined
        : { rawTransaction: input.simulation?.rawTransaction },
    profiles: structuredClone(input.profiles),
    deployment: structuredClone(input.deployment),
    leanSphincsPublicKey:
      typeof input.provider === "function" &&
      typeof input.verifyLeanSphincs === "function"
        ? input.leanSphincsPublicKey
        : undefined,
  };
  return class extends Frames {
    override async rehearseMigration(account: Address) {
      return rehearseFrameMigration(host, {
        account,
        chainId: await this.getChainId(),
        signal: this.context.signal,
      });
    }
    override stageSimulation(action: ModuleAction<ProofActionData>) {
      const signal =
        host.signal && this.context.signal
          ? AbortSignal.any([host.signal, this.context.signal])
          : (host.signal ?? this.context.signal);
      stageProofSimulation(action, {
        ...host.simulation,
        verifyLeanSphincs: host.verifyLeanSphincs,
        signal,
      });
    }
    override readonly frameAccounts = {
      profiles: host.profiles,
      leanSphincsPublicKey: host.leanSphincsPublicKey,
      rpc: host.rpc,
      deployment: host.deployment,
    };
    static override readonly actions: typeof actions = {
      erc8286: {
        ...actions.erc8286,
        send: (action, ctx) => sendProofAction(action, ctx, host),
      },
    };
  };
}

export { devnet0AccountReview } from "./devnet0-account";
export {
  checkDevnet0Action,
  type Devnet0FixtureConfig,
  fixtureReview,
  snapshotDevnet0Fixture,
  verifyFixtureNetwork,
} from "./devnet0-fixture";
export { devnet0FrameAccount } from "./devnet0-validator";
export {
  type Devnet0FixtureContext,
  fixtureOperations,
} from "./fixture-delivery";
export {
  createFrameHost,
  type Devnet0FixtureAdapter,
  devnet0FixtureReader,
  type FrameAdapter,
  type FrameConfig,
  type FrameContext,
  type FrameHost,
  type FramePreparation,
  type FrameStatus,
  frameReader,
  recoverFrame,
} from "./fixture-host";
export type { LocalFrameConfig } from "./local-config";
export {
  createLocalFrameHost,
  type LocalFrameAdapter,
  type LocalFrameHost,
  type LocalFramePreparation,
  localFrameReader,
} from "./local-host";
export {
  type LocalFrameContext,
  type LocalFrameStatus,
  recoverLocalFrame,
} from "./local-status";
export {
  finalizeThresholdTransaction,
  reviewThresholdTransaction,
  type ThresholdDeployment,
  type ThresholdIntent,
  type ThresholdReview,
} from "./policy";
export {
  encodeThresholdPolicy,
  type ThresholdAccount,
  type ThresholdPolicy,
  thresholdAccount,
} from "./policy-config";
export { simulateDevnet0Transaction } from "./simulate/proof";
export {
  checkTreasuryBatch,
  finalizeTreasuryBatch,
  type RecipientGrant,
  type RecipientReview,
  reviewTreasuryBatch,
  type TreasuryGrant,
  type TreasuryIntent,
  type TreasuryReview,
  treasuryModuleAction,
} from "./treasury";
