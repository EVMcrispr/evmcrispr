import { describe, expect, test } from "bun:test";
import { type Hex, numberToHex } from "viem";
import * as frames from "../../src";

const specCommit = "c1f411a6865502735085d31db56703b33103ff21";
const verifier = "0x2222222222222222222222222222222222222222";
const genesisHash = numberToHex(42, { size: 32 });
const devnetGenesis =
  "0x5007c225d6a8656c8d3e01ec3cfa9823490b8df1f5e3835999162d7bfc48a758";
const draft = {
  chainId: 31337n,
  nonce: 0n,
  nonceKeys: [],
  sender: verifier,
  frames: [
    {
      mode: 3,
      flags: 0,
      target: null,
      valueWei: 0n,
      limits: { execution: 8000n, state: 0n },
      key: numberToHex(1, { size: 32 }),
      message: numberToHex(0, { size: 40 }),
      proofLength: 1,
    },
  ],
  fees: { maxFeeWei: 10n ** 18n, maxPriorityFeePerGasWei: 1n },
  blobVersionedHashes: [],
} as const;
const review = frames.reviewProofFrameTransaction(draft);
const deployment = {
  profileId: `eip8141-proof-${specCommit}`,
  specCommit,
  fixtureRelease: "local-fixture-v1",
  chainId: 31337n,
  genesisHash,
  fork: { name: "Test", timestamp: 100n },
  verifiers: [verifier],
  rpcMethods: ["eth_chainId", "eth_getBlockByNumber"],
} as const;

const reads = [
  { method: "eth_chainId", params: [] },
  { method: "eth_getBlockByNumber", params: ["0x0", false] },
  { method: "eth_getBlockByNumber", params: ["latest", false] },
];
const genesis = { hash: genesisHash, number: "0x0" };
const head = { timestamp: "0x64" };
const responses = ["0x7a69", genesis, head];

describe("guarded proof provider", () => {
  test("checks a trusted test deployment before calling and again before returning", async () => {
    const pinned = structuredClone(
      deployment,
    ) satisfies frames.ProofFrameDeployment;
    const source = structuredClone(draft);
    const original = frames.reviewProofFrameTransaction(source);
    const calls: unknown[] = [];
    const result = await frames.requestProofFrameTransaction(
      original,
      pinned,
      async (query) => {
        Object.assign(source, { nonce: 1n });
        Object.assign(pinned.fork, { timestamp: 101n });
        calls.push(query);
        return responses[(calls.length - 1) % 3];
      },
      async (reviewed) => {
        expect(calls).toEqual(reads);
        expect(reviewed.request.nonce).toBe(0n);
        expect(
          reviewed.proofs[0].resolvedClaim.endsWith(
            review.wideSigHash.slice(2),
          ),
        ).toBe(true);
        return ["0xff"];
      },
    );
    expect(calls).toEqual([...reads, ...reads]);
    expect(
      frames.decodeProofFrameTransaction(result.rawTransaction).nonce,
    ).toBe(0n);
    expect(result.txHash).toBe(review.txHash);
  });
  async function refuses(
    profile: unknown,
    input = review,
    replies: unknown[] = responses,
  ) {
    let i = 0;
    let invoked = false;
    await expect(
      frames.requestProofFrameTransaction(
        input,
        profile as frames.ProofFrameDeployment,
        async () => replies[i++],
        async () => {
          invoked = true;
          return ["0xff"];
        },
      ),
    ).rejects.toThrow();
    expect(invoked).toBe(false);
  }
  test("the built-in candidate is offline only and historical devnet 0 is incompatible", async () => {
    expect(review.profileId).toBe(deployment.profileId);
    expect(frames.proofFrameCandidate).toMatchObject({
      specCommit,
      chainId: null,
      genesisHash: null,
      fixtureRelease: null,
      fork: null,
      rpcMethods: null,
    });
    expect(frames.jointDevnet0).toMatchObject({
      chainId: 705632405n,
      genesisHash: devnetGenesis,
      fixtureRelease: "tests-hegota-devnet@v0.1.0",
      fork: { name: "Bogota", timestamp: 1797254880n },
    });
    for (const profile of [
      undefined,
      null,
      frames.proofFrameCandidate,
      frames.jointDevnet0,
      { id: "ethrex-hegota-devnet", txType: 6 },
    ])
      await refuses(profile);
  });
  test("fails closed for missing, incompatible or legacy deployment metadata", async () => {
    for (const field of Object.keys(deployment))
      await refuses({ ...deployment, [field]: undefined });
    for (const changes of [
      { profileId: "ethrex-hegota-devnet" },
      { specCommit: "2a8d5a46622e01fe04eb602965c33fdd1cc6d57f" },
      { chainId: 1n },
      { genesisHash: "0x01" },
      { genesisHash: devnetGenesis },
      { genesisHash: numberToHex(0, { size: 32 }) },
      { fork: { timestamp: 0n } },
      { fork: { name: "Test", timestamp: -1n } },
      { fixtureRelease: " " },
      { fixtureRelease: "tests-hegota-devnet@v0.1.0" },
      { fixtureRelease: "58942c65b3f1e13b4fc513d5a0b0ab22455ae252" },
      { rpcMethods: ["eth_chainId"] },
      { rpcMethods: "eth_getBlockByNumber,eth_chainId" },
      { verifiers: [genesisHash] },
      { verifiers: ["0x00000000000000000000000000000000000081a1"] },
      { verifiers: [] },
      { ...deployment, txType: 6 },
    ])
      await refuses({ ...deployment, ...changes });
  });
  test("known legacy IDs cannot be repinned under another profile name", async () => {
    for (const chainId of [
      705632405n,
      3151908n,
      1337n,
      81411n,
      81412n,
      81413n,
    ]) {
      const input = frames.reviewProofFrameTransaction({ ...draft, chainId });
      await refuses({ ...deployment, chainId }, input, [
        numberToHex(chainId),
        genesis,
        head,
      ]);
    }
  });
  test("blocks devnet 0 even if a different chain ID is advertised at its genesis", async () => {
    await refuses({ ...deployment, genesisHash: devnetGenesis }, review, [
      "0x7a69",
      { ...genesis, hash: devnetGenesis },
      head,
    ]);
  });
  test("a fabricated digest is never given to the provider", async () => {
    await refuses(deployment, { ...review, sigHash: genesisHash });
  });
  test("rejects mismatched, unavailable or malformed fresh RPC evidence", async () => {
    for (const replies of [
      ["0x1", genesis, head],
      ["31337", genesis, head],
      ["0x07a69", genesis, head],
      ["0x7a69", { ...genesis, hash: devnetGenesis }, head],
      ["0x7a69", { ...genesis, number: "0x1" }, head],
      ["0x7a69", null, head],
      ["0x7a69", genesis, null],
      ["0x7a69", genesis, { timestamp: "0x63" }],
      ["0x7a69", genesis, { timestamp: 101 }],
      ["0x7a69", genesis, { timestamp: "0x064" }],
    ])
      await refuses(deployment, review, replies);
  });
  test("cannot loosen the fork gate during checks", async () => {
    const pinned = { ...deployment, fork: { name: "Test", timestamp: 101n } };
    let i = 0;
    await expect(
      frames.requestProofFrameTransaction(
        review,
        pinned,
        async () => {
          pinned.fork.timestamp = 0n;
          return responses[i++ % 3];
        },
        async () => ["0xff"],
      ),
    ).rejects.toThrow(/fork/);
  });
  test("detects a network switch while the provider was working", async () => {
    let i = 0;
    await expect(
      frames.requestProofFrameTransaction(
        review,
        deployment,
        async () => [...responses, "0x1", genesis, head][i++],
        async () => ["0xff"],
      ),
    ).rejects.toThrow(/chain/i);
  });
  test("rechecks the reviewed input even for a complete provider response", async () => {
    const { proofLength: _, ...claim } = draft.frames[0];
    const changed = frames.encodeProofFrameTransaction({
      ...draft,
      nonce: 1n,
      frames: [{ ...claim, proof: "0xff" }],
    });
    let i = 0;
    await expect(
      frames.requestProofFrameTransaction(
        review,
        deployment,
        async () => responses[i++ % 3],
        async () => changed,
      ),
    ).rejects.toThrow(/the review/);
  });
});

test("failed or aborted RPC reads hide transport details and never call a provider", async () => {
  for (const name of ["Error", "AbortError"]) {
    let invoked = false;
    const call = frames.requestProofFrameTransaction(
      review,
      deployment,
      async () => {
        throw Object.assign(
          new Error("403 https://rpc.invalid/sensitive-token"),
          { name },
        );
      },
      async () => {
        invoked = true;
        return ["0xff"];
      },
    );
    const failure = await call.catch((e) => e as Error);
    expect(failure).toBeInstanceOf(Error);
    if (failure instanceof Error) {
      expect(failure.message).toContain("eth_chainId");
      expect(failure.message).not.toContain("sensitive-token");
      expect(failure.name).toBe(name);
      expect(failure.cause).toBeUndefined();
    }
    expect(invoked).toBe(false);
  }
});

test("a proof-free request needs no verifier addresses", async () => {
  const input = frames.reviewProofFrameTransaction({
    ...draft,
    frames: [
      {
        mode: 1,
        flags: 3,
        target: null,
        valueWei: 0n,
        limits: { execution: 8000n, state: 0n },
        data: "0x",
      },
    ],
  });
  let i = 0;
  const result = await frames.requestProofFrameTransaction(
    input,
    { ...deployment, verifiers: [] },
    async () => responses[i++ % 3],
    async () => [],
  );
  expect(result.rawTransaction).toBe(input.signingPreimage);
});

test("pre-deployment checks pin only the selected protocol verifier", async () => {
  const calls: unknown[] = [];
  const request: frames.ProofFrameRpc = async (q) => {
    calls.push(q);
    return responses[(calls.length - 1) % 3];
  };
  const pq = "0x00000000000000000000000000000000000081a3";
  const pin = { ...deployment, verifiers: [pq] } as const;
  const check = async (target: Hex, profile: frames.ProofFrameDeployment) =>
    frames.verifyProofFrameDeployment(profile, 31337n, request, target);
  await expect(check(pq, pin)).resolves.toBeUndefined();
  await expect(
    frames.verifySecp256k1Deployment(pin, 31337n, request),
  ).rejects.toThrow(/verifier/i);
  await expect(check(pq, deployment)).rejects.toThrow(/verifier/i);
  await expect(check(verifier, deployment)).rejects.toThrow(/verifier/i);
  expect(calls).toEqual(reads);
});
