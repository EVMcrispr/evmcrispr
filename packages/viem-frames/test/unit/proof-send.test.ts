import { describe, expect, test } from "bun:test";
import { type Hex, numberToHex, padHex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import * as frames from "../../src";

const account = privateKeyToAccount(generatePrivateKey());
const sender = "0x1111111111111111111111111111111111111111";
const proof = {
  mode: 3,
  flags: 0,
  target: frames.proofFrameCandidate.provisionalVerifiers.secp256k1,
  limits: { execution: 4000n, state: 0n },
  valueWei: 0n,
  key: padHex(account.address),
  message: numberToHex(0, { size: 32 }),
  proofLength: 65,
} as const;
const verify = {
  mode: 1,
  flags: 3,
  target: null,
  limits: { execution: 60000n, state: 100n },
  valueWei: 0n,
  data: "0x",
} as const;
const call = {
  mode: 2,
  flags: 0,
  target: "0x2222222222222222222222222222222222222222",
  limits: { execution: 50000n, state: 500n },
  valueWei: 0n,
  data: "0x1122",
} as const;
const atomic = { ...call, flags: 4 };
const input = {
  chainId: 31337n,
  nonce: 0n,
  nonceKeys: [],
  sender,
  frames: [proof, verify, atomic, atomic, call, atomic, call, call],
  fees: { maxFeeWei: 10n ** 18n, maxPriorityFeePerGasWei: 1n },
  blobVersionedHashes: [],
} as const;
const review = frames.reviewProofFrameTransaction(input);
const log = { address: sender, topics: [proof.message], data: "0xff" } as const;
function receipt(statuses: (0 | 1 | 2)[] = [1, 1, 1, 1, 1, 1, 1, 1]) {
  return {
    transactionHash: review.txHash,
    payer: sender,
    frames: statuses.map((status, i) => ({
      status,
      gasUsed: {
        execution: status === 2 ? 0n : i === 0 ? 4000n : 5000n,
        state: 0n,
      },
      logs: [] as { address: Hex; topics: readonly Hex[]; data: Hex }[],
    })),
  } satisfies frames.ProofFrameReceipt;
}

describe("self-paid proof receipt", () => {
  const decode = (value: unknown) =>
    frames.decodeProofFrameReceipt(review, value);
  test("includes the unflagged final member in each rollback and preserves independent logs", () => {
    const result = receipt([1, 1, 1, 0, 2, 1, 0, 1]);
    result.frames[7].logs.push(log);
    result.frames[7].gasUsed.state = 77n;
    const decoded = decode(result);
    expect(decoded.frames.map((f) => [f.index, f.outcome])).toEqual([
      [0, "committed"],
      [1, "committed"],
      [2, "rolled-back"],
      [3, "reverted"],
      [4, "skipped"],
      [5, "rolled-back"],
      [6, "reverted"],
      [7, "committed"],
    ]);
    result.frames[7].logs.pop();
    expect(decoded.frames[7]).toMatchObject({
      status: 1,
      logs: [log],
      gasUsed: { execution: 5000n, state: 77n },
    });
  });
  for (const target of Object.values(
    frames.proofFrameCandidate.provisionalVerifiers,
  )) {
    test(`only an insufficient balance can revert before the exceptional halt at ${target}`, () => {
      const partial = (valueWei: bigint) => {
        const r = frames.reviewProofFrameTransaction({
          ...input,
          frames: [proof, verify, { ...call, target, valueWei }],
        });
        const value = receipt([1, 1, 0]);
        value.transactionHash = r.txHash;
        value.frames[2].gasUsed.execution = 2600n;
        return frames.decodeProofFrameReceipt(r, value).frames[2];
      };
      expect(partial(1n).outcome).toBe("reverted");
      expect(() => partial(0n)).toThrow(/invalid proof frame receipt/i);
    });
    test(`only proof frames can succeed at ${target}`, () => {
      const r = frames.reviewProofFrameTransaction({
        ...input,
        frames: [proof, verify, atomic, { ...call, target }],
      });
      const decodeBody = (a: 0 | 1, b: 0 | 1 | 2) => {
        const value = receipt([1, 1, a, b]);
        value.transactionHash = r.txHash;
        if (b === 0) value.frames[3].gasUsed.execution = call.limits.execution;
        return frames.decodeProofFrameReceipt(r, value).frames[3];
      };
      expect(decodeBody(0, 2).outcome).toBe("skipped");
      expect(decodeBody(1, 0).outcome).toBe("reverted");
      expect(() => decodeBody(1, 1)).toThrow(/invalid proof frame receipt/i);
      const self = frames.reviewProofFrameTransaction({
        ...input,
        sender: target,
      });
      expect(() =>
        frames.decodeProofFrameReceipt(self, {
          ...receipt(),
          payer: target,
          transactionHash: self.txHash,
        }),
      ).toThrow(/invalid proof frame receipt/i);
    });
  }
  test("requires the exact EIP-7708 transfer event before any execution logs only for committed transfers", () => {
    const r = frames.reviewProofFrameTransaction({
      ...input,
      frames: [
        proof,
        verify,
        { ...atomic, valueWei: 42n },
        { ...call, target: null, valueWei: 1n },
      ],
    });
    const topic =
      "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
    const from = padHex(sender);
    const to = padHex(call.target);
    const transfer = {
      address: "0xfffffffffffffffffffffffffffffffffffffffe",
      topics: [topic, from, to],
      data: numberToHex(42n, { size: 32 }),
    } as const;
    const decodeTransfer = (
      logs: frames.ProofFrameReceipt["frames"][number]["logs"],
      final: 0 | 1 = 1,
    ) => {
      const value = receipt([1, 1, 1, final]);
      value.transactionHash = r.txHash;
      value.frames[2].logs.push(...logs);
      return frames.decodeProofFrameReceipt(r, value).frames[2];
    };
    expect(decodeTransfer([transfer, log]).outcome).toBe("committed");
    expect(decodeTransfer([], 0).outcome).toBe("rolled-back");
    expect(() => decodeTransfer([transfer], 0)).toThrow(
      /invalid proof frame receipt/i,
    );
    for (const bad of [
      [],
      [log, transfer],
      [{ ...transfer, address: sender }],
      [{ ...transfer, topics: [proof.message, from, to] }],
      [{ ...transfer, topics: [topic, to, to] }],
      [{ ...transfer, topics: [topic, from, from] }],
      [{ ...transfer, topics: [topic, from, to, to] }],
      [{ ...transfer, data: proof.message }],
      [{ ...transfer, data: "0x2a" }],
    ] as const)
      expect(() => decodeTransfer(bad)).toThrow(/invalid proof frame receipt/i);
  });
  test("a standalone revert leaves earlier groups intact", () => {
    const result = receipt([1, 1, 1, 1, 1, 1, 1, 0]);
    expect(decode(result).frames.map((f) => f.outcome)).toEqual([
      "committed",
      "committed",
      "committed",
      "committed",
      "committed",
      "committed",
      "committed",
      "reverted",
    ]);
  });
  test("rejects foreign, incomplete, duplicate, or malformed receipts", () => {
    const ok = receipt();
    for (const bad of [
      null,
      { ...ok, transactionHash: proof.message },
      { ...ok, payer: call.target },
      { ...ok, status: 1 },
      { ...ok, frames: ok.frames.slice(1) },
      { ...ok, frames: [...ok.frames, ok.frames[0]] },
      { ...ok, frames: Array(8) },
      { ...ok, frames: [...ok.frames.slice(0, 7), {}] },
    ])
      expect(() => decode(bad)).toThrow(/invalid proof frame receipt/i);
  });
  test("requires successful validation and exact skip suffixes", () => {
    for (const bad of [
      receipt([0, 1, 1, 1, 1, 1, 1, 1]),
      receipt([1, 0, 1, 1, 1, 1, 1, 1]),
      receipt([1, 1, 1, 2, 2, 1, 1, 1]),
      receipt([1, 1, 0, 2, 1, 1, 1, 1]),
      receipt([1, 1, 0, 0, 2, 1, 1, 1]),
      receipt([1, 1, 0, 2, 2, 2, 2, 1]),
      receipt([1, 1, 1, 1, 1, 1, 1, 2]),
    ])
      expect(() => decode(bad)).toThrow(/invalid proof frame receipt/i);
  });
  test("requires exact proof charge, bounded gas and consistent logs", () => {
    const malformed: [number, object][] = [
      [0, { gasUsed: { execution: 3100n, state: 0n } }],
      [1, { logs: [log] }],
      [0, { logs: [log] }],
      [2, { logs: [log] }],
      [3, { logs: [log] }],
      [4, { logs: [log] }],
      [2, { gasUsed: { execution: 500n, state: 1n } }],
      [3, { gasUsed: { execution: 500n, state: 1n } }],
      [4, { gasUsed: { execution: 1n, state: 0n } }],
      [4, { gasUsed: { execution: 0n, state: 10n } }],
      [7, { gasUsed: { execution: 0n, state: 0n } }],
      [7, { gasUsed: { execution: 50001n, state: 0n } }],
      [7, { gasUsed: { execution: 400n, state: 501n } }],
      [7, { gasUsed: { execution: 500n, state: -1n } }],
      [7, { gasUsed: { execution: 500, state: 0n } }],
      [7, { status: 3 }],
      [7, { status: "0x1" }],
      [7, { logs: null }],
      [7, { logs: [{ ...log, address: "0x12" }] }],
      [7, { logs: [{ ...log, topics: ["0x12"] }] }],
      [7, { logs: [{ ...log, topics: Array(5).fill(proof.message) }] }],
      [7, { logs: [{ ...log, data: "0xf" }] }],
      [7, { logs: Array(1) }],
    ];
    for (const [i, patch] of malformed) {
      const bad = receipt([1, 1, 1, 0, 2, 1, 0, 1]);
      Object.assign(bad.frames[i], patch);
      expect(() => decode(bad)).toThrow(/invalid proof frame receipt/i);
    }
  });
});

const genesisHash = numberToHex(42, { size: 32 });
async function sign(
  review: frames.ProofFrameReview,
  signer = account,
): Promise<Hex> {
  const signature = await signer.sign({ hash: review.sigHash });
  const parity = Number.parseInt(signature.slice(-2), 16) - 27;
  return `0x0${parity}${signature.slice(2, -2)}`;
}

function fixture() {
  const events: string[] = [];
  const sent: Hex[] = [];
  const controller = new AbortController();
  const host: frames.ProofFrameHost = {
    deployment: {
      profileId: frames.proofFrameCandidate.id,
      specCommit: frames.proofFrameCandidate.specCommit,
      fixtureRelease: "local-fixture-v1",
      chainId: 31337n,
      genesisHash,
      fork: { name: "Test", timestamp: 100n },
      verifiers: [proof.target],
      rpcMethods: ["eth_chainId", "eth_getBlockByNumber"],
    },
    signal: controller.signal,
    request: async (q) =>
      q.method === "eth_chainId"
        ? "0x7a69"
        : q.params[0] === "0x0"
          ? { hash: genesisHash, number: "0x0" }
          : { timestamp: "0x64" },
    rehearse: async (r) => {
      events.push("rehearse");
      return r === review && Object.isFrozen(r.request.frames[2].limits);
    },
    revalidate: async (r, stage) => {
      if (r === review) events.push(stage);
    },
    provider: async (r) => {
      if (r === review) events.push("provider");
      return [await sign(r)];
    },
    send: async (raw, r) => {
      events.push("submit");
      sent.push(raw);
      return r.txHash;
    },
    onSent: (hash) => {
      if (hash === review.txHash) events.push("sent");
    },
    wait: async (hash) => {
      if (hash === review.txHash) events.push("wait");
      return receipt();
    },
  };
  return { host, events, sent, controller };
}
const run = (host: frames.ProofFrameHost) =>
  frames.sendProofFrameTransaction(review, host);

describe("host-driven proof sender", () => {
  test("gates signing on the frozen rehearsal, reports the verified hash before waiting", async () => {
    const { host, events, sent } = fixture();
    const result = await run(host);
    expect(events).toEqual([
      "rehearse",
      "sign",
      "provider",
      "send",
      "submit",
      "sent",
      "wait",
    ]);
    expect(result).toMatchObject({
      txHash: review.txHash,
      payer: sender,
      preflight: "unavailable",
    });
    expect(result.frames[2]).toMatchObject({ index: 2, outcome: "committed" });
    expect(sent).toEqual([
      frames.finalizeProofFrameTransaction(review, [await sign(review)])
        .rawTransaction,
    ]);
  });
  test("accepts a complete signed transaction and preflights the same bytes", async () => {
    const { host, sent } = fixture();
    const raw = frames.finalizeProofFrameTransaction(review, [
      await sign(review),
    ]).rawTransaction;
    host.provider = async () => raw;
    host.preflight = async (bytes, r) => bytes === raw && r === review;
    expect((await run(host)).preflight).toBe("passed");
    expect(sent).toEqual([raw]);
  });
  test("declines missing or negative rehearsal and vetoes before signing", async () => {
    for (const patch of [
      { rehearse: undefined },
      { rehearse: async () => false },
      { rehearse: async () => "yes" },
      {
        revalidate: async () => {
          throw new Error("changed");
        },
      },
      { wait: undefined },
      { maxRetries: Infinity },
      { maxRetries: 0.5 },
    ]) {
      const { host, events } = fixture();
      Object.assign(host, patch);
      await expect(run(host)).rejects.toThrow();
      expect(events).not.toContain("provider");
    }
  });
  test("rejects unsupported claim, fees approval or body shape before rehearsal", async () => {
    for (const operations of [
      [proof, proof, verify, call],
      [{ ...proof, target: sender }, verify, call],
      [{ ...proof, key: genesisHash.replace("0x0", "0x1") }, verify, call],
      [{ ...proof, message: genesisHash }, verify, call],
      [{ ...proof, proofLength: 64 }, verify, call],
      [{ ...proof, limits: { execution: 3099n, state: 0n } }, verify, call],
      [proof, { ...verify, flags: 2 }, call],
      [proof, verify],
      [proof, verify, verify],
      [proof, verify, { ...call, flags: 1 }],
    ]) {
      const r = frames.reviewProofFrameTransaction({
        ...input,
        frames: operations,
      } as frames.ProofFrameRequest);
      const { host, events } = fixture();
      await expect(frames.sendProofFrameTransaction(r, host)).rejects.toThrow(
        /self-paid/i,
      );
      expect(events).toEqual([]);
    }
  });
  test("rejects noncanonical or foreign proofs, and altered signed requests, before preflight", async () => {
    const valid = await sign(review);
    const changed = frames.reviewProofFrameTransaction({ ...input, nonce: 1n });
    for (const answer of [
      [await sign(review, privateKeyToAccount(generatePrivateKey()))],
      [await sign(changed)],
      [`0x1b${valid.slice(4)}`],
      [`0x00${"00".repeat(32)}${valid.slice(-64)}`],
      [`${valid.slice(0, -64)}${"ff".repeat(32)}`],
      [valid.slice(0, -2)],
      frames.finalizeProofFrameTransaction(changed, [await sign(changed)])
        .rawTransaction,
    ]) {
      const { host, events, sent } = fixture();
      host.provider = async () => answer as Hex | Hex[];
      host.preflight = async () => {
        events.push("preflight");
        return true;
      };
      await expect(run(host)).rejects.toThrow();
      expect(events).not.toContain("preflight");
      expect(sent).toHaveLength(0);
    }
  });
  test("fails closed on negative signed preflight or a changed host", async () => {
    for (const patch of [
      { preflight: async () => false },
      {
        revalidate: async (_: unknown, stage: string) => {
          if (stage === "send") throw new Error("changed");
        },
      },
    ]) {
      const { host, sent } = fixture();
      await expect(run({ ...host, ...patch })).rejects.toThrow();
      expect(sent).toHaveLength(0);
    }
  });
  test("rejects payload hash before onSent and foreign receipts after it", async () => {
    const payloadHash = frames.finalizeProofFrameTransaction(review, [
      await sign(review),
    ]).payloadHash;
    const { host, events } = fixture();
    await expect(
      run({ ...host, send: async () => payloadHash }),
    ).rejects.toThrow(/hash/i);
    expect(events).not.toContain("sent");
    await expect(
      run({
        ...host,
        wait: async () => ({ ...receipt(), transactionHash: payloadHash }),
      }),
    ).rejects.toThrow(/receipt/i);
    expect(events).toContain("sent");
  });
  test("only explicit drops allow bounded identical resubmission without a second signature", async () => {
    const { host, events, sent } = fixture();
    host.maxRetries = 1;
    host.wait = async () => (sent.length === 1 ? "dropped" : receipt());
    await run(host);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(events.filter((e) => e === "provider")).toHaveLength(1);
    expect(events.filter((e) => e === "send")).toHaveLength(2);
    for (const maxRetries of [undefined, 1]) {
      const { host, sent } = fixture();
      await expect(
        run({ ...host, maxRetries, wait: async () => "dropped" }),
      ).rejects.toThrow(/dropped/i);
      expect(sent).toHaveLength((maxRetries ?? 0) + 1);
    }
  });
  test("never retries unknown outcomes, redacts host errors and preserves AbortError", async () => {
    for (const stage of ["rehearse", "provider", "preflight", "send", "wait"]) {
      const { host, sent } = fixture();
      host.maxRetries = 2;
      Object.assign(host, {
        [stage]: async () => {
          throw new DOMException("https://rpc.example/SECRET", "AbortError");
        },
      });
      const error = await run(host).catch((e) => e);
      expect(error.name).toBe("AbortError");
      expect(String(error)).not.toContain("SECRET");
      expect(sent.length).toBe(stage === "wait" ? 1 : 0);
    }
    const { host, sent } = fixture();
    host.maxRetries = 2;
    host.wait = async () => {
      throw new Error("https://rpc.example/SECRET");
    };
    const error = await run(host).catch((e) => e);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).not.toContain("SECRET");
    expect(sent).toHaveLength(1);
  });
  test("cancelling while awaiting a host response prevents the next step", async () => {
    for (const stage of ["rehearse", "provider", "preflight", "wait"]) {
      const { host, events, controller, sent } = fixture();
      host.maxRetries = 1;
      Object.assign(host, {
        [stage]: async () => {
          controller.abort();
          if (stage === "provider") return [await sign(review)];
          return stage === "wait" ? "dropped" : true;
        },
      });
      await expect(run(host)).rejects.toMatchObject({ name: "AbortError" });
      expect(sent.length).toBe(stage === "wait" ? 1 : 0);
      if (stage === "rehearse") expect(events).not.toContain("provider");
    }
  });
  test("binding changes during sign revalidation or before retry stop proof and signed preflight callbacks", async () => {
    for (const stage of ["sign", "retry"]) {
      const { host, events } = fixture();
      const request = host.request;
      host.maxRetries = 1;
      let changed = false;
      host.request = async (q) =>
        changed && q.method === "eth_chainId" ? "0x1" : request(q);
      host.revalidate = async () => {
        if (stage === "sign") changed = true;
      };
      host.preflight = async () => {
        events.push("preflight");
        return true;
      };
      host.wait = async () => {
        changed = true;
        return "dropped";
      };
      await expect(run(host)).rejects.toThrow(/chain/i);
      if (stage === "sign") expect(events).not.toContain("provider");
      else expect(events.filter((e) => e === "preflight")).toHaveLength(1);
    }
  });
  test("pins callbacks, configuration and checks chain, genesis and fork before send and retry", async () => {
    for (const at of ["preflight", "retry"])
      for (const change of ["chain", "genesis", "fork"]) {
        const { host, sent } = fixture();
        host.maxRetries = 1;
        let changed = false;
        const request = host.request;
        host.request = async (q) => {
          if (changed) {
            if (change === "chain" && q.method === "eth_chainId") return "0x1";
            if (change === "genesis" && q.params[0] === "0x0")
              return { number: "0x0", hash: proof.message };
            if (change === "fork" && q.params[0] === "latest")
              return { timestamp: "0x63" };
          }
          return request(q);
        };
        host.preflight = async () => {
          if (at === "preflight") changed = true;
          return true;
        };
        host.wait = async () => {
          changed = true;
          return "dropped";
        };
        const task = run(host);
        host.request = request;
        host.deployment.fork.timestamp = 0n;
        host.deployment.genesisHash = proof.message;
        await expect(task).rejects.toThrow(/chain|genesis|fork/i);
        expect(sent).toHaveLength(at === "retry" ? 1 : 0);
      }
  });
});
