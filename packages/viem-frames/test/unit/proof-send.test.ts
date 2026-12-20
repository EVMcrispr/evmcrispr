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

const pqProof = {
  ...proof,
  target: "0x00000000000000000000000000000000000081a3",
  limits: { execution: 21300n, state: 0n },
  key: `0x${"ab".repeat(36)}`,
  proofLength: 5646,
} as const;
const pqInput = { ...input, frames: [pqProof, verify, call] } as const;
const pqReview = frames.reviewProofFrameTransaction(pqInput);
const signature: Hex = `0x${"55".repeat(5646)}`;

function pqFixture() {
  const { host, events, sent, controller } = fixture();
  host.deployment.verifiers = [pqProof.target];
  host.rehearse = async (r) => {
    events.push("rehearse");
    return r === pqReview;
  };
  host.provider = async () => {
    events.push("provider");
    return [signature];
  };
  host.verifyLeanSphincs = async (key, message, proof, signal) => {
    events.push("verify");
    return (
      key === pqProof.key &&
      message === `${pqReview.sigHash}00000000` &&
      proof === signature &&
      signal === controller.signal
    );
  };
  host.preflight = async () => {
    events.push("preflight");
    return true;
  };
  host.wait = async (transactionHash) => {
    const value = receipt([1, 1, 1]);
    value.frames[0].gasUsed.execution = 21300n;
    return { ...value, transactionHash };
  };
  return { host, events, sent, controller };
}

describe("leanSPHINCS host", () => {
  test("verifies the exact proof and extended digest locally before preflight, then charges the full proof limit", async () => {
    const { host, sent, events } = pqFixture();
    const result = await frames.sendProofFrameTransaction(pqReview, host);
    expect(events).toEqual([
      "rehearse",
      "provider",
      "verify",
      "preflight",
      "submit",
    ]);
    expect(result.frames[0].gasUsed).toEqual({ execution: 21300n, state: 0n });
    expect(frames.decodeProofFrameTransaction(sent[0]).frames[0]).toMatchObject(
      {
        target: pqProof.target,
        key: pqProof.key,
        message: proof.message,
        proof: signature,
      },
    );
  });
  test("requires an explicit verifier and a matching deployment before any signing", async () => {
    for (const patch of [
      { verifyLeanSphincs: undefined },
      { verifyLeanSphincs: true },
      { deployment: fixture().host.deployment },
    ]) {
      const { host, events } = pqFixture();
      Object.assign(host, patch);
      await expect(
        frames.sendProofFrameTransaction(pqReview, host),
      ).rejects.toThrow();
      expect(events).toEqual([]);
    }
  });
  test("rechecks the chain after asynchronous verification before sharing signed bytes", async () => {
    const { host, events } = pqFixture();
    const request = host.request;
    host.request = async (q) =>
      events.includes("verify") && q.method === "eth_chainId"
        ? "0x1"
        : request(q);
    await expect(
      frames.sendProofFrameTransaction(pqReview, host),
    ).rejects.toThrow(/chain/i);
    expect(events).toEqual(["rehearse", "provider", "verify"]);
  });
  test("rejects mixed schemes and malformed claims before rehearsal", async () => {
    for (const operations of [
      [pqProof, proof, verify, call],
      [{ ...pqProof, target: proof.target }, verify, call],
      [{ ...pqProof, limits: { execution: 21299n, state: 0n } }, verify, call],
      [{ ...pqProof, key: proof.key }, verify, call],
      [{ ...pqProof, key: pqProof.key.slice(0, -2) }, verify, call],
      [{ ...pqProof, proofLength: 5645 }, verify, call],
      [{ ...pqProof, message: genesisHash }, verify, call],
      [{ ...pqProof, message: numberToHex(0, { size: 40 }) }, verify, call],
    ]) {
      const { host, events } = pqFixture();
      const r = frames.reviewProofFrameTransaction({
        ...pqInput,
        frames: operations,
      } as frames.ProofFrameRequest);
      await expect(frames.sendProofFrameTransaction(r, host)).rejects.toThrow(
        /self-paid/i,
      );
      expect(events).toEqual([]);
    }
  });
  test("does not share bytes after refusal, non-boolean success, private errors, or cancellation", async () => {
    for (const verdict of [false, "true", 1, "error", "cancel"]) {
      const { host, controller, events } = pqFixture();
      host.verifyLeanSphincs = async () => {
        if (verdict === "error") throw Error("SECRET");
        if (verdict === "cancel") controller.abort();
        return verdict as boolean;
      };
      const failure = await frames
        .sendProofFrameTransaction(pqReview, host)
        .catch((e) => e);
      expect(failure.name).toBe(verdict === "cancel" ? "AbortError" : "Error");
      expect(String(failure)).not.toContain("SECRET");
      expect(events).toEqual(["rehearse", "provider"]);
    }
  });
  test("checks changed signatures even in complete transactions and rejects altered calls before verification", async () => {
    const altered: Hex = `0x${signature.slice(2, -2)}56`;
    const changed = frames.reviewProofFrameTransaction({
      ...pqInput,
      frames: [pqProof, verify, { ...call, data: "0x1123" }],
    });
    const checked = ["rehearse", "verify"];
    const refused = ["rehearse"];
    for (const [answer, expected] of [
      [[altered], checked],
      [
        frames.finalizeProofFrameTransaction(pqReview, [altered])
          .rawTransaction,
        checked,
      ],
      [[signature.slice(0, -2) as Hex], refused],
      [
        frames.finalizeProofFrameTransaction(changed, [signature])
          .rawTransaction,
        refused,
      ],
    ] as const) {
      const { host, events } = pqFixture();
      host.provider = async () => answer;
      await expect(
        frames.sendProofFrameTransaction(pqReview, host),
      ).rejects.toThrow();
      expect(events).toEqual(expected);
    }
  });
});

describe("external leanSPHINCS signer", () => {
  function signer(): frames.LeanSphincsSigner {
    return {
      publicKey: pqProof.key,
      sign: async () => signature,
      verify: async (pk, msg, sig) =>
        pk === pqProof.key &&
        msg === `${pqReview.sigHash}00000000` &&
        sig === signature,
    };
  }
  test("exposes a checked public identity before review and refuses key drift", () => {
    const key = signer();
    const adapter = frames.leanSphincsProvider(key);
    expect(adapter.leanSphincsPublicKey).toBeFunction();
    expect(adapter.leanSphincsPublicKey()).toBe(pqProof.key);
    Object.assign(key, { publicKey: `0x02${pqProof.key.slice(4)}` });
    expect(() => adapter.leanSphincsPublicKey()).toThrow("Signer key changed");
  });
  test("binds the external signer and verifier to the same 36-byte message and cancellation signal across retries", async () => {
    const { host, sent, controller } = pqFixture();
    const messages: unknown[] = [];
    const key = signer();
    const verify = key.verify;
    key.sign = async (message, signal) => {
      messages.push([message, signal]);
      return signature;
    };
    key.verify = async (pk, message, sig, signal) => {
      messages.push([message, signal]);
      return verify(pk, message, sig);
    };
    const wait = host.wait;
    const run = async () =>
      frames.sendProofFrameTransaction(pqReview, {
        ...host,
        ...frames.leanSphincsProvider(key),
        maxRetries: 1,
        wait: (hash) =>
          sent.length === 1 ? Promise.resolve("dropped") : wait(hash),
      });
    await expect(run()).resolves.toMatchObject({ txHash: pqReview.txHash });
    const expected = [`${pqReview.sigHash}00000000`, controller.signal];
    expect(messages).toEqual([expected, expected]);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toBe(sent[0]);
  });
  test("refuses foreign or rotated keys, wrong scheme, and cancellation before signing", async () => {
    const calls: Hex[] = [];
    const key = signer();
    key.sign = async (message) => {
      calls.push(message);
      return signature;
    };
    const { provider } = frames.leanSphincsProvider(key);
    const wrong = frames.reviewProofFrameTransaction({
      ...pqInput,
      frames: [
        { ...pqProof, key: `0x01${pqProof.key.slice(4)}` },
        verify,
        call,
      ],
    });
    await expect(provider(wrong)).rejects.toThrow();
    await expect(provider(review)).rejects.toThrow();
    await expect(provider(pqReview, AbortSignal.abort())).rejects.toMatchObject(
      { name: "AbortError" },
    );
    Object.assign(key, { publicKey: `0x02${pqProof.key.slice(4)}` });
    await expect(provider(pqReview)).rejects.toThrow();
    expect(calls).toEqual([]);
  });
  test("rejects malformed or zero keys and missing verification", () => {
    for (const publicKey of [
      "0x",
      numberToHex(0, { size: 36 }),
      proof.key,
      `${pqProof.key}00`,
    ]) {
      expect(() =>
        frames.leanSphincsProvider({
          ...signer(),
          publicKey: publicKey as Hex,
        }),
      ).toThrow("Invalid leanSPHINCS public key");
    }
    expect(() =>
      frames.leanSphincsProvider({ ...signer(), verify: undefined as never }),
    ).toThrow("Invalid leanSPHINCS signer");
  });
  test("redacts private failures, enforces signature shape and observes cancellation during signing", async () => {
    for (const fault of ["error", "length", "hex", "cancel"]) {
      const { host, events, controller } = pqFixture();
      const adapter = frames.leanSphincsProvider({
        ...signer(),
        sign: async () => {
          if (fault === "error") throw Error("SECRET");
          if (fault === "length") return signature.slice(0, -2) as Hex;
          if (fault === "hex") return `0x${signature.slice(2, -2)}gg`;
          controller.abort();
          return signature;
        },
      });
      const failure = await adapter
        .provider(pqReview, controller.signal)
        .catch((e) => e);
      expect(failure.name).toBe(fault === "cancel" ? "AbortError" : "Error");
      expect(String(failure)).not.toContain("SECRET");
      await expect(
        frames.sendProofFrameTransaction(pqReview, { ...host, ...adapter }),
      ).rejects.toThrow();
      expect(events).not.toContain("submit");
    }
  });
  test("a complete transaction from another provider still requires a valid signature for this key", async () => {
    const { host, events } = pqFixture();
    const { verifyLeanSphincs } = frames.leanSphincsProvider(signer());
    const raw = frames.finalizeProofFrameTransaction(pqReview, [
      `0x00${signature.slice(4)}`,
    ]).rawTransaction;
    await expect(
      frames.sendProofFrameTransaction(pqReview, {
        ...host,
        provider: async () => raw,
        verifyLeanSphincs,
      }),
    ).rejects.toThrow(/leanSPHINCS/i);
    expect(events).toEqual(["rehearse"]);
  });
  test("the adapter refuses non-profile inputs even when the underlying verifier supports other formats", async () => {
    const { verifyLeanSphincs } = frames.leanSphincsProvider({
      ...signer(),
      verify: async () => true,
    });
    const message = `${pqReview.sigHash}00000000` as const;
    for (const [key, msg, sig] of [
      [`0x01${pqProof.key.slice(4)}`, message, signature],
      [pqProof.key, pqReview.sigHash, signature],
      [pqProof.key, `${pqReview.sigHash}00000001`, signature],
      [pqProof.key, message, "0x"],
    ] as const)
      expect(await verifyLeanSphincs(key, msg, sig)).toBe(false);
  });
});

test("offline proof verification binds bytes even when two proofs have the same transaction hash", async () => {
  const { host, events, controller } = pqFixture();
  const raw = frames.finalizeProofFrameTransaction(pqReview, [
    signature,
  ]).rawTransaction;
  const verify = (bytes: Hex) =>
    frames.verifyProofFrameSignature(pqReview, bytes, host);
  await verify(raw);
  const tampered = frames.finalizeProofFrameTransaction(pqReview, [
    `0xff${signature.slice(4)}`,
  ]);
  expect(tampered.txHash).toBe(pqReview.txHash);
  await expect(verify(tampered.rawTransaction)).rejects.toThrow(/proof/i);
  await expect(
    frames.verifyProofFrameSignature(pqReview, raw, {}),
  ).rejects.toThrow(/proof/i);
  await expect(
    verify(
      frames.finalizeProofFrameTransaction(review, [
        padHex("0x00", { size: 65 }),
      ]).rawTransaction,
    ),
  ).rejects.toThrow(/review/);
  controller.abort();
  await expect(verify(raw)).rejects.toThrow(/cancel/i);
  expect(events).toEqual(["verify", "verify"]);
});

test("offline verification checks every canonical proof without expanding the send gate", async () => {
  const payer = privateKeyToAccount(padHex("0x02"));
  const payment = { ...proof, key: padHex(payer.address) };
  const multi = (second: frames.ProofFrameRequest["frames"][number]) =>
    frames.reviewProofFrameTransaction({
      ...input,
      frames: [proof, second, verify, call],
    });
  const request = multi(payment);
  const a = await sign(request),
    b = await sign(request, payer);
  const raw = frames.finalizeProofFrameTransaction(request, [
    a,
    b,
  ]).rawTransaction;
  expect(
    (await frames.verifyProofFrameSignatures(request, [a, b])).rawTransaction,
  ).toBe(raw);
  await expect(
    frames.verifyProofFrameSignatures(request, [a, a]),
  ).rejects.toThrow(/signer/);
  await expect(frames.verifyProofFrameSignature(request, raw)).rejects.toThrow(
    /self-paid/,
  );
  for (const changed of [
    { ...payment, message: padHex("0x01") },
    { ...payment, target: sender },
  ] as const) {
    const invalid = multi(changed);
    await expect(
      frames.verifyProofFrameSignatures(invalid, [
        await sign(invalid),
        await sign(invalid, payer),
      ]),
    ).rejects.toThrow(/unsupported/i);
  }
  const empty = frames.reviewProofFrameTransaction({
    ...input,
    frames: [verify, call],
  });
  await expect(frames.verifyProofFrameSignatures(empty, [])).rejects.toThrow(
    /proof/i,
  );
});
