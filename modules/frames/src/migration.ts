import type { ModuleActionSimCtx } from "@evmcrispr/sdk";
import {
  COMPOSABLE_EXECUTOR_ADDRESS as executor,
  SMART_EXECUTOR_CODE_HASH,
  SMART_STORAGE_CODE_HASH,
  COMPOSABLE_STORAGE_ADDRESS as storage,
} from "@evmcrispr/sdk/onchain";
import { finalizeProofFrameTransaction } from "@evmcrispr/viem-frames";
import {
  type Address,
  encodeAbiParameters,
  encodeFunctionData,
  type Hex,
  isAddressEqual,
  keccak256,
  toFunctionSelector,
  zeroAddress,
} from "viem";
import {
  secp256k1FrameValidatorAddress as old,
  leanSphincsFrameValidatorAddress as pq,
} from "./addresses";
import { frameAccount8286Abi as abi } from "./contracts/artifacts";
import type { FrameAccountHost, FrameMigration } from "./frame-action";
import {
  buildMigration,
  checkHeader,
  checkSnapshot,
  frameMigrationFixture,
  MigrationError,
  requireMigration,
} from "./migration-plan";
import { simulateProofFrameTransaction } from "./simulate/proof";
import {
  InvalidSelection,
  referenceValidation,
} from "./simulate/proof-opcodes";

type Plan = Awaited<ReturnType<typeof buildMigration>>;
type Step = Plan["steps"][number];

export function snapshotMigration(input?: FrameMigration) {
  if (!input) return;
  try {
    const {
      openFork,
      batch,
      blockNumber,
      blockHash,
      timestamp,
      baseFee,
      rawTransactions,
    } = input;
    return {
      openFork,
      ...structuredClone({
        batch,
        blockNumber,
        blockHash,
        timestamp,
        baseFee,
        rawTransactions,
      }),
    };
  } catch {
    throw new MigrationError("Invalid signed migration rehearsal inputs");
  }
}

async function checkState(
  sim: ModuleActionSimCtx,
  plan: Plan,
  validators: Address[],
  route: number,
  expectedBox: bigint,
) {
  const account = plan.steps[0].review.request.sender;
  const { box } = frameMigrationFixture;
  async function check(data: Hex, expected: Hex, to = account) {
    const result = await sim.call({
      caller: zeroAddress,
      to,
      data,
      value: 0n,
      isStatic: true,
      gas: 300000n,
    });
    requireMigration(
      result.success && result.returnData === expected.toLowerCase(),
      "Unexpected migration postcondition on fork",
    );
  }
  await check(
    encodeFunctionData({ abi, functionName: "getFrameValidators" }),
    encodeAbiParameters([{ type: "address[]" }], [validators]),
  );
  for (const validator of [old, pq]) {
    const active = validators.includes(validator);
    const config = validator === old ? plan.oldConfig : plan.publicKey;
    await check(
      encodeFunctionData({
        abi,
        functionName: "validatorConfig",
        args: [validator],
      }),
      encodeAbiParameters([{ type: "bytes" }], [active ? config : "0x"]),
    );
    await check(
      encodeFunctionData({
        abi,
        functionName: "isModuleInstalled",
        args: [11n, validator, "0x"],
      }),
      encodeAbiParameters([{ type: "bool" }], [active]),
    );
  }
  await check(
    encodeFunctionData({ abi, functionName: "executionRoute" }),
    encodeAbiParameters([{ type: "uint8" }], [route]),
  );
  await check(
    encodeFunctionData({ abi, functionName: "executorCount" }),
    encodeAbiParameters([{ type: "uint256" }], [1n]),
  );
  await check(
    encodeFunctionData({
      abi,
      functionName: "isModuleInstalled",
      args: [2n, executor, "0x"],
    }),
    encodeAbiParameters([{ type: "bool" }], [true]),
  );
  await check(
    toFunctionSelector("get()"),
    encodeAbiParameters([{ type: "uint256" }], [expectedBox]),
    box,
  );
}

async function checkCode(sim: ModuleActionSimCtx, plan: Plan) {
  // Both validators and their helpers must exist before the first installation.
  for (const pq of [false, true]) {
    const step = plan.steps.find((s) => (s.scheme === "leanSPHINCS") === pq)!;
    await referenceValidation(step.review, sim, pq);
  }
  const { seven, sevenRuntime, box, boxRuntime } = frameMigrationFixture;
  requireMigration(
    keccak256(await sim.getCode(executor)) === SMART_EXECUTOR_CODE_HASH &&
      keccak256(await sim.getCode(storage)) === SMART_STORAGE_CODE_HASH &&
      (await sim.getCode(seven)) === sevenRuntime &&
      (await sim.getCode(box)) === boxRuntime,
    "Changed executor or probe code on fork",
  );
}

async function runStep(
  step: Step,
  sim: ModuleActionSimCtx,
  rawTransaction: Hex,
  options: Pick<FrameAccountHost, "verifyLeanSphincs" | "signal">,
) {
  const { stage, branch, scheme, review, outcome, validators } = step;
  const record = {
    stage,
    branch,
    scheme,
    validator: scheme === "leanSPHINCS" ? pq : old,
    proof: "verified" as const,
    txHash: review.txHash,
    nonce: String(review.request.nonce),
    validators,
    relayEligibility: "unknown" as const,
  };
  const receipt = await simulateProofFrameTransaction(review, sim, {
    rawTransaction,
    ...options,
  }).catch((error) => {
    if (outcome === "denied" && error instanceof InvalidSelection) return error;
    throw new MigrationError(`Signed proof or execution failed at ${stage}`);
  });
  // The simulator checks the signature and nonce before VERIFY. Only the
  // pinned account's InvalidSelection revert confirms the expected denial.
  if (receipt instanceof InvalidSelection)
    return {
      ...record,
      authorization: "failed",
      reason: "InvalidSelection",
      execution: "not run",
      fee: "0",
      rolledBack: false,
    } as const;
  const rollback = outcome === "rollback";
  requireMigration(
    receipt?.authorization === "verified" &&
      receipt.validation.approve === 3 &&
      receipt.validation.hasClaim === true &&
      receipt.execution === (rollback ? "reverted" : "success") &&
      outcome !== "denied" &&
      (!rollback ||
        (receipt.frameReceipts[2].status === "success" &&
          receipt.frameReceipts[2].rolledBack &&
          receipt.frameReceipts[3].status === "reverted" &&
          !receipt.logs.length)),
    `Unexpected signed migration result at ${stage}`,
  );
  return {
    ...record,
    authorization: receipt.authorization,
    execution: receipt.execution,
    fee: String(receipt.fee),
    rolledBack: rollback,
    hasClaim: true,
    approve: 3,
  } as const;
}

export type FrameMigrationReport = Awaited<
  ReturnType<typeof rehearseFrameMigration>
>;

/** Rebuild all reviews from trusted deployment pins and run signed bytes locally.
 * No signing, sending, callback-based approval or preview path. */
export async function rehearseFrameMigration(
  host: FrameAccountHost,
  {
    chainId,
    account,
    signal: requestSignal,
  }: { chainId: number; account: Address; signal?: AbortSignal },
) {
  const signal =
    host.signal && requestSignal
      ? AbortSignal.any([host.signal, requestSignal])
      : (host.signal ?? requestSignal);
  const { verifyLeanSphincs, rpc } = host;
  try {
    signal?.throwIfAborted();
    const migration = snapshotMigration(host.migration);
    requireMigration(
      migration &&
        typeof migration.openFork === "function" &&
        typeof verifyLeanSphincs === "function" &&
        Array.isArray(migration.rawTransactions),
      "Expected a dedicated signed migration rehearsal host",
    );
    const { batch, rawTransactions, blockNumber, openFork }: FrameMigration =
      migration;
    const {
      selection: { route },
    } = batch;
    requireMigration(
      chainId === batch.selection.chainId &&
        isAddressEqual(account, batch.selection.account),
      "Migration chain or account differs from review",
    );
    const plan = await buildMigration(host, batch, signal);
    checkSnapshot(plan.header, migration);
    const { blockHash, timestamp, baseFee } = plan.header;
    requireMigration(
      rawTransactions.length === plan.steps.length,
      "Expected all signed migration steps",
    );
    // Match canonical encodings in full before opening any fork. The simulator
    // then checks each signature and performs actual on-fork validation.
    try {
      for (const [i, step] of plan.steps.entries()) {
        const rawTransaction: Hex = rawTransactions[i];
        requireMigration(
          typeof rawTransaction === "string",
          "Missing signed input",
        );
        finalizeProofFrameTransaction(step.review, rawTransaction);
      }
    } catch {
      throw new MigrationError(
        "Invalid or reordered signed migration transactions",
      );
    }
    const used = new WeakSet<ModuleActionSimCtx>();
    const steps = [];
    for (const branch of ["control", "recovery", "final"] as const) {
      signal?.throwIfAborted();
      const next = await openFork(branch, blockNumber, signal);
      function context() {
        signal?.throwIfAborted();
        const sim = next();
        requireMigration(
          !used.has(sim),
          "A fresh fork context is required for every transaction and inspection",
        );
        used.add(sim);
        requireMigration(
          sim.chainId === chainId &&
            sim.blockNumber === blockNumber &&
            sim.blockHash === blockHash &&
            sim.timestamp === timestamp &&
            sim.baseFee === baseFee,
          "Wrong fork chain or snapshot",
        );
        return sim;
      }
      const initial = context();
      await checkCode(initial, plan);
      await checkState(initial, plan, [old], route, 0n);
      let balance = plan.balance;
      let nonce = batch.nonce;
      for (const [i, step] of plan.steps.entries()) {
        if (step.branch !== branch) continue;
        const sim = context();
        requireMigration(
          (await sim.getBalance(account)) === balance &&
            (await sim.getNonce(account)) === nonce,
          "Changed fork balance or nonce",
        );
        const result = await runStep(step, sim, rawTransactions[i], {
          signal,
          verifyLeanSphincs,
        });
        balance -= BigInt(result.fee);
        if (result.authorization === "verified") nonce++;
        const after = context();
        requireMigration(
          (await after.getBalance(account)) === balance &&
            (await after.getNonce(account)) === nonce,
          "Incorrect migration fee or nonce effects",
        );
        await checkState(
          after,
          plan,
          step.validators,
          route,
          step.stage === "batch" ? 7n : 0n,
        );
        steps.push(result);
      }
    }
    await checkHeader(rpc, plan.header, signal);
    signal?.throwIfAborted();
    return {
      rehearsal: true,
      chainId,
      blockNumber: String(blockNumber),
      blockHash,
      timestamp: String(timestamp),
      baseFee: String(baseFee),
      account,
      payer: account,
      route,
      steps,
      initialValidators: [old],
      validators: [pq],
      executor,
      executorCount: "1",
      batchResult: "7",
      protocol: {
        kind: "contract",
        originalKey: "not-applicable",
        eip7851: "unverified",
        eip8151: "unverified",
      },
      recovery: "Reinstatement requires a surviving leanSPHINCS authority",
      residualRisk:
        "The installed executor retains authority. Other ECDSA paths and application compatibility are unverified.",
      application: "unknown",
      relayEligibility: "unknown",
      automaticRetry: false,
    } as const;
  } catch (error) {
    if (signal?.aborted) throw Error("Migration cancelled");
    if (error instanceof MigrationError) throw error;
    throw Error("Migration fork, snapshot or reference profile check failed");
  }
}
