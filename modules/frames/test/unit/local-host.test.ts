import { afterAll, expect, it } from "bun:test";
import type { ModuleActionSimCtx } from "@evmcrispr/sdk";
import {
  type ProofFrameReceipt,
  type ProofFrameReview,
  proofFrameCandidate,
} from "@evmcrispr/viem-frames";
import {
  type Address,
  createPublicClient,
  createWalletClient,
  encodeAbiParameters,
  getContractAddress,
  type Hex,
  http,
  padHex,
  toFunctionSelector,
  zeroHash,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import * as frames from "../../src";
import { proofAction } from "../../src/actions";
import * as artifacts from "../../src/contracts/artifacts";
import { checkProofAccount } from "../../src/proof-account";

const signer = privateKeyToAccount(generatePrivateKey());
const genesisHash = padHex("0x01");
const chainId = 31337;
const servers: Bun.Server<undefined>[] = [];
afterAll(() => {
  for (const server of servers) server.stop(true);
});

// Synthetic RPC and fork. Exercise the actual provenance, budget and proof checks.
function fixture(route: 0 | 1 = 0) {
  const { account, profile, validator, initData } =
    frames.referenceFrameAccount({ signer: signer.address, chainId, route });
  const codes = new Map<string, Hex>();
  function install(
    address: Address,
    template: Hex,
    offsets: readonly { start: number; length: number }[],
    runtime: Hex,
  ) {
    const helper = getContractAddress({ from: address, nonce: 1n });
    codes.set(helper.toLowerCase(), runtime);
    for (const { start, length } of offsets)
      template =
        `${template.slice(0, 2 + 2 * start)}${padHex(helper, { size: length }).slice(2)}${template.slice(2 + 2 * (start + length))}` as Hex;
    codes.set(address.toLowerCase(), template);
    return helper;
  }
  install(
    account,
    artifacts.frameAccount8286DeployedBytecode,
    artifacts.frameAccount8286ImmutableReferences,
    artifacts.frameAccount8286HelperRuntime,
  );
  const helper = install(
    validator,
    artifacts.secp256k1FrameValidatorDeployedBytecode,
    artifacts.secp256k1FrameValidatorImmutableReferences,
    artifacts.secp256k1FrameValidatorHelperRuntime,
  );
  const state = {
    nonce: "0x1",
    fee: 1n,
    calls: 0,
    sent: [] as Hex[],
    fail: false,
    drop: false,
    pending: false,
    status: [] as frames.LocalFrameStatus[],
  };
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const { method, params, id } = (await req.json()) as {
        method: string;
        params: [string & { data: string }];
        id: number;
      };
      function result() {
        switch (method) {
          case "eth_chainId":
            return "0x7a69";
          case "eth_blockNumber":
            return "0x1";
          case "eth_getBlockByNumber":
            return { number: "0x0", timestamp: "0x1", hash: genesisHash };
          case "eth_getTransactionCount":
            return state.nonce;
          case "eth_getCode":
            return codes.get(params[0].toLowerCase());
          case "eth_call": {
            const selector = params[0].data.slice(0, 10);
            if (selector === toFunctionSelector("accountId()"))
              return encodeAbiParameters(
                [{ type: "string" }],
                [profile.accountId],
              );
            if (selector === toFunctionSelector("executionRoute()"))
              return route ? genesisHash : zeroHash;
            if (selector === toFunctionSelector("getFrameValidators()"))
              return "0x";
            if (selector === toFunctionSelector("validatorConfig(address)"))
              return encodeAbiParameters([{ type: "bytes" }], [initData]);
            return genesisHash;
          }
        }
      }
      return Response.json({ jsonrpc: "2.0", id, result: result() });
    },
  });
  servers.push(server);
  const rpcUrl = server.url.origin;
  const transport = http(rpcUrl);
  const rpc = createPublicClient({ transport, cacheTime: 0 });
  const config: frames.LocalFrameConfig = {
    rpcUrl,
    publicKey: signer.address,
    profiles: [profile],
    deployment: {
      profileId: proofFrameCandidate.id,
      specCommit: proofFrameCandidate.specCommit,
      chainId: 31337n,
      genesisHash,
      fixtureRelease: "local",
      fork: { name: "local", timestamp: 0n },
      verifiers: [proofFrameCandidate.provisionalVerifiers.secp256k1],
      rpcMethods: ["eth_chainId", "eth_getBlockByNumber"],
    },
  };
  let signed: ProofFrameReview;
  const noop = async () => {};
  const report = { note() {}, warn() {} };
  const adapter: frames.LocalFrameAdapter = {
    config,
    async openFork() {
      if (state.fail) throw Error("SECRET");
      let ops: Parameters<ModuleActionSimCtx["withOpcodes"]>[0];
      let i = 0;
      return {
        chainId,
        transactionHash: zeroHash,
        blockNumber: 1n,
        timestamp: 1n,
        baseFee: state.fee,
        report,
        getCode: async (address) => codes.get(address.toLowerCase())!,
        getNonce: async () => 1n,
        getBalance: async () => 10n ** 18n,
        setBalance: noop,
        setNonce: noop,
        checkpoint: noop,
        commit: noop,
        revert: noop,
        stateChanges: async () => ({ balances: [], slots: [], codes: [] }),
        isWarm: () => true,
        warm() {},
        withOpcodes(opcodes, run) {
          ops = opcodes;
          return run();
        },
        async call({ isStatic }) {
          if (!isStatic)
            return {
              success: ++i !== 2,
              logs: [],
              gasUsed: 100n,
              returnData: "0x",
            };
          const { claim, verifier } = signed.proofs[0]!;
          const steps = [
            {
              index: 0,
              opcode: 0xb4,
              address: helper,
              stack: [BigInt(verifier), 0n, BigInt((claim.length - 2) / 2)],
            },
            { index: 1, opcode: 0xaa, address: account, stack: [0n, 32n, 3n] },
          ];
          for (const { opcode, address, stack } of steps)
            ops
              .find((op) => op.opcode === opcode)!
              .run({ address, operands: stack, isStatic, memory: claim });
          return {
            success: true,
            logs: [],
            gasUsed: 100n,
            returnData: padHex("0x03"),
            steps,
          };
        },
      };
    },
    async provider(review) {
      signed = review;
      state.calls++;
      const sig = await signer.sign({ hash: review.sigHash });
      return [
        `0x0${Number.parseInt(sig.slice(-2), 16) - 27}${sig.slice(2, -2)}`,
      ];
    },
    async send(raw, review) {
      state.sent.push(raw);
      return review.txHash;
    },
    maxRetries: 1,
    async wait(transactionHash) {
      if (state.drop) {
        state.drop = false;
        return "dropped";
      }
      if (state.pending) return "pending";
      return {
        transactionHash,
        payer: account,
        frames: signed.operations.map((_, i) => ({
          status: i === 3 ? 0 : i === 4 ? 2 : 1,
          gasUsed: {
            execution: i === 0 ? 3100n : i === 4 ? 0n : 200n,
            state: 0n,
          },
          logs: [],
        })),
      } satisfies ProofFrameReceipt;
    },
  };
  async function action() {
    const data = await checkProofAccount(
      { ...config, rpc },
      {
        chainId,
        from: account,
        data: {
          validator,
          plans: [],
          verifyGas: 100000n,
          fees: { maxFeeWei: 1000000000n, maxPriorityFeePerGasWei: 1n },
          body: [true, true, false].map((atomic) => ({
            mode: "sender",
            target: validator,
            atomic,
            data: "0x1234",
            value: 0n,
            gas: 30000n,
            stateGas: 0n,
          })),
        },
      },
    );
    return proofAction.create({ chainId, from: account, data });
  }
  function run(onSubmitting?: () => void) {
    const host = frames.createLocalFrameHost(adapter, (s) => {
      state.status.push(s);
      if (s.state === "submitting") onSubmitting?.();
    });
    return {
      ...host,
      send(input: Awaited<ReturnType<typeof action>>) {
        const clone = structuredClone(input);
        return host.module.actions.erc8286.send(clone, {
          walletClient: createWalletClient({ transport }),
          report,
          getPublicClient: () => rpc,
          reviewedAction: clone,
        });
      },
    };
  }
  return { adapter, state, action, run };
}

it("isolates public pins and refuses missing capabilities, remote endpoints and ambiguous profiles", () => {
  const { adapter, run } = fixture();
  const { config } = adapter;
  expect(() => frames.createLocalFrameHost(undefined!)).toThrow();
  for (const rpcUrl of [
    "https://example.org",
    "http://localhost@evil.com",
    "http://127.0.0.1/key",
    "http://localhost?secret",
  ]) {
    expect(() => frames.localFrameReader({ ...config, rpcUrl })).toThrow();
  }
  expect(() =>
    frames.localFrameReader({
      ...config,
      profiles: [...config.profiles, ...config.profiles],
    }),
  ).toThrow();
  Object.assign(config.profiles[0]!.validators[0]!, { secret: "SECRET" });
  const host = run();
  config.deployment.chainId = 1n;
  expect(structuredClone(host.config).deployment.chainId).toBe(31337n);
  expect(Bun.inspect(host.config)).not.toContain("SECRET");
  expect(host.module).not.toBe(frames.localFrameReader(host.config));
});
it("blocks invalid rehearsal, forged description, absent approval, stale quote, nonce, cancellation and reuse", async () => {
  const { action, state, run } = fixture();
  const a = await action(),
    h = run();
  state.fail = true;
  await expect(h.prepare(a)).rejects.toThrow(/rehears/i);
  state.fail = false;
  await expect(
    h.prepare({ ...a, description: { ...a.description, title: "fake" } }),
  ).rejects.toThrow();
  const { digest } = await h.prepare(a);
  await expect(h.send(a)).rejects.toThrow();
  await h.prepare(a);
  expect(() => h.approve(a, zeroHash)).toThrow();
  for (const change of ["price", "abort", "mutate", "nonce"]) {
    const ctrl = new AbortController();
    const input = structuredClone(a);
    const host = run();
    const p = await host.prepare(input, ctrl.signal);
    expect(p.digest).toBe(digest);
    host.approve(input, p.digest);
    await expect(run().send(input)).rejects.toThrow();
    if (change === "price") state.fee++;
    if (change === "abort") ctrl.abort();
    if (change === "mutate") input.data.body[0]!.value++;
    if (change === "nonce") state.nonce = "0x2";
    await expect(host.send(input)).rejects.toThrow();
    state.fee = 1n;
  }
  expect(state.calls).toBe(0);
});
for (const route of [0, 1] as const)
  it(`route ${route} retries identical bytes after a drop, then recovers pending status without sending`, async () => {
    const { action, adapter, state, run } = fixture(route);
    const a = await action(),
      host = run();
    const p = await host.prepare(a);
    expect(p.estimate.fee).toBeGreaterThan(0n);
    expect(state.calls).toBe(0);
    host.approve(a, p.digest);
    state.drop = state.pending = true;
    await expect(host.send(a)).rejects.toThrow();
    expect(state.status.map((s) => s.state)).toEqual([
      "submitting",
      "accepted",
      "dropped",
      "submitting",
      "accepted",
      "pending",
    ]);
    const stored = JSON.stringify(state.status.at(-1)!.context);
    expect(stored).not.toContain("0x1234");
    state.pending = false;
    const status = await frames.recoverLocalFrame(adapter, JSON.parse(stored));
    expect(status.frames?.map((f) => f.outcome)).toEqual([
      "committed",
      "committed",
      "rolled-back",
      "reverted",
      "skipped",
    ]);
    await expect(host.send(a)).rejects.toThrow();
    expect(state.sent).toHaveLength(2);
    expect(state.sent[0]).toBe(state.sent[1]);
    expect(state.calls).toBe(1);
  });

it("treats a receipt timeout as pending without retry and rejects foreign recovery context", async () => {
  const { action, adapter, state, run } = fixture();
  let waits = 0;
  adapter.wait = async () => {
    waits++;
    throw Error("SECRET");
  };
  const host = run(),
    a = await action();
  host.approve(a, (await host.prepare(a)).digest);
  await expect(host.send(a)).rejects.toThrow(/^Local Frames execution failed$/);
  expect(state.status.map((s) => s.state)).toEqual([
    "submitting",
    "accepted",
    "pending",
  ]);
  const { context } = state.status[0]!;
  await expect(
    frames.recoverLocalFrame(adapter, { ...context, genesisHash: zeroHash }),
  ).rejects.toThrow();
  expect(waits).toBe(1);
  expect(state.sent).toHaveLength(1);
});

it("retains the accepted hash if cancelled during submission and starts no more work", async () => {
  const { action, adapter, state, run } = fixture();
  const ctrl = new AbortController();
  const submit = adapter.send;
  let waits = 0;
  adapter.send = async (raw, r) => {
    ctrl.abort("SECRET");
    return submit(raw, r);
  };
  adapter.wait = async () => {
    waits++;
    return "dropped";
  };
  const host = run(),
    a = await action();
  const p = await host.prepare(a, ctrl.signal);
  host.approve(a, p.digest);
  await expect(host.send(a)).rejects.toThrow(/^Local Frames execution failed$/);
  expect(state.status.map((s) => s.state)).toEqual(["submitting", "accepted"]);
  expect(state.status[0]?.context.txHash).toBe(p.review.txHash);
  expect(state.sent).toHaveLength(1);
  expect(waits).toBe(0);
});

it("does not submit when signed simulation sees a different base fee", async () => {
  const { action, adapter, state, run } = fixture();
  const fork = adapter.openFork;
  let count = 0;
  adapter.openFork = async (...args) => {
    const sim = await fork(...args);
    if (++count === 3) sim.baseFee++;
    return sim;
  };
  const host = run(),
    a = await action();
  host.approve(a, (await host.prepare(a)).digest);
  await expect(host.send(a)).rejects.toThrow();
  expect(state.calls).toBe(1);
  expect(count).toBe(3);
  expect(state.sent).toHaveLength(0);
  expect(state.status).toEqual([]);
});

for (const failure of ["cancel", "lost", "mismatch"]) {
  it(`reports submitting before transport and never assumes acceptance or retries on ${failure}`, async () => {
    const { action, adapter, state, run } = fixture();
    const ctrl = new AbortController();
    const submit = adapter.send;
    adapter.send = async (raw, r) => {
      await submit(raw, r);
      if (failure === "lost") throw Error("SECRET");
      return zeroHash;
    };
    const host = run(() => {
      if (failure === "cancel") ctrl.abort();
    });
    const a = await action();
    const p = await host.prepare(a, ctrl.signal);
    host.approve(a, p.digest);
    await expect(host.send(a)).rejects.toThrow(
      /^Local Frames execution failed$/,
    );
    expect(state.status.map((s) => s.state)).toEqual(["submitting"]);
    expect(state.status[0]?.context.txHash).toBe(p.review.txHash);
    expect(state.sent).toHaveLength(failure === "cancel" ? 0 : 1);
    expect(state.calls).toBe(1);
  });
}
