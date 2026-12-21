import { afterAll, beforeAll, expect, it } from "bun:test";
import type { TransactionAction } from "@evmcrispr/sdk";
import { type LocalNode, startNode } from "@evmcrispr/test-utils";
import { createEvml, Interpreter } from "@evmcrispr/test-utils/evml";
import type { ProofFrameRequest } from "@evmcrispr/viem-frames";
import {
  type Address,
  concatHex,
  createPublicClient,
  createTestClient,
  createWalletClient,
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionData,
  type Hex,
  http,
  keccak256,
  padHex,
  parseAbi,
  parseAbiParameters,
  sliceHex,
  zeroAddress,
} from "viem";
import { deploySafe7579 } from "../../../../packages/test-utils/src/onchain/safe7579";
import {
  deploySmartAccount,
  fixtureOwner,
} from "../../../../packages/test-utils/src/onchain/smart-account";
import { compileTreasuryExecutor } from "../../scripts/compile-treasury";
import {
  checkTreasuryBatch,
  reviewTreasuryBatch,
  treasuryModuleAction,
} from "../../src/treasury";
import {
  context,
  estimateHybridVerify,
  signers,
  verify,
} from "./treasury-fork";

const chainId = 31337;
const treasury = padHex("0xdead", { size: 20 });
const operations = padHex("0xbeef", { size: 20 });
const maxFee = 10n ** 16n;
let node: LocalNode;
let compiled: ReturnType<typeof compileTreasuryExecutor>;
beforeAll(async () => {
  compiled = compileTreasuryExecutor();
  node = await startNode();
}, 60000);
afterAll(() => node?.kill());

for (const kind of ["kernel", "nexus", "safe7579"] as const) {
  it(`${kind} installs a treasury grant through its existing authority`, async () => {
    const transport = http(node.url);
    const client = createPublicClient({ transport, pollingInterval: 10 });
    const owner = createWalletClient({ transport, account: fixtureOwner });
    const anvil = createTestClient({ transport, mode: "anvil" });
    // Revert on 13 wei, otherwise emit the immediate caller as a topic.
    for (const address of [operations, treasury])
      await anvil.setCode({
        address,
        bytecode: "0x34600d1415600b575f5ffd5b335f5fa100",
      });
    const account =
      kind === "safe7579"
        ? await deploySafe7579(client, owner)
        : await deploySmartAccount(client, owner, kind, false);
    const wallet = account.address;
    const authorize = async (action: TransactionAction) => {
      if ("native" in account) await account.native(action);
      else {
        const { transactionHash: hash } = await account.submitUserOperation([
          action,
        ]);
        expect((await client.waitForTransactionReceipt({ hash })).status).toBe(
          "success",
        );
      }
    };
    const hash = await owner.deployContract({
      ...compiled,
      chain: null,
      args: [wallet],
    });
    const executor = (await client.waitForTransactionReceipt({ hash }))
      .contractAddress!;
    await anvil.setBalance({ address: executor, value: maxFee * 2n });
    await anvil.setBalance({ address: wallet, value: 10n ** 18n });
    const installed = () =>
      client.readContract({
        address: wallet,
        abi: parseAbi([
          "function isModuleInstalled(uint256,address,bytes) view returns (bool)",
        ]),
        functionName: "isModuleInstalled",
        args: [2n, executor, "0x"],
      });
    const read = (functionName: string) =>
      client.readContract({
        address: executor,
        abi: compiled.abi,
        functionName,
      });
    const common = {
      wallet,
      executor,
      threshold: 2,
      keys: signers.map((s) => s.address),
      maxTotalValue: 20n,
      maxFee,
    };
    const grant = { ...common, recipients: [treasury, operations] };
    const outsider = padHex("0xcafe", { size: 20 });
    const uninstalled = await context(executor, node.url);
    const policy = (recipients: Address[], version = 2) =>
      encodeAbiParameters(
        parseAbiParameters("(uint8,uint8,bytes[],address[],uint128,uint128)"),
        [[version, 2, grant.keys, recipients, 20n, maxFee]],
      );
    for (const data of [
      policy([]),
      policy([operations, treasury], 3),
      policy([operations, treasury], 1),
      policy([treasury, operations]),
      policy([treasury, treasury]),
      policy([operations, outsider, treasury, padHex("0xffff", { size: 20 })]),
      policy([zeroAddress]),
      policy([wallet]),
      policy([executor]),
      concatHex([policy([operations, treasury]), "0x00"]),
    ]) {
      const result = await uninstalled.call({
        caller: wallet,
        to: executor,
        gas: 1000000n,
        value: 0n,
        isStatic: false,
        data: encodeFunctionData({
          abi: compiled.abi,
          functionName: "onInstall",
          args: [data],
        }),
      });
      expect(result.success).toBe(false);
    }
    const install = () =>
      authorize(
        treasuryModuleAction(wallet, executor, kind, { install: grant }),
      );
    await install();
    expect(await installed()).toBe(true);
    expect(await read("revision")).toBe(1n);
    const transfers = async (second: bigint) => {
      const interpreter = new Interpreter(createEvml().registry, {
        chainId,
        account: wallet,
        transports: { [chainId]: transport },
      });
      return interpreter.interpret(
        `send ${operations} --value 7\nsend ${treasury} --value ${second}`,
      );
    };
    const successActions = await transfers(12n);
    const rollbackActions = await transfers(13n);
    const batch = (second = 12n, revision = 1n) =>
      reviewTreasuryBatch(grant, {
        nonce: 1n,
        revision,
        remaining: 20n,
        signers: grant.keys.slice(0, 2),
        fees: { maxFeeWei: maxFee, maxPriorityFeePerGasWei: 1n },
        actions: second === 12n ? successActions : rollbackActions,
      });
    const remaining = async (sim: Awaited<ReturnType<typeof context>>) => {
      const result = await sim.call({
        caller: wallet,
        to: executor,
        gas: 100000n,
        value: 0n,
        isStatic: true,
        data: encodeFunctionData({
          abi: compiled.abi,
          functionName: "remaining",
        }),
      });
      expect(result.success).toBe(true);
      return BigInt(result.returnData);
    };
    const execute = (
      sim: Awaited<ReturnType<typeof context>>,
      request: ProofFrameRequest,
    ) => {
      const frame = request.frames.at(-1)!;
      if (frame.mode !== 2) throw Error();
      return sim.call({
        caller: executor,
        to: executor,
        data: frame.data,
        value: 0n,
        gas: frame.limits.execution,
        stateGas: frame.limits.state,
        isStatic: false,
        schedule: "proof",
      });
    };
    const original = batch();
    const fullBatch = reviewTreasuryBatch(grant, {
      nonce: 1n,
      revision: 1n,
      remaining: 20n,
      signers: grant.keys.slice(1),
      fees: original.request.fees,
      actions: Array.from({ length: 8 }, () => ({ to: treasury, value: 1n })),
    });
    expect(
      (await verify(await context(executor, node.url), fullBatch.request))
        .success,
    ).toBe(true);
    const pin = keccak256((await client.getCode({ address: executor }))!);
    expect(await read("policyId")).toBe(original.policyId);
    await checkTreasuryBatch(client, pin, original);
    const funded = await anvil.snapshot();
    await anvil.setBalance({ address: wallet, value: original.total - 1n });
    await anvil.mine({ blocks: 1 });
    await expect(checkTreasuryBatch(client, pin, original)).rejects.toThrow(
      "Insufficient wallet balance",
    );
    await anvil.setBalance({ address: wallet, value: original.total });
    await anvil.mine({ blocks: 1 });
    await checkTreasuryBatch(client, pin, original);
    await anvil.revert({ id: funded });
    await expect(
      checkTreasuryBatch(client, padHex("0x01"), original),
    ).rejects.toThrow("stale");
    const { request } = original;
    const [alice, , validation, dispatch] = request.frames;
    if (validation.mode !== 1 || dispatch.mode !== 2) throw Error();
    const sim = await context(executor, node.url);
    const denied = async (change: Partial<ProofFrameRequest>) => {
      const result = await verify(sim, { ...request, ...change });
      expect(result.success).toBe(false);
    };
    // Each mutation gets fresh valid proofs, so the contract must enforce the policy.
    for (const indices of ["0x00", "0x000100", "0x0002", "0x0100"] as const) {
      const data = encodeFunctionData({
        abi: compiled.abi,
        functionName: "verify",
        args: [
          encodeAbiParameters(
            parseAbiParameters("bytes32,uint64,bytes,uint256[]"),
            [original.policyId, 1n, indices, [7n, 12n]],
          ),
        ],
      });
      await denied({
        frames: [alice, request.frames[1], { ...validation, data }, dispatch],
      });
    }
    await denied({
      frames: [
        alice,
        request.frames[1],
        { ...validation, data: concatHex([validation.data, "0x00"]) },
        dispatch,
      ],
    });
    const changed = dispatch.data.replace(
      treasury.slice(2),
      outsider.slice(2),
    ) as Hex;
    await denied({
      frames: [
        alice,
        request.frames[1],
        validation,
        { ...dispatch, data: changed },
      ],
    });
    expect(
      (
        await sim.call({
          caller: executor,
          to: executor,
          data: changed,
          gas: 1000000n,
          value: 0n,
          isStatic: false,
        })
      ).success,
    ).toBe(false);
    expect(await remaining(sim)).toBe(20n);
    await denied({ fees: { ...request.fees, maxFeeWei: maxFee + 1n } });
    await denied({ frames: [alice, alice, validation, dispatch] });
    await denied({ frames: [alice, validation, dispatch] });
    await denied({
      frames: [alice, request.frames[1], { ...validation, flags: 2 }, dispatch],
    });
    await denied({
      frames: [alice, request.frames[1], { ...validation, flags: 0 }, dispatch],
    });
    await denied({ frames: [...request.frames, dispatch] });
    await denied({
      frames: [alice, request.frames[1], { ...validation, flags: 1 }, dispatch],
    });
    for (const altered of [
      { ...dispatch, target: wallet },
      { ...dispatch, mode: 0 as const },
      { ...dispatch, valueWei: 1n },
      {
        ...dispatch,
        data: concatHex(["0xdeadbeef", sliceHex(dispatch.data, 4)]),
      },
      { ...dispatch, data: concatHex([dispatch.data, "0x00"]) },
      {
        ...dispatch,
        data: dispatch.data.replaceAll(
          treasury.slice(2),
          wallet.slice(2).toLowerCase(),
        ) as Hex,
      },
    ])
      await denied({ frames: [...request.frames.slice(0, -1), altered] });
    expect(
      (
        await sim.call({
          caller: fixtureOwner.address,
          to: executor,
          data: dispatch.data,
          value: 0n,
          gas: 1000000n,
          isStatic: false,
        })
      ).success,
    ).toBe(false);
    const existingRoute = async (second: bigint) => {
      const actions = batch(second).calls.map(({ target, value }) => ({
        to: target,
        value,
      }));
      const before = await client.getBalance({ address: treasury });
      const beforeOperations = await client.getBalance({ address: operations });
      const receipt =
        "native" in account
          ? await account.handleOps(await account.sign([actions], "owners"))
          : await client.waitForTransactionReceipt({
              hash: (await account.submitUserOperation(actions))
                .transactionHash,
            });
      expect(receipt.status).toBe("success");
      expect((await client.getBalance({ address: treasury })) - before).toBe(
        second === 12n ? 12n : 0n,
      );
      expect(
        (await client.getBalance({ address: operations })) - beforeOperations,
      ).toBe(second === 12n ? 7n : 0n);
      expect(await client.getTransactionCount({ address: executor })).toBe(1);
    };
    for (const second of [12n, 13n]) {
      const { request } = batch(second);
      const sim = await context(executor, node.url);
      const result = await verify(sim, request);
      expect(result.success).toBe(true);
      const before = await sim.getBalance(treasury);
      const beforeOperations = await sim.getBalance(operations);
      const funds = await sim.getBalance(wallet);
      const body = await execute(sim, request);
      expect(body.success).toBe(second === 12n);
      expect((await sim.getBalance(treasury)) - before).toBe(
        body.success ? 12n : 0n,
      );
      expect((await sim.getBalance(operations)) - beforeOperations).toBe(
        body.success ? 7n : 0n,
      );
      expect(await remaining(sim)).toBe(body.success ? 1n : 20n);
      expect(funds - (await sim.getBalance(wallet))).toBe(
        body.success ? 19n : 0n,
      );
      expect((await verify(sim, request)).success).toBe(!body.success);
      if (body.success) {
        // Each transfer alone would fit. Together they exceed the last wei.
        const split = reviewTreasuryBatch(grant, {
          nonce: 2n,
          revision: 1n,
          remaining: 20n,
          signers: grant.keys.slice(0, 2),
          fees: request.fees,
          actions: grant.recipients.map((to) => ({ to, value: 1n })),
        });
        expect((await verify(sim, split.request)).success).toBe(false);
        expect((await execute(sim, split.request)).success).toBe(false);
        expect(await remaining(sim)).toBe(1n);
      }
      const calls = body.logs.filter((l) =>
        grant.recipients.some((r) => BigInt(l.address) === BigInt(r)),
      );
      expect(calls.map((l) => BigInt(l.address))).toEqual(
        body.success ? [BigInt(operations), BigInt(treasury)] : [],
      );
      expect(calls.map((l) => BigInt(l.topics[0]))).toEqual(
        body.success ? [BigInt(wallet), BigInt(wallet)] : [],
      );
    }
    await existingRoute(13n);
    await existingRoute(12n);
    await authorize(
      treasuryModuleAction(wallet, executor, kind, { remove: true }),
    );
    expect(await installed()).toBe(false);
    expect(await read("revision")).toBe(2n);
    await expect(checkTreasuryBatch(client, pin, original)).rejects.toThrow(
      "stale",
    );
    // Even if cleanup had failed, the wallet itself must reject the executor.
    const revoked = await context(executor, node.url);
    expect((await verify(revoked, request)).success).toBe(false);
    const {
      args: [, packed],
    } = decodeFunctionData({
      abi: parseAbi(["function execute(bytes32,bytes)"]),
      data: dispatch.data,
    });
    // The packed single call starts with the wallet (20) and call value (32).
    const inner = sliceHex(packed, 52);
    expect(
      (
        await revoked.call({
          caller: executor,
          to: wallet,
          data: inner,
          value: 0n,
          gas: 1000000n,
          isStatic: false,
        })
      ).success,
    ).toBe(false);
    await existingRoute(12n);
    const recovery = encodeFunctionData({
      abi: compiled.abi,
      functionName: "recoverFees",
    });
    expect(
      (
        await revoked.call({
          caller: fixtureOwner.address,
          to: executor,
          data: recovery,
          value: 0n,
          gas: 1000000n,
          isStatic: false,
        })
      ).success,
    ).toBe(false);
    await authorize({ to: executor, data: recovery });
    expect(await client.getBalance({ address: executor })).toBe(0n);
    await anvil.setBalance({ address: executor, value: maxFee * 2n });
    await install();
    expect(await read("revision")).toBe(3n);
    await checkTreasuryBatch(client, pin, batch(12n, 3n));
    expect(
      (await verify(await context(executor, node.url), batch(12n, 3n).request))
        .success,
    ).toBe(true);
    expect(
      (await verify(await context(executor, node.url), batch().request))
        .success,
    ).toBe(false);
    const recipients = [treasury, operations, outsider];
    const pq = ["0x01", "0x02", "0x03"].map((k) =>
      padHex(k as Hex, { size: 40 }),
    );
    // A grant can hold unselected PQ keys. VERIFY reads all keys for voting.
    for (const [i, config] of [
      { ...common, treasury },
      { ...common, threshold: 3, recipients },
      ...[1, 2, 3].map((threshold) => ({
        ...common,
        recipients,
        threshold,
        keys: [
          ...common.keys.slice(0, threshold - 1),
          ...pq.slice(threshold - 1),
        ],
      })),
    ].entries()) {
      await authorize(
        treasuryModuleAction(wallet, executor, kind, { remove: true }),
      );
      await authorize(
        treasuryModuleAction(wallet, executor, kind, { install: config }),
      );
      const destinations =
        "recipients" in config ? config.recipients : [treasury];
      const largest = reviewTreasuryBatch(config, {
        revision: 5n + 2n * BigInt(i),
        remaining: 20n,
        nonce: 1n,
        fees: request.fees,
        signers: config.keys.slice(0, config.threshold),
        actions: Array.from({ length: 8 }, (_, j) => ({
          to: destinations[j % destinations.length],
          value: 1n,
        })),
      });
      await checkTreasuryBatch(client, pin, largest);
      const hybrid = largest.proofs.some((p) => p.proofLength !== 65);
      const simulate = hybrid ? estimateHybridVerify : verify;
      const fork = await context(executor, node.url);
      const verification = await simulate(fork, largest.request);
      expect(verification.success).toBe(true);
      const proofGas = largest.request.frames
        .slice(0, config.threshold)
        .reduce((sum, f) => sum + f.limits.execution, 0n);
      // The proof limits include their entry costs. VERIFY enters the warm sender.
      const entryGas = 100n;
      const prefix = proofGas + entryGas + verification.gasUsed;
      expect(prefix).toBeLessThanOrEqual(100000n);
      if (!hybrid) {
        expect((await execute(fork, largest.request)).success).toBe(true);
        expect(await remaining(fork)).toBe(12n);
      }
      console.info(
        kind,
        hybrid ? "modeled PQ" : "signed",
        config.threshold,
        "proofs",
        destinations.length,
        "recipients, 8 calls, prefix gas",
        prefix.toString(),
      );
    }
  }, 60000);
}
