// Local setup only. Finalize the fixture transactions before either command runs.
import assert from "node:assert/strict";
import { leanSphincsProvider } from "@evmcrispr/viem-frames";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createEthereumJSBackend } from "../../../sim/src/lib/ethereumjs-backend";
import { createRevmBackend } from "../../../sim/src/lib/revm-backend";
import { type FrameMigrationReport, frameMigrationFixture } from "../../src";
import { leanSphincsTestSigner } from "../eels/signer";
import { applications } from "./migration-apps";
import { controls } from "./migration-controls";
import { localMigrationNode, migrationHost } from "./migration-host";
import { traceVerification } from "./migration-trace";

const adapter = leanSphincsProvider(await leanSphincsTestSigner());
const old = privateKeyToAccount(generatePrivateKey());
let forbidden = 0;
const refuse = async () => {
  forbidden++;
  throw Error("Host signing and sending are disabled");
};
const evidence = [];
const node = await localMigrationNode();
try {
  for (const route of [0, 1] as const) {
    const fixture = await migrationHost(node, route, old, adapter, refuse);
    const {
      ref: { account },
      pq,
      host,
      run,
      fork,
    } = fixture;
    const check = await applications(fixture, old);
    const prepared = await fixture.prepare();
    const { migration } = prepared;
    const exercise = await controls(fixture, prepared);
    const original = async () => ({
      header: (await host.rpc.getBlock()).hash,
      box: await host.rpc.getStorageAt({
        address: frameMigrationFixture.box,
        slot: "0x0",
      }),
      nonce: await host.rpc.getTransactionCount({ address: account }),
      balance: await host.rpc.getBalance({ address: account }),
      inspection: (await run(`print @frames:inspect(${account})`)).outputs,
    });
    const base = await original();
    assert.equal(base.header, migration.blockHash);
    assert.equal(base.inspection.length, 1);
    let reference;
    const { blockNumber } = migration;
    for (const [engine, command, create] of [
      ["revm", "migrate", createRevmBackend],
      ["ethereumjs", "rotate-key", createEthereumJSBackend],
    ] as const) {
      let final: Awaited<ReturnType<typeof fork>> | undefined;
      const { openFork, traces } = traceVerification(async (branch, n) => {
        const next = await fork(create, n);
        if (branch === "final") final = next;
        return next;
      });
      const before = await check((await fork(create, blockNumber))());
      const { outputs, actions } = await run(`frames:${command} ${account}`, {
        ...host,
        migration: { ...migration, openFork },
      });
      assert.deepEqual(actions, []);
      assert.equal(outputs.length, 1);
      const report: FrameMigrationReport = JSON.parse(outputs[0]);
      assert.equal(report.account, account);
      assert.equal(report.route, route);
      assert.equal(report.relayEligibility, "unknown");
      assert.equal(report.application, "unknown");
      assert.equal(report.automaticRetry, false);
      assert.deepEqual(
        report.steps.filter((s) => s.rolledBack).map((s) => s.stage),
        ["failed-init", "failed-restore"],
      );
      const [denied, ok] = report.steps.slice(-2);
      assert.equal(denied.stage, "old-denied");
      assert.equal(denied.proof, "verified");
      assert.equal(denied.authorization, "failed");
      assert.equal(denied.reason, "InvalidSelection");
      assert.equal(denied.execution, "not run");
      assert.equal(denied.fee, "0");
      assert.equal(denied.nonce, ok.nonce);
      assert.equal(ok.execution, "success");
      assert.equal(ok.authorization, "verified");
      assert.deepEqual(report.validators, [pq.validator]);
      assert.equal(report.batchResult, "7");
      assert.equal(traces.length, 15);
      for (const trace of traces) {
        assert.deepEqual(trace.reads, [account.toLowerCase()]);
        assert.deepEqual(trace.writes, []);
      }
      assert(final);
      const after = await check(final());
      assert.deepEqual(after, before);
      assert.deepEqual(before, {
        externalOwner: { safe: "accepted", permitAllowance: "123" },
        frameAccount: {
          safe: "empty revert",
          erc1271: "empty revert",
          permit: "ERC2612InvalidSigner",
          foreignUninstall: "Unauthorized",
        },
      });
      const checks = await exercise(create, command, final());
      assert.deepEqual(checks, {
        oldBatch: "7",
        stateGasOne: "reverted",
        executionGasOne: "reverted",
        replay: "stale nonce",
        directSender: route === 0 ? "transferred 9" : "full approval denied",
        refused: [
          "wrong signer",
          "failed restore",
          "changed probe",
          "changed header",
        ],
      });
      assert.deepEqual(await original(), base);
      const result = {
        report,
        traces,
        checks,
        before,
        after,
        baseUnchanged: true,
      };
      if (reference) assert.deepEqual(result, reference);
      reference = result;
      const json = JSON.stringify(result).toLowerCase();
      for (const field of [
        old.address,
        adapter.leanSphincsPublicKey(),
        ...migration.rawTransactions,
      ])
        assert(
          !json.includes(field.toLowerCase()),
          "Unexpected signer or signed transaction in evidence",
        );
      evidence.push({ engine, command, ...result });
    }
  }
  assert.equal(forbidden, 0);
  console.log(JSON.stringify(evidence));
} finally {
  node.kill();
}
