import { afterAll, beforeAll, expect, it } from "bun:test";
import {
  COMPOSABLE_EXECUTOR_ADDRESS as executor,
  lowerSmartBatch,
  COMPOSABLE_STORAGE_ADDRESS as storage,
} from "@evmcrispr/sdk/onchain";
import type { LocalNode } from "@evmcrispr/test-utils";
import { createEvml, Interpreter } from "@evmcrispr/test-utils/evml";
import {
  finalizeProofFrameTransaction,
  leanSphincs,
  leanSphincsProvider,
} from "@evmcrispr/viem-frames";
import {
  type EIP1193Parameters,
  getContractAddress,
  type Hex,
  http,
  type PublicRpcSchema,
  padHex,
  toFunctionSelector,
  zeroHash,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createEthereumJSBackend } from "../../../sim/src/lib/ethereumjs-backend";
import { createRevmBackend } from "../../../sim/src/lib/revm-backend";
import * as frames from "../../src";
import { localMigrationNode, migrationHost } from "../examples/migration-host";
import { traceVerification } from "../examples/migration-trace";

const chainId = 31337;
const old = privateKeyToAccount(generatePrivateKey());
const publicKey = padHex("0x5678", { size: 36 });
const ref = frames.referenceFrameAccount({
  chainId,
  signer: old.address,
  route: 1,
});
const pq = frames.referenceLeanSphincsAccount({ chainId, publicKey, route: 1 });
const { account } = ref;
const seven = "0x000000000000000000000000000000000000c0de";
const box = "0x000000000000000000000000000000000000b0c5";
let node: LocalNode;
let prohibited = 0;
const refuse = async () => {
  prohibited++;
  throw Error("unexpected signing, fallback or sending");
};
// Substitute only the external PQ signer/verifier in the ordinary offline suite.
const fakeProof = (message: Hex) =>
  padHex(message, { size: leanSphincs.signatureBytes });

async function setup() {
  node = await localMigrationNode();
  return migrationHost(
    node,
    1,
    old,
    leanSphincsProvider({
      publicKey,
      sign: async (message) => fakeProof(message),
      verify: async (key, message, sig) =>
        key === publicKey && sig === fakeProof(message),
    }),
    refuse,
  );
}
let fixture: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => {
  fixture = await setup();
}, 30000);
afterAll(() => {
  node?.kill();
  expect(prohibited).toBe(0);
});

it("requires a dedicated signed rehearsal even when given a preview host", async () => {
  for (const name of ["migrate", "rotate-key"])
    await expect(fixture.run(`frames:${name} ${account}`)).rejects.toThrow(
      /signed.*rehearsal/i,
    );
});

for (const name of ["migrate", "rotate-key"]) {
  it(`${name} proves rollback, recovery and fresh old-key denial before reporting the surviving batch without actions`, async () => {
    const { host, run, prepare, batch } = fixture;
    const { migration, rawTransactions } = await prepare(
      name === "migrate" ? createEthereumJSBackend : createRevmBackend,
    );
    const { openFork, traces } = traceVerification(migration.openFork);
    const { outputs, actions } = await run(`frames:${name} ${account}`, {
      ...host,
      migration: { ...migration, openFork },
    });
    expect(actions).toEqual([]);
    const report = JSON.parse(outputs[0]);
    expect(report.relayEligibility).toBe("unknown");
    expect(report).toMatchObject({
      account,
      payer: account,
      blockHash: migration.blockHash,
      timestamp: String(migration.timestamp),
      baseFee: String(migration.baseFee),
      protocol: {
        originalKey: "not-applicable",
        eip7851: "unverified",
        eip8151: "unverified",
      },
      validators: [pq.validator],
      executor,
      automaticRetry: false,
    });
    expect(report.steps.map((s: { stage: string }) => s.stage)).toEqual([
      "failed-init",
      "uninstalled",
      "old-usable",
      "install",
      "prove",
      "remove",
      "failed-restore",
      "still-removed",
      "restore",
      "recovered",
      "install",
      "prove",
      "remove",
      "old-denied",
      "batch",
    ]);
    expect(report.steps[0]).toMatchObject({
      authorization: "verified",
      execution: "reverted",
      rolledBack: true,
    });
    expect(report.steps[6]).toMatchObject({
      authorization: "verified",
      execution: "reverted",
      rolledBack: true,
    });
    expect(report.steps[9]).toMatchObject({
      scheme: "secp256k1",
      authorization: "verified",
      execution: "success",
    });
    expect(report.steps[13]).toMatchObject({
      authorization: "failed",
      execution: "not run",
      fee: "0",
      nonce: String(batch.nonce + 3n),
    });
    expect(report.steps[14]).toMatchObject({
      authorization: "verified",
      execution: "success",
      nonce: String(batch.nonce + 3n),
    });
    expect(report.batchResult).toBe("7");
    expect(traces).toHaveLength(15);
    for (const trace of traces) {
      expect(trace.reads).toEqual([account.toLowerCase()]);
      expect(trace.writes).toEqual([]);
    }
    expect(outputs[0]).not.toContain(publicKey);
    expect(outputs[0]).not.toContain(old.address);
    expect(outputs[0]).not.toContain(rawTransactions[0]);
    expect(await host.rpc.getTransactionCount({ address: account })).toBe(
      Number(batch.nonce),
    );
  }, 30000);
}

it("refuses forged proof bytes, stale/reordered transactions, missing recovery and substituting the destination", async () => {
  const { host, prepare } = fixture;
  const { migration, rawTransactions } = await prepare();
  for (const [index, other] of [
    [11, 12],
    [13, 2],
    [8, 3],
    [0, -1],
    [13, -1],
    [14, -1],
  ]) {
    const raw = [...rawTransactions];
    raw[index] =
      other >= 0
        ? raw[other]
        : (raw[index].replace(
            /.$/,
            raw[index].endsWith("0") ? "1" : "0",
          ) as Hex);
    await expect(
      frames.rehearseFrameMigration(
        { ...host, migration: { ...migration, rawTransactions: raw } },
        { account, chainId },
      ),
    ).rejects.toThrow(/signed|proof/i);
  }
  await expect(
    frames.rehearseFrameMigration(
      {
        ...host,
        migration: {
          ...migration,
          rawTransactions: rawTransactions.slice(0, 7),
        },
      },
      { account, chainId },
    ),
  ).rejects.toThrow(/signed/i);
  const batch = structuredClone(migration.batch);
  const plan = batch.plans[0].plan;
  const step = plan.steps[1];
  if (step.kind !== "composable") throw Error("expected capture");
  step.execution.inputParams[0].paramData = padHex(account);
  batch.body[0].data = lowerSmartBatch(plan)[0].data!;
  await expect(frames.prepareFrameMigration(host, batch)).rejects.toThrow(
    /batch/i,
  );
}, 30000);

it("binds the snapshot, account, chain, nonce and context and keeps private errors out of reports", async () => {
  const { host, prepare, run } = fixture;
  const { migration } = await prepare();
  await expect(
    run(`frames:migrate ${seven}`, { ...host, migration }),
  ).rejects.toThrow(/account/i);
  await expect(
    frames.rehearseFrameMigration(
      { ...host, migration },
      { account, chainId: 1 },
    ),
  ).rejects.toThrow(/chain/i);
  await expect(
    frames.rehearseFrameMigration(
      { ...host, migration: { ...migration, blockNumber: 1n } },
      { account, chainId },
    ),
  ).rejects.toThrow(/snapshot/i);
  await expect(
    frames.prepareFrameMigration(host, { ...migration.batch, nonce: 0n }),
  ).rejects.toThrow(/nonce/i);
  const controller = new AbortController();
  const interrupted = {
    ...migration,
    openFork: async () => {
      controller.abort("secret");
      throw Error("secret");
    },
  };
  await expect(
    frames.rehearseFrameMigration(
      { ...host, migration: interrupted },
      { account, chainId, signal: controller.signal },
    ),
  ).rejects.toThrow(/cancel/i);
  const fake = {
    ...migration,
    openFork: async () => {
      throw Error("secret");
    },
  };
  await expect(
    frames.rehearseFrameMigration(
      { ...host, migration: fake },
      { account, chainId },
    ),
  ).rejects.toThrow(/fork/i);
  const next = await migration.openFork("control", migration.blockNumber);
  const sim = next();
  const reuse = { ...migration, openFork: async () => () => sim };
  await expect(
    frames.rehearseFrameMigration(
      { ...host, migration: reuse },
      { account, chainId },
    ),
  ).rejects.toThrow(/fresh/i);
});

it("requires a valid signature and the account's exact InvalidSelection revert for old-key denial", async () => {
  const { host, prepare } = fixture;
  const { migration, steps, rawTransactions } = await prepare();
  const review = steps[13].review;
  const sig = await privateKeyToAccount(generatePrivateKey()).sign({
    hash: review.sigHash,
  });
  const forged = [...rawTransactions];
  forged[13] = finalizeProofFrameTransaction(review, [
    `0x0${Number.parseInt(sig.slice(-2), 16) - 27}${sig.slice(2, -2)}`,
  ]).rawTransaction;
  await expect(
    frames.rehearseFrameMigration(
      { ...host, migration: { ...migration, rawTransactions: forged } },
      { account, chainId },
    ),
  ).rejects.toThrow(/old-denied/);
  const tampered: frames.FrameMigration = {
    ...migration,
    async openFork(branch, n) {
      const next = await migration.openFork(branch, n);
      return () => {
        const sim = next();
        const call = sim.call;
        sim.call = async (q) => {
          const result = await call(q);
          if (branch === "final" && q.isStatic && q.observe && !result.success)
            return { ...result, returnData: "0x" };
          return result;
        };
        return sim;
      };
    },
  };
  await expect(
    frames.rehearseFrameMigration(
      { ...host, migration: tampered },
      { account, chainId },
    ),
  ).rejects.toThrow(/old-denied/);
});

it("halts before the final branch when recovery cannot restore authorized execution", async () => {
  const { host, prepare } = fixture;
  const { migration, steps } = await prepare();
  const branches: string[] = [];
  const broken: frames.FrameMigration = {
    ...migration,
    async openFork(branch, n) {
      branches.push(branch);
      return migration.openFork(branch, n);
    },
  };
  const verify: NonNullable<
    frames.FrameAccountHost["verifyLeanSphincs"]
  > = async (key, message, sig, signal) =>
    message !== `${steps[8].review.sigHash}00000000` &&
    host.verifyLeanSphincs!(key, message, sig, signal);
  await expect(
    frames.rehearseFrameMigration(
      { ...host, verifyLeanSphincs: verify, migration: broken },
      { account, chainId },
    ),
  ).rejects.toThrow(/restore/);
  expect(branches).toEqual(["control", "recovery"]);
});

it("checks actual fork code and snapshot metadata and refuses unsigned fallback", async () => {
  const { host, prepare } = fixture;
  const { migration } = await prepare();
  for (const name of [
    "chain",
    "height",
    "storage",
    "executor",
    "probe",
    "helper",
  ] as const) {
    const altered: frames.FrameMigration = {
      ...migration,
      async openFork(branch, n) {
        const next = await migration.openFork(branch, n);
        return () => {
          const sim = next();
          const getCode = sim.getCode;
          if (name === "chain") sim.chainId++;
          if (name === "height") sim.blockNumber++;
          const target = {
            chain: undefined,
            height: undefined,
            storage,
            executor,
            probe: box,
            helper: getContractAddress({ from: pq.validator, nonce: 1n }),
          }[name];
          sim.getCode = async (address) =>
            address.toLowerCase() === target?.toLowerCase()
              ? "0x00"
              : getCode(address);
          return sim;
        };
      },
    };
    await expect(
      frames.rehearseFrameMigration(
        { ...host, migration: altered },
        { account, chainId },
      ),
    ).rejects.toThrow(/fork/);
  }
  await expect(
    frames.rehearseFrameMigration(
      {
        ...host,
        migration: { ...migration, rawTransactions: [] },
        simulation: { rawTransaction: migration.rawTransactions[0] },
      },
      { account, chainId },
    ),
  ).rejects.toThrow(/signed/);
});

it("reports verified proof separately from authorization for a denied old key and pins inputs at registration", async () => {
  const { host, prepare } = fixture;
  const { migration, rawTransactions } = await prepare();
  const module = frames.withFrameAccounts({ ...host, migration });
  rawTransactions.splice(0, 1);
  const outputs: string[] = [];
  const interpreter = new Interpreter(createEvml().use(module).registry, {
    chainId,
    transports: { [chainId]: http(node.url) },
    onOutput: (s) => outputs.push(s),
  });
  await interpreter.interpret(`load frames\nframes:migrate ${account}`);
  const report = JSON.parse(outputs[0]);
  expect(report.steps[13]).toMatchObject({
    proof: "verified",
    authorization: "failed",
    reason: "InvalidSelection",
  });
  expect(report.steps[13].txHash).toMatch(/^0x[0-9a-f]{64}$/);
  expect(report.steps[14]).toMatchObject({
    proof: "verified",
    authorization: "verified",
  });
});

it("never substitutes a missing simulator result for evidence of denial", async () => {
  const { host, prepare } = fixture;
  const { migration } = await prepare();
  const silent: frames.FrameMigration = {
    ...migration,
    async openFork(branch, n) {
      const next = await migration.openFork(branch, n);
      return () => {
        const sim = next();
        const withOpcodes = sim.withOpcodes;
        sim.withOpcodes = (opcodes, run) =>
          withOpcodes(opcodes, run).catch(() => undefined as never);
        return sim;
      };
    },
  };
  await expect(
    frames.rehearseFrameMigration(
      { ...host, migration: silent },
      { account, chainId },
    ),
  ).rejects.toThrow();
});

it("refuses a pending nonce change between the batch and installation checks", async () => {
  const { host, batch } = fixture;
  let reads = 0;
  const rpc: typeof host.rpc = {
    ...host.rpc,
    request: ((args, options) => {
      if (args.method === "eth_getTransactionCount" && ++reads === 2)
        return Promise.resolve("0x1234");
      return host.rpc.request(
        args as EIP1193Parameters<PublicRpcSchema>,
        options,
      );
    }) as typeof host.rpc.request,
  };
  await expect(
    frames.prepareFrameMigration({ ...host, rpc }, batch),
  ).rejects.toThrow(/nonce/);
});

for (const field of ["blockHash", "timestamp", "baseFee"] as const) {
  it(`rejects uniform fork ${field} drift even at the same height`, async () => {
    const { host, prepare } = fixture;
    const { migration } = await prepare();
    const wrong: frames.FrameMigration = {
      ...migration,
      async openFork(branch, n) {
        const next = await migration.openFork(branch, n);
        return () => {
          const sim = next();
          if (field === "blockHash") sim.blockHash = zeroHash;
          else sim[field]++;
          return sim;
        };
      },
    };
    await expect(
      frames.rehearseFrameMigration(
        { ...host, migration: wrong },
        { chainId, account },
      ),
    ).rejects.toThrow(/snapshot/);
  });
}

it("binds reviews to the actual block header and rejects a replacement at the same height", async () => {
  const { host, prepare } = fixture;
  const { migration } = await prepare();
  const header = await host.rpc.getBlock({
    blockNumber: migration.blockNumber,
  });
  expect({
    blockHash: migration.blockHash,
    timestamp: migration.timestamp,
    baseFee: migration.baseFee,
  }).toMatchObject({
    blockHash: header.hash,
    timestamp: header.timestamp,
    baseFee: header.baseFeePerGas,
  });
  const rpc: typeof host.rpc = {
    ...host.rpc,
    request: (async (args, options) => {
      const value = await host.rpc.request(
        args as EIP1193Parameters<PublicRpcSchema>,
        options,
      );
      const { method, params } = args as EIP1193Parameters<PublicRpcSchema>;
      if (method === "eth_getBlockByNumber" && params[0] !== "0x0")
        return { ...(value as object), hash: padHex("0x42") };
      return value;
    }) as typeof host.rpc.request,
  };
  await expect(
    frames.rehearseFrameMigration(
      { ...host, rpc, migration },
      { chainId, account },
    ),
  ).rejects.toThrow(/snapshot/);
});

it("refuses a previously populated box before offering any reviews to the signer", async () => {
  const { host, batch } = fixture;
  const rpc: typeof host.rpc = {
    ...host.rpc,
    request: ((args, options) => {
      const { method, params } = args as EIP1193Parameters<PublicRpcSchema>;
      if (
        method === "eth_call" &&
        params[0].to?.toLowerCase() === box &&
        params[0].data === toFunctionSelector("get()")
      )
        return Promise.resolve(padHex("0x07"));
      return host.rpc.request(
        args as EIP1193Parameters<PublicRpcSchema>,
        options,
      );
    }) as typeof host.rpc.request,
  };
  await expect(
    frames.prepareFrameMigration({ ...host, rpc }, batch),
  ).rejects.toThrow(/box/);
});

it("rejects both migration commands inside transaction blocks", async () => {
  for (const name of ["migrate", "rotate-key"])
    await expect(
      fixture.run(`batch (\n frames:${name} ${account}\n)`),
    ).rejects.toThrow(/transaction blocks/);
});
