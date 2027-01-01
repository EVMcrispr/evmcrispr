import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import type { ModuleAction } from "@evmcrispr/sdk";
import { silentReport } from "@evmcrispr/sdk/host";
import { type LocalNode, startNode } from "@evmcrispr/test-utils";
import { createEvml } from "@evmcrispr/test-utils/evml";
import {
  finalizeProofFrameTransaction,
  type ProofFrameReview,
  proofFrameBudget,
  proofFrameCandidate,
} from "@evmcrispr/viem-frames";
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  getContractAddress,
  type Hex,
  http,
  padHex,
  zeroAddress,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import Sim from "../../../sim/src";
import { createEthereumJSBackend } from "../../../sim/src/lib/ethereumjs-backend";
import { createRevmBackend } from "../../../sim/src/lib/revm-backend";
import * as frames from "../../src";
import { proofAction, stageProofSimulation } from "../../src/actions";

const chainId = 31337;
const recipient = "0x3333333333333333333333333333333333333333";
const funded = 10n ** 18n;
const signer = privateKeyToAccount(generatePrivateKey());
let node: LocalNode;
beforeAll(async () => {
  node = await startNode(["--base-fee", "1"]);
});
afterAll(() => node?.kill());

async function sign(review: ProofFrameReview, account = signer) {
  const sig = await account.sign({ hash: review.sigHash });
  const proof: Hex = `0x0${Number.parseInt(sig.slice(-2), 16) - 27}${sig.slice(2, -2)}`;
  return finalizeProofFrameTransaction(review, [proof]).rawTransaction;
}

async function setup(route: 0 | 1) {
  const transport = http(node.url);
  const wallet = createWalletClient({
    transport,
    account: (await createWalletClient({ transport }).getAddresses())[0]!,
  });
  const rpc = createPublicClient({
    transport,
    cacheTime: 0,
    pollingInterval: 10,
  });
  const test = createTestClient({ transport, mode: "anvil" });
  const { account, validator, initData, profile } =
    frames.referenceFrameAccount({ chainId, signer: signer.address, route });
  let requests = 0;
  const forbidden = async () => {
    requests++;
    throw Error("unexpected signing or broadcast");
  };
  const host: frames.FrameAccountHost = {
    rpc,
    profiles: [profile],
    deployment: {
      profileId: proofFrameCandidate.id,
      specCommit: proofFrameCandidate.specCommit,
      fixtureRelease: "local",
      chainId: BigInt(chainId),
      genesisHash: (await rpc.getBlock({ blockNumber: 0n })).hash!,
      fork: { name: "local", timestamp: 0n },
      verifiers: [proofFrameCandidate.provisionalVerifiers.secp256k1],
      rpcMethods: ["eth_chainId", "eth_getBlockByNumber"],
    },
    provider: forbidden,
    rehearse: forbidden,
    send: forbidden,
    wait: forbidden,
  };
  let action: ModuleAction<frames.ProofActionData>;
  async function run(script: string) {
    const logs: string[] = [];
    await createEvml()
      .use(Sim)
      .use(frames.withFrameAccounts(host))
      .with({
        chainId,
        transports: { [chainId]: transport },
        onLog: (s) => logs.push(s),
      })
      .script(`load frames\nload sim\n${script}`)
      .execute(wallet, {
        prepareChains: false,
        handlers: {
          async module(a) {
            action = a as typeof action;
          },
        },
      });
    return logs.join("\n");
  }
  await run(
    `frames:new-account $a --validator ${validator} --init-data ${initData} --route ${route}`,
  );
  await test.setBalance({ address: account, value: funded });
  await test.mine({ blocks: 1 });
  const script = `frames:tx --account ${account} --max-fee 1000000000000 --max-priority-fee-per-gas 1 --gas 96000 (
  batch (
    send ${recipient} --value 7
    exec ${account} "fail()"
    send ${recipient} --value 8
  )
  send ${recipient} --value 3
)`;
  await run(script);
  const review = frames.proofReview(action!.data);
  const rawTransaction = await sign(review);
  return {
    account,
    validator,
    host,
    action: action!,
    script,
    run,
    requests: () => requests,
    review,
    rawTransaction,
  };
}

for (const [route, using, create] of [
  [0, "ethereumjs", createEthereumJSBackend],
  [1, "revm", createRevmBackend],
] as const) {
  describe(`proof simulation on route ${route} with ${using}`, () => {
    let fixture: Awaited<ReturnType<typeof setup>>;
    beforeAll(async () => {
      fixture = await setup(route);
    }, 30000);
    const context = async () => {
      const backend = await create({ chainId, upstreamRpcUrl: node.url });
      return backend.simContext!(fixture.action, { report: silentReport });
    };
    it("refuses a fork of another chain", async () => {
      const { review, rawTransaction } = fixture;
      const wrongChain = await context();
      wrongChain.chainId++;
      await expect(
        frames.simulateProofFrameTransaction(review, wrongChain, {
          rawTransaction,
        }),
      ).rejects.toThrow(/chain/i);
    });
    it("keeps unsigned authorization and relay eligibility unknown", async () => {
      const { review } = fixture;
      const preview = await frames.simulateProofFrameTransaction(
        review,
        await context(),
      );
      expect(preview.authorization).toBe("unknown");
      expect(preview.relayEligibility).toBe("unknown");
      expect(preview.gasEstimated).toBe(true);
      expect(preview.frameReceipts[1].status).toBe("impersonated");
    });
    it("validates signed bytes, rolls back a group and settles the surviving transfer", async () => {
      const { account, review, rawTransaction } = fixture;
      const sim = await context();
      const receipt = await frames.simulateProofFrameTransaction(review, sim, {
        rawTransaction,
      });
      expect(receipt).toMatchObject({
        authorization: "verified",
        execution: "partial",
        relayEligibility: "unknown",
        gasEstimated: false,
        validation: { scheme: "secp256k1", hasClaim: true, approve: 3 },
        payer: account,
      });
      expect(receipt.frameReceipts.map((f) => f.status)).toEqual([
        "success",
        "success",
        "success",
        "reverted",
        "skipped",
        "success",
      ]);
      expect(receipt.frameReceipts[2]).toMatchObject({
        logs: [],
        stateGasUsed: 0n,
        rolledBack: true,
      });
      expect(receipt.frameReceipts[2].gasUsed).toBeGreaterThan(0n);
      expect(receipt.logs).toHaveLength(1);
      expect(receipt.stateGas).toBe(183600n);
      expect(await sim.getBalance(recipient)).toBe(3n);
      expect(receipt.fee).toBe(receipt.gasUsed * (sim.baseFee + 1n));
      expect(await sim.getBalance(account)).toBe(funded - receipt.fee - 3n);
      expect(await sim.getNonce(account)).toBe(review.request.nonce + 1n);
      await expect(
        frames.simulateProofFrameTransaction(review, sim, { rawTransaction }),
      ).rejects.toThrow(/nonce/i);
    });
    for (const rollback of [false, true]) {
      const outcome = rollback
        ? "after an atomic rollback"
        : "after a successful call";
      it(`cancels the earlier frame's clearing refund ${outcome}`, async () => {
        const { action, account } = fixture;
        const backend = await create({ chainId, upstreamRpcUrl: node.url });
        await backend.handleAction({
          type: "rpc",
          method: `${using}_setCode`,
          params: [recipient, "0x5f355f5500"],
        });
        await backend.handleAction({
          type: "rpc",
          method: `${using}_setStorageAt`,
          params: [recipient, padHex("0x00"), padHex("0x01")],
        });
        const clear = {
          mode: "sender",
          target: recipient,
          gas: 96000n,
          stateGas: 0n,
          value: 0n,
          data: "0x",
        } as const;
        const rewrite = { ...clear, data: padHex("0x02") };
        const empty = {
          ...clear,
          mode: "default" as const,
          target: zeroAddress,
        };
        const review = frames.proofReview({
          ...action.data,
          body: rollback
            ? [
                clear,
                { ...rewrite, atomic: true },
                { ...clear, target: account, gas: 1n },
                empty,
                rewrite,
              ]
            : [clear, empty, rewrite],
        });
        const sim = backend.simContext!(action, { report: silentReport });
        const result = await frames.simulateProofFrameTransaction(review, sim, {
          rawTransaction: await sign(review),
        });
        const body = result.frameReceipts.slice(2);
        expect(body.map((f) => f.status)).toEqual(
          rollback
            ? ["success", "success", "reverted", "success", "success"]
            : ["success", "success", "success"],
        );
        expect(body.map((f) => f.gasRefund)).toEqual(
          rollback ? [11616n, 0n, 0n, 0n, -11616n] : [11616n, 0n, -11616n],
        );
        expect(result.appliedRefund).toBe(0n);
      });

      it(`credits the synthetic coinbase ${outcome}`, async () => {
        const { action, account } = fixture;
        const transfer = {
          mode: "sender",
          target: recipient,
          gas: 96000n,
          stateGas: 200000n,
          value: 7n,
          data: "0x",
        } as const;
        const review = frames.proofReview({
          ...action.data,
          body: rollback
            ? [
                { ...transfer, atomic: true },
                { ...transfer, target: account, gas: 1n },
              ]
            : [transfer],
        });
        // A nested CALL sends the body transfer to COINBASE on both
        // routes. ERC-7579 treats a direct zero target as the account.
        const backend = await create({ chainId, upstreamRpcUrl: node.url });
        await backend.handleAction({
          type: "rpc",
          method: `${using}_setCode`,
          params: [recipient, "0x5f5f5f5f34415af100"],
        });
        const sim = backend.simContext!(action, { report: silentReport });
        await sim.setBalance(zeroAddress, 123n);
        const before = await sim.getBalance(zeroAddress);
        const result = await frames.simulateProofFrameTransaction(review, sim, {
          rawTransaction: await sign(review),
        });
        expect(result.execution).toBe(rollback ? "reverted" : "success");
        expect(result.priorityFeePaid).toBe(result.gasUsed);
        expect((await sim.getBalance(zeroAddress)) - before).toBe(
          result.gasUsed + (rollback ? 0n : 7n),
        );
      });
    }
    it("aborts after a transfer and unwinds the open group and fee reservation", async () => {
      const { account, review, rawTransaction } = fixture;
      const cancelled = await context();
      const controller = new AbortController();
      const dispatch = cancelled.call;
      cancelled.call = async (args) => {
        const result = await dispatch(args);
        if (!args.isStatic && result.success) controller.abort();
        return result;
      };
      await expect(
        frames.simulateProofFrameTransaction(review, cancelled, {
          rawTransaction,
          signal: controller.signal,
        }),
      ).rejects.toThrow(/abort/i);
      expect(await cancelled.getBalance(account)).toBe(funded);
      expect(await cancelled.getBalance(recipient)).toBe(0n);
      expect(await cancelled.getNonce(account)).toBe(review.request.nonce);
    });
    it("requires the full reservation even when the actual fee would fit", async () => {
      const { account, review, rawTransaction } = fixture;
      const poor = await context();
      const before = await poor.getBalance(zeroAddress);
      await poor.setBalance(
        account,
        proofFrameBudget(review.request, poor.baseFee).maxCost - 1n,
      );
      await expect(
        frames.simulateProofFrameTransaction(review, poor, { rawTransaction }),
      ).rejects.toThrow(/balance|funds|reserve/i);
      expect(await poor.getBalance(zeroAddress)).toBe(before);
      expect(await poor.getNonce(account)).toBe(review.request.nonce);
    });
    it("checks the validator helper runtime on the fork", async () => {
      const { validator, review, rawTransaction } = fixture;
      const spoof = await context();
      const getCode = spoof.getCode;
      const helper = getContractAddress({ from: validator, nonce: 1n });
      spoof.getCode = (addr) =>
        addr.toLowerCase() === helper.toLowerCase()
          ? Promise.resolve("0x60015f5260205ff3")
          : getCode(addr);
      await expect(
        frames.simulateProofFrameTransaction(review, spoof, { rawTransaction }),
      ).rejects.toThrow(/code|helper/i);
    });
    it("rejects a valid signature that does not match the stored signer", async () => {
      const { account, action, review } = fixture;
      // A real signature for the wrong key must fail in the validator, even
      // though its signature checks against its own reviewed key.
      const foreign = privateKeyToAccount(generatePrivateKey());
      const other = frames.proofReview({
        ...action.data,
        selection: { ...action.data.selection, signer: foreign.address },
      });
      const mismatched = await context();
      await expect(
        frames.simulateProofFrameTransaction(other, mismatched, {
          rawTransaction: await sign(other, foreign),
        }),
      ).rejects.toThrow(/validation/i);
      expect(await mismatched.getNonce(account)).toBe(review.request.nonce);
    });
    it("refuses a successful validation return without observed opcodes", async () => {
      const { account, review, rawTransaction } = fixture;
      const missing = await context();
      const call = missing.call;
      missing.call = async (args) => ({ ...(await call(args)), steps: [] });
      await expect(
        frames.simulateProofFrameTransaction(review, missing, {
          rawTransaction,
        }),
      ).rejects.toThrow(/approve|claim|validation/i);
      expect(await missing.getNonce(account)).toBe(review.request.nonce);
    });
    it("runs EVML forks without any provider requests or downgrade on malformed signed input", async () => {
      const { script, run, requests, review, rawTransaction, host } = fixture;
      const bad = finalizeProofFrameTransaction(review, [
        padHex("0x00", { size: 65 }),
      ]);
      expect(bad.txHash).toBe(review.txHash);
      const fork = () =>
        run(
          `sim:fork --using ${using} (\n${script}\nsim:expect @bool(@balance(ETH ${recipient}) == 3)\n)`,
        );
      expect(await fork()).toMatch(/impersonated.*unknown/i);
      host.simulation = { rawTransaction };
      const log = await fork();
      expect(log).toMatch(/authorization verified/i);
      expect(log).toMatch(/fee .*wei/i);
      expect(log).not.toContain(rawTransaction);
      host.simulation = { rawTransaction: bad.rawTransaction };
      await expect(fork()).rejects.toThrow(/proof/i);
      host.simulation = { rawTransaction: undefined as unknown as Hex };
      await expect(fork()).rejects.toThrow(/raw/i);
      expect(requests()).toBe(0);
    });
    it("refuses a cloned or stale staged action", async () => {
      const { action, rawTransaction } = fixture;
      const staged = structuredClone(action);
      stageProofSimulation(staged, { rawTransaction });
      await expect(
        proofAction.simulate!(structuredClone(staged), await context()),
      ).rejects.toThrow(/review/i);
      staged.data.nonce++;
      await expect(
        proofAction.simulate!(staged, await context()),
      ).rejects.toThrow(/review/i);
    });
    for (const [operation, runtime] of [
      ["FRAMEDATALOAD", "0x5f5fb100"],
      ["nested verifier call", "0x5f5f5f5f6181a35afa00"],
    ])
      it(`unwinds the transaction on unsupported ${operation}`, async () => {
        const { account, action, rawTransaction, review } = fixture;
        const unsupported = await create({ chainId, upstreamRpcUrl: node.url });
        await unsupported.handleAction({
          type: "rpc",
          method: `${using}_setCode`,
          params: [recipient, runtime],
        });
        const unsupportedSim = unsupported.simContext!(action, {
          report: silentReport,
        });
        await expect(
          frames.simulateProofFrameTransaction(review, unsupportedSim, {
            rawTransaction,
          }),
        ).rejects.toThrow(/unsupported/i);
        expect(await unsupportedSim.getBalance(account)).toBe(funded);
        expect(await unsupportedSim.getNonce(account)).toBe(
          review.request.nonce,
        );
      });
    for (const [operation, runtime] of [
      ["SELFDESTRUCT", "0x33ff"],
      ["APPROVE", "0x60035f5faa"],
    ])
      for (const nested of [false, true]) {
        it(`refuses ${operation} in ${nested ? "a nested call with a caller that ignores failure" : "the body"} and unwinds the earlier transfer`, async () => {
          const { account, action } = fixture;
          const helper = padHex("0xcafe", { size: 20 });
          const backend = await create({ chainId, upstreamRpcUrl: node.url });
          const setCode = (address: Hex, code: string) =>
            backend.handleAction({
              type: "rpc",
              method: `${using}_setCode`,
              params: [address, code],
            });
          await setCode(helper, runtime);
          // CALL helper, POP the result and STOP.
          if (nested) await setCode(recipient, "0x5f5f5f5f5f61cafe5af15000");
          const payee = padHex("0xdead", { size: 20 });
          const review = frames.proofReview({
            ...action.data,
            body: [
              {
                mode: "sender",
                target: payee,
                gas: 96000n,
                stateGas: 200000n,
                value: 7n,
                data: "0x",
              },
              {
                mode: "default",
                target: nested ? recipient : helper,
                gas: 96000n,
                stateGas: 200000n,
                value: 0n,
                data: "0x",
              },
            ],
          });
          const sim = backend.simContext!(action, { report: silentReport });
          await expect(
            frames.simulateProofFrameTransaction(review, sim, {
              rawTransaction: await sign(review),
            }),
          ).rejects.toThrow(new RegExp(`unsupported.*${operation}`, "i"));
          expect(await sim.getBalance(payee)).toBe(0n);
          expect(await sim.getBalance(account)).toBe(funded);
          expect(await sim.getNonce(account)).toBe(review.request.nonce);
        });
      }
    it("charges only warm access for the synthetic coinbase with a low execution limit", async () => {
      const { action } = fixture;
      const review = frames.proofReview({
        ...action.data,
        body: [
          {
            mode: "default",
            target: zeroAddress,
            gas: 150n,
            stateGas: 0n,
            value: 0n,
            data: "0x",
          },
        ],
      });
      const result = await frames.simulateProofFrameTransaction(
        review,
        await context(),
        { rawTransaction: await sign(review) },
      );
      expect(result.frameReceipts[2]).toMatchObject({
        status: "success",
        gasUsed: 100n,
      });
    });
    it("runs DEFAULT from the cold entry point with the fee reserved", async () => {
      const { account, action } = fixture;
      const review = frames.proofReview({
        ...action.data,
        body: [
          {
            mode: "default",
            target: recipient,
            gas: 30000n,
            stateGas: 0n,
            value: 0n,
            data: "0x",
          },
          {
            mode: "default",
            target: padHex("0xaa", { size: 20 }),
            gas: 30000n,
            stateGas: 0n,
            value: 0n,
            data: "0x",
          },
          {
            mode: "default",
            target: padHex("0xaa", { size: 20 }),
            gas: 30000n,
            stateGas: 0n,
            value: 0n,
            data: "0x",
          },
        ],
      });
      const backend = await create({ chainId, upstreamRpcUrl: node.url });
      // First log topic is CALLER. The data holds the payer's balance.
      await backend.handleAction({
        type: "rpc",
        method: `${using}_setCode`,
        params: [recipient, `0x73${account.slice(2)}315f523360205fa100`],
      });
      const sim = backend.simContext!(action, { report: silentReport });
      const result = await frames.simulateProofFrameTransaction(review, sim, {
        rawTransaction: await sign(review),
      });
      expect(result.execution).toBe("success");
      expect(result.frameReceipts.slice(3).map((f) => f.gasUsed)).toEqual([
        3000n,
        100n,
      ]);
      expect(result.logs[0].topics).toEqual([padHex("0xaa")]);
      expect(BigInt(result.logs[0].data)).toBe(funded - result.maxCost);
    });
  });
}
