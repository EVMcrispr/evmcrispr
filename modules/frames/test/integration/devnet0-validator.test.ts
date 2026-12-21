import { afterAll, beforeAll, expect, it } from "bun:test";
import type { SimOpcode } from "@evmcrispr/sdk";
import { silentReport } from "@evmcrispr/sdk/host";
import { type LocalNode, startNode } from "@evmcrispr/test-utils";
import {
  finalizeDevnet0Transaction,
  jointDevnet0,
} from "@evmcrispr/viem-frames";
import {
  type Address,
  concatHex,
  createTestClient,
  encodeFunctionData,
  type Hex,
  http,
  keccak256,
  padHex,
  publicActions,
  walletActions,
  zeroAddress,
  zeroHash,
} from "viem";
import { createRevmBackend } from "../../../sim/src/lib/revm-backend";
import {
  DETERMINISTIC_DEPLOYER,
  leanSphincsFrameValidatorAddress,
  secp256k1FrameValidatorAddress,
} from "../../src/addresses";
import {
  frameAccountFactory8286Abi,
  frameAccountFactory8286Bytecode,
} from "../../src/contracts/artifacts";
import { devnet0AccountReview } from "../../src/devnet0-account";
import { devnet0FrameAccount } from "../../src/devnet0-validator";
import { simulateDevnet0Transaction } from "../../src/simulate/proof";
import { leanSphincsTestSigner } from "../eels/signer";

let node: LocalNode;
const chainId = Number(jointDevnet0.chainId);
const signer: Address = "0x3333333333333333333333333333333333333333";
const publicKey: Hex = padHex("0x1234", { size: 36 });

beforeAll(async () => {
  node = await startNode(["--chain-id", String(chainId)]);
});
afterAll(() => node?.kill());

it("rejects ambiguous or invalid validator identities", () => {
  expect(() => devnet0FrameAccount({ signer: zeroAddress })).toThrow();
  expect(() => devnet0FrameAccount({ publicKey: zeroHash })).toThrow();
  const ambiguous = { publicKey, signer };
  expect(() => devnet0FrameAccount(ambiguous)).toThrow();
});

async function deploy(ref: ReturnType<typeof devnet0FrameAccount>) {
  const client = createTestClient({
    mode: "anvil",
    transport: http(node.url),
    pollingInterval: 10,
  })
    .extend(publicActions)
    .extend(walletActions);
  const owner = (await client.getAddresses())[0]!;
  const { validator, account, profile, factory, initData } = ref;
  expect(profile.chainId).toBe(chainId);
  expect([
    leanSphincsFrameValidatorAddress,
    secp256k1FrameValidatorAddress,
  ]).not.toContain(validator);
  async function send(to: Address, data: Hex) {
    const hash = await client.sendTransaction({
      chain: null,
      account: owner,
      to,
      data,
      gas: 8000000n,
    });
    expect((await client.waitForTransactionReceipt({ hash })).status).toBe(
      "success",
    );
  }
  if (!(await client.getCode({ address: factory })))
    await send(
      DETERMINISTIC_DEPLOYER,
      concatHex([zeroHash, frameAccountFactory8286Bytecode]),
    );
  if (!(await client.getCode({ address: validator })))
    await send(
      DETERMINISTIC_DEPLOYER,
      concatHex([zeroHash, ref.validatorBytecode]),
    );
  await send(
    factory,
    encodeFunctionData({
      abi: frameAccountFactory8286Abi,
      functionName: "createAccount",
      args: [profile.route, validator, initData, 0n],
    }),
  );
  for (const [address, hash] of [
    [account, profile.accountCodeHash],
    [validator, profile.validators[0].codeHash],
    [ref.validatorHelper, ref.validatorHelperHash],
  ] as const) {
    expect(keccak256((await client.getCode({ address }))!)).toBe(hash);
  }

  return client;
}

function context(
  backend: Awaited<ReturnType<typeof createRevmBackend>>,
  account: Address,
) {
  return backend.simContext!(
    {
      type: "module",
      module: "frames",
      kind: "frame",
      chainId,
      from: account,
      data: {},
      description: {
        title: "",
        detail: "",
        meta: "",
        steps: [],
        notes: [],
      },
    },
    { report: silentReport },
  );
}

for (const pq of [false, true]) {
  const scheme = pq ? "leanSPHINCS" : "secp256k1";
  it(`deploys a pinned Devnet 0 ${scheme} account, and approves only a matching stack claim`, async () => {
    const route = pq ? 1 : 0;
    const ref = devnet0FrameAccount(
      pq ? { publicKey, route } : { signer, route },
    );
    const { account } = ref;
    await deploy(ref);
    // Exercise the real account and both helper programs. Only the Devnet 0
    // opcodes are supplied by the test. The protocol proof is presumed valid.
    const backend = await createRevmBackend({
      chainId,
      upstreamRpcUrl: node.url,
    });
    const review = devnet0AccountReview(
      pq ? { publicKey, route } : { signer, route },
      {
        nonce: 2n,
        verifyGas: 78000n,
        fees: { maxFeeWei: 10n ** 16n, maxPriorityFeePerGasWei: 1n },
        actions: [{ to: account, value: 0n }],
        gas: 30000n,
      },
    );
    const [proof, verify] = review.request.frames;
    if (proof.mode !== 3 || verify.mode !== 1) throw Error();
    expect(review.request.sender).toBe(account);
    const digest = BigInt(review.sigHash);
    const key = BigInt(pq ? keccak256(publicKey) : signer);
    const verifier = pq ? 0x81a3n : 0x81a1n;
    expect(BigInt(proof.key)).toBe(key);
    expect(BigInt(proof.target!)).toBe(verifier);
    for (const [claimVerifier, claimKey, claimMessage, accepted] of [
      [verifier, key, digest, true],
      [verifier, key, 0n, false],
      [verifier, key + 1n, digest, false],
      [verifier ^ 2n, key, digest, false],
    ] as const) {
      const sim = context(backend, account);
      const opcodes: SimOpcode[] = [
        {
          opcode: 0xb0,
          name: "TXPARAM",
          pops: 1,
          run: ({ operands: [id] }) => {
            if (id === 2n) return { push: BigInt(account) };
            if (id === 8n) return { push: digest };
            if (id === 9n) return { push: 3n };
            if (id === 10n) return { push: 1n };
            return { fail: "Unexpected TXPARAM" };
          },
        },
        {
          opcode: 0xb3,
          name: "FRAMEPARAM",
          pops: 2,
          run: ({ operands: [i, id] }) => {
            if (id === 0n)
              return { push: i === 0n ? verifier : BigInt(account) };
            if (id === 2n) return { push: [3n, 1n, 2n][Number(i)] };
            if (id === 6n) return { push: 3n };
            if (id === 7n) return { push: 0n };
            return { fail: "Unexpected FRAMEPARAM" };
          },
        },
        {
          opcode: 0xb4,
          name: "HASCLAIM",
          pops: 3,
          run: ({ operands: [target, k, msg] }) => ({
            push:
              target === claimVerifier && k === claimKey && msg === claimMessage
                ? 1n
                : 0n,
          }),
        },
        {
          opcode: 0xaa,
          name: "APPROVE",
          pops: 3,
          run: ({ operands: [offset, size, scope] }) =>
            scope === 3n
              ? { return: { offset, size } }
              : { fail: "Unexpected scope" },
        },
      ];
      const result = await sim.withOpcodes(opcodes, () =>
        sim.call({
          caller: padHex("0xaa", { size: 20 }),
          to: account,
          data: verify.data,
          gas: verify.limits.execution,
          value: 0n,
          isStatic: true,
          schedule: "proof",
          observe: [0xb4, 0xaa],
        }),
      );
      expect(result.success).toBe(accepted);
      expect(result.steps?.map((s) => s.opcode)).toEqual(
        accepted ? [0xb4, 0xaa] : [0xb4],
      );
      if (accepted) expect(result.returnData).toBe(padHex("0x03"));
    }
  }, 30000);
}

it.skipIf(!process.env.EELS_PYTHON)(
  "verifies a route 0 leanSPHINCS envelope and settles its atomic batch on revm",
  async () => {
    const identity = await leanSphincsTestSigner();
    const options = { publicKey: identity.publicKey, route: 0 } as const;
    const ref = devnet0FrameAccount(options);
    const { account } = ref;
    const client = await deploy(ref);
    const funded = 10n ** 18n;
    await client.setBalance({ address: account, value: funded });
    await client.mine({ blocks: 1 });
    const fresh = async () =>
      context(
        await createRevmBackend({ chainId, upstreamRpcUrl: node.url }),
        account,
      );
    const nonce = BigInt(
      await client.getTransactionCount({ address: account }),
    );
    const recipient = padHex("0x1234", { size: 20 });
    const transfer = {
      mode: "sender",
      target: recipient,
      value: 7n,
      data: "0x",
      gas: 30000n,
      stateGas: 200_000n,
    } as const;
    const batch = {
      nonce,
      fees: { maxFeeWei: 10n ** 16n, maxPriorityFeePerGasWei: 1n },
      verifyGas: 78000n,
      body: [
        { ...transfer, atomic: true },
        { ...transfer, value: 12n },
      ],
    };
    const review = devnet0AccountReview(options, batch);
    await expect(
      simulateDevnet0Transaction(structuredClone(review), await fresh()),
    ).rejects.toThrow(/original Devnet 0 review/);
    const preview = await simulateDevnet0Transaction(review, await fresh());
    expect(preview.authorization).toBe("unknown");
    expect(preview.txHash).toBeUndefined();
    async function sign(request: typeof review, digest = request.sigHash) {
      const signature = await identity.sign(concatHex([digest, "0x00000000"]));
      return finalizeDevnet0Transaction(request, [
        concatHex([identity.publicKey, signature]),
      ]);
    }
    const signed = await sign(review);
    const sim = await fresh();
    const before = await sim.getBalance(recipient);
    const verifyLeanSphincs = identity.verify;
    const bad = await sign(review, zeroHash);
    await expect(
      simulateDevnet0Transaction(review, sim, {
        rawTransaction: bad.serialized,
        verifyLeanSphincs,
      }),
    ).rejects.toThrow(/proof/i);
    expect(await sim.getNonce(account)).toBe(nonce);
    const verifiedBytes = {
      rawTransaction: signed.serialized,
      verifyLeanSphincs,
    };
    // A successful return without the observed digest lookup cannot authorize.
    const incomplete = await fresh();
    const call = incomplete.call.bind(incomplete);
    incomplete.call = async (input) => {
      const result = await call(input);
      return {
        ...result,
        steps: result.steps?.filter(
          (s) => s.opcode !== 0xb0 || s.stack[0] !== 8n,
        ),
      };
    };
    await expect(
      simulateDevnet0Transaction(review, incomplete, verifiedBytes),
    ).rejects.toThrow(/HASCLAIM/);
    expect(await incomplete.getNonce(account)).toBe(nonce);
    const result = await simulateDevnet0Transaction(review, sim, verifiedBytes);
    expect(result.authorization).toBe("verified");
    expect(result.validation).toMatchObject({
      scheme: "leanSPHINCS",
      hasClaim: true,
      approve: 3,
    });
    expect(result.txHash).toBe(signed.txHash);
    expect(result.execution).toBe("success");
    expect(result.frameReceipts.map((f) => f.status)).toEqual([
      "success",
      "success",
      "success",
      "success",
    ]);
    expect((await sim.getBalance(recipient)) - before).toBe(19n);
    expect(await sim.getBalance(account)).toBe(funded - 19n - result.fee);
    expect(await sim.getNonce(account)).toBe(nonce + 1n);
    const failing = devnet0AccountReview(options, {
      ...batch,
      body: [
        batch.body[0],
        { ...transfer, target: account, value: 0n, data: "0xdeadbeef" },
      ],
    });
    await expect(
      simulateDevnet0Transaction(failing, await fresh(), verifiedBytes),
    ).rejects.toThrow(/differs/);
    const fork = await fresh();
    const rolledBack = await simulateDevnet0Transaction(failing, fork, {
      rawTransaction: (await sign(failing)).serialized,
      verifyLeanSphincs,
    });
    expect(rolledBack.execution).toBe("reverted");
    expect(rolledBack.frameReceipts[2].rolledBack).toBe(true);
    expect(rolledBack.frameReceipts[3].status).toBe("reverted");
    expect(await fork.getBalance(recipient)).toBe(before);
    expect(await fork.getBalance(account)).toBe(funded - rolledBack.fee);
    expect(await fork.getNonce(account)).toBe(nonce + 1n);
  },
  30000,
);
