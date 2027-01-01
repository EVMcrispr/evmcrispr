import assert from "node:assert/strict";
import type { ModuleActionSimCtx } from "@evmcrispr/sdk";
import { finalizeProofFrameTransaction } from "@evmcrispr/viem-frames";
import { toFunctionSelector, zeroHash } from "viem";
import {
  type FrameMigration,
  frameMigrationFixture,
  proofReview,
  simulateProofFrameTransaction,
} from "../../src";
import { leanSphincsTestSigner } from "../eels/signer";
import type { MigrationHost } from "./migration-host";

type Prepared = Awaited<ReturnType<MigrationHost["prepare"]>>;
const { box } = frameMigrationFixture;

// Sign controls outside the fork. Reuse the final executor payload and test
// a shortfall in each budget separately.
export async function controls(
  { host, run, sign, fork, pq }: MigrationHost,
  { migration, steps, rawTransactions }: Prepared,
) {
  const { batch, blockNumber } = migration;
  const { account, route } = batch.selection;
  const review = (limits: { gas?: bigint; stateGas?: bigint } = {}) =>
    proofReview({
      ...batch,
      verifyGas: 78000n,
      body: [{ ...batch.body[0], ...limits }],
    });
  const original = review();
  const originalRaw = await sign(original, "secp256k1");
  const limited = await Promise.all(
    [review({ stateGas: 1n }), review({ gas: 1n })].map(async (request) => ({
      request,
      rawTransaction: await sign(request, "secp256k1"),
    })),
  );
  const last = steps.at(-1)!;
  assert.equal(last.stage, "batch");
  assert.deepEqual(
    original.request.frames.slice(2),
    last.review.request.frames.slice(2),
  );

  // Deliberately omit the route-1 execute wrapper. Exercise the account's
  // on-chain restriction independently of the composer's route check.
  const target = "0x1111111111111111111111111111111111111111";
  const direct = proofReview({
    ...batch,
    verifyGas: 78000n,
    selection: {
      ...batch.selection,
      route: 0,
      scheme: "leanSPHINCS",
      validator: pq.validator,
      validatorCodeHash: pq.profile.validators[0].codeHash,
      signer: pq.initData,
    },
    nonce: batch.nonce + 4n,
    body: [
      {
        mode: "sender",
        target,
        value: 9n,
        data: "0x",
        gas: 75000n,
        stateGas: 200000n,
      },
    ],
  });
  const directRaw = await sign(direct, "leanSPHINCS");
  const other = await leanSphincsTestSigner("other");
  async function wrong(stage: "prove" | "restore") {
    const i = steps.findIndex(
      (s) => s.branch === "recovery" && s.stage === stage,
    );
    assert(i >= 0);
    const review = steps[i].review;
    const altered = [...rawTransactions];
    altered[i] = finalizeProofFrameTransaction(review, [
      await other.sign(`${review.sigHash}00000000`),
    ]).rawTransaction;
    return altered;
  }
  const wrongSigner = await wrong("prove");
  const failedRestore = await wrong("restore");

  return async (
    create: Parameters<MigrationHost["fork"]>[0],
    command: string,
    final: ModuleActionSimCtx,
  ) => {
    const fresh = () => fork(create, blockNumber);
    const next = await fresh();
    const initial = await simulateProofFrameTransaction(original, next(), {
      rawTransaction: originalRaw,
    });
    assert.equal(initial.authorization, "verified");
    assert.equal(initial.execution, "success");
    const readBox = async (sim: ModuleActionSimCtx) => {
      const r = await sim.call({
        caller: account,
        to: box,
        value: 0n,
        data: toFunctionSelector("get()"),
        gas: 99000n,
        isStatic: true,
      });
      assert(r.success);
      return BigInt(r.returnData);
    };
    const oldBatch = String(await readBox(next()));
    await assert.rejects(
      simulateProofFrameTransaction(original, next(), {
        rawTransaction: originalRaw,
      }),
      /Stale proof review nonce/,
    );
    const limits = [];
    for (const { request, rawTransaction } of limited) {
      const low = await fresh();
      const result = await simulateProofFrameTransaction(request, low(), {
        rawTransaction,
      });
      assert.equal(result.authorization, "verified");
      assert.equal(await readBox(low()), 0n);
      assert.equal(await low().getNonce(account), batch.nonce + 1n);
      limits.push(result.execution);
    }
    assert.equal(await final.getNonce(account), direct.request.nonce);
    const balance = await final.getBalance(account);
    const before = await final.getBalance(target);
    const call = final.call;
    final.call = async (q) => {
      const result = await call(q);
      if (route === 1 && q.isStatic) {
        assert.equal(result.returnData, toFunctionSelector("OpcodeFailure()"));
        assert.deepEqual(
          result.steps?.map((s) => s.opcode),
          [0xb4, 0xaa],
        );
      }
      return result;
    };
    const transfer = simulateProofFrameTransaction(direct, final, {
      rawTransaction: directRaw,
      verifyLeanSphincs: host.verifyLeanSphincs,
    });
    if (route === 1) {
      await assert.rejects(transfer, /failed to confirm HASCLAIM and APPROVE/);
      assert.equal(await final.getBalance(target), before);
      assert.equal(await final.getNonce(account), direct.request.nonce);
      assert.equal(await final.getBalance(account), balance);
    } else {
      const receipt = await transfer;
      assert.equal(receipt.execution, "success");
      assert.equal(receipt.authorization, "verified");
      assert.equal(await final.getBalance(target), before + 9n);
      assert.equal(
        (await final.getBalance(account)) + receipt.fee + 9n,
        balance,
      );
    }

    const refused: string[] = [];
    async function reject(
      name: string,
      changes: Partial<FrameMigration>,
      error: RegExp,
    ) {
      const branches: string[] = [];
      const openFork: FrameMigration["openFork"] = async (branch) => {
        branches.push(branch);
        const next = await fresh();
        if (branch !== "recovery" || name !== "changed probe") return next;
        return () => {
          const sim = next();
          const getCode = sim.getCode;
          sim.getCode = async (address) =>
            address.toLowerCase() === box ? "0x00" : getCode(address);
          return sim;
        };
      };
      await assert.rejects(
        run(`frames:${command} ${account}`, {
          ...host,
          migration: { ...migration, ...changes, openFork },
        }),
        error,
      );
      assert.deepEqual(
        branches,
        name === "changed header" ? [] : ["control", "recovery"],
      );
      refused.push(name);
    }
    await reject(
      "wrong signer",
      { rawTransactions: wrongSigner },
      /failed at prove/,
    );
    await reject(
      "failed restore",
      { rawTransactions: failedRestore },
      /failed at restore/,
    );
    await reject("changed probe", {}, /Changed executor or probe code/);
    await reject("changed header", { blockHash: zeroHash }, /snapshot moved/);
    return {
      oldBatch,
      stateGasOne: limits[0],
      executionGasOne: limits[1],
      replay: "stale nonce",
      directSender: route === 0 ? "transferred 9" : "full approval denied",
      refused,
    };
  };
}
