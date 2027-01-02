import { afterAll, expect, it, spyOn } from "bun:test";
import { createOffchainOverlay } from "@evmcrispr/sdk/host";
import type { PublicClient } from "viem";
import type Safe from "../../src";
import { buildSafeTx, hashSafeTx } from "../../src/utils/safeTx";
import { transactionSignable } from "../../src/utils/signables";
import {
  addSimulatedDelegate,
  recordSimulated,
} from "../../src/utils/simulated";
import {
  activeDelegations,
  competingTransactions,
  confirmTransaction,
  fetchQueuedSignable,
  getDelegates,
  getNextNonce,
  getQueuedTransactions,
  getServiceMessage,
  getServiceTransaction,
} from "../../src/utils/txService";

// A proposal takes the nonce after the last one queued. Guessing it while
// the service is down would make it compete with a queued transaction.

const safe = "0x00000000000000000000000000000000000000aa";
const client = { readContract: async () => 7n } as unknown as PublicClient;

let answer: (request: Request) => Response;
const server = Bun.serve({ port: 0, fetch: (req) => answer(req) });
afterAll(() => server.stop(true));

const service = (serviceUrl = server.url.href) =>
  ({
    getConfigBinding: (key: string) =>
      key === "serviceUrl" ? serviceUrl : undefined,
    offchain: { get: () => undefined, update: () => new Map() },
  }) as unknown as Safe;

const next = (serviceUrl = server.url.href, chainId = 1) =>
  getNextNonce(service(serviceUrl), client, chainId, safe);

it("keeps a confirmation local once its run has been cancelled", async () => {
  let posts = 0;
  answer = () => {
    posts++;
    return new Response("", { status: 201 });
  };
  const reason = new Error("cancelled");
  const module = Object.assign(service(), {
    context: { signal: AbortSignal.abort(reason) },
  });
  await expect(
    confirmTransaction(module, 1, `0x${"22".repeat(32)}`, "0x12"),
  ).rejects.toBe(reason);
  expect(posts).toBe(0);
});

it("sends the configured service authorization only when present", async () => {
  const headers: (string | null)[] = [];
  answer = (request) => {
    headers.push(request.headers.get("authorization"));
    return Response.json({ results: [] });
  };
  await next();
  const module = Object.assign(service(), {
    getConfigBinding: (key: string) =>
      key === "apiKey"
        ? "test-key"
        : key === "serviceUrl"
          ? server.url.href
          : undefined,
  });
  await getNextNonce(module, client, 1, safe);
  expect(headers).toEqual([null, "Bearer test-key"]);
});

it("keeps a simulated proposal's signatures whether looked up by hash or nonce", async () => {
  const module = Object.assign(service(), {
    context: { modules: [] },
    offchain: createOffchainOverlay(),
  });
  const tx = buildSafeTx([{ to: safe, data: "0x" }], 7n);
  const signed = transactionSignable(1, safe, tx, [
    { type: "contract", owner: delegate, signature: "0x1234" },
  ]);
  recordSimulated(module, signed);
  let requests = 0;
  answer = () => {
    requests++;
    return Response.json({ results: [] });
  };
  const byHash = await fetchQueuedSignable(module, 1, safe, {
    kind: "txHash",
    hash: hashSafeTx(1, safe, tx),
  });
  expect(requests).toBe(0);
  expect(byHash.signable).toEqual(signed);
  const byNonce = await fetchQueuedSignable(module, 1, safe, {
    kind: "nonce",
    nonce: 7n,
  });
  expect(requests).toBe(1);
  expect(byNonce.signable).toEqual(signed);
  answer = () => Response.json({ results: [proposal(7n, 1n)] });
  await expect(
    fetchQueuedSignable(module, 1, safe, { kind: "nonce", nonce: 7n }),
  ).rejects.toThrow("2 transactions");
  const reason = new Error("cancel queue read");
  Object.assign(module.context, { signal: AbortSignal.abort(reason) });
  await expect(
    fetchQueuedSignable(module, 1, safe, { kind: "nonce", nonce: 7n }),
  ).rejects.toBe(reason);
});

it("follows the last queued transaction", async () => {
  answer = () => Response.json({ results: [{ nonce: 9 }] });
  expect(await next()).toBe(10n);
});

it("is the Safe's own when the service does not know the Safe", async () => {
  answer = () => new Response("", { status: 404 });
  expect(await next()).toBe(7n);
});

it("is the Safe's own on a chain without a service", async () => {
  expect(await next("", 424_242)).toBe(7n);
});

it("is not guessed when the service fails", async () => {
  answer = () => new Response("busy", { status: 503 });
  await expect(next()).rejects.toThrow("which nonces");
});

it("does not round a fractional service nonce to the next integer", async () => {
  answer = () => new Response('{"results":[{"nonce":8.99999999999999999}]}');
  await expect(next()).rejects.toThrow("which nonces");
});

it("checks the default service when the chain uses its short name", async () => {
  const request = spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({ results: [{ nonce: 12 }] }),
  );
  try {
    expect(await next("", 1)).toBe(13n);
  } finally {
    request.mockRestore();
  }
});

it("checks a custom service even for a chain without a default service", async () => {
  answer = () => Response.json({ results: [{ nonce: "12" }] });
  expect(await next(server.url.href, 424_242)).toBe(13n);
});

it("distinguishes an empty queue from a malformed or imprecise answer", async () => {
  answer = () => Response.json({ results: [] });
  expect(await next()).toBe(7n);
  for (const body of [
    {},
    { results: [{}] },
    ...[null, -1, false, " ", 2 ** 53].map((nonce) => ({
      results: [{ nonce }],
    })),
  ]) {
    answer = () => Response.json(body);
    await expect(next()).rejects.toThrow("which nonces");
  }
  answer = () => Response.json({ results: [{ nonce: "9007199254740993" }] });
  expect(await next()).toBe(9007199254740994n);
});

function proposal(nonce: bigint, value = 0n) {
  const tx = buildSafeTx([{ to: safe, data: "0x", value }], nonce);
  return JSON.parse(
    JSON.stringify(
      {
        ...tx,
        safe,
        safeTxHash: hashSafeTx(1, safe, tx),
        confirmations: [],
        isExecuted: false,
      },
      (_, v) => (typeof v === "bigint" ? String(v) : v),
    ),
  );
}

it("checks the requested nonce even when the returned proposal has a valid hash", async () => {
  answer = () => Response.json({ results: [proposal(8n)] });
  await expect(
    fetchQueuedSignable(service(), 1, safe, { kind: "nonce", nonce: 7n }),
  ).rejects.toThrow("nonce 7");
});

it("does not use confirmation counts from an unrelated proposal or message", async () => {
  const hash = proposal(7n).safeTxHash;
  const other = proposal(8n);
  answer = () => Response.json(other);
  await expect(getServiceTransaction(service(), 1, hash)).rejects.toThrow(
    "safeTxHash mismatch",
  );
  answer = () =>
    Response.json({ safe, messageHash: other.safeTxHash, confirmations: [] });
  await expect(getServiceMessage(service(), 1, hash)).rejects.toThrow(
    "safeMessageHash mismatch",
  );
});

it("only advances past a trusted pending proposal of this Safe", async () => {
  for (const change of [
    { safe: delegate },
    { isExecuted: true },
    { trusted: false },
    { trusted: "false" },
    { nonce: String((1n << 256n) - 1n) },
  ]) {
    answer = () => Response.json({ results: [{ ...proposal(9n), ...change }] });
    await expect(next()).rejects.toThrow("which nonces");
  }
});

it("does not choose a nonce from a contradictory queue page", async () => {
  for (const body of [
    { count: 2, results: [] },
    { next: "?offset=1", results: [] },
    { count: 0, results: [proposal(9n)] },
    { results: [proposal(7n), proposal(9n)] },
  ]) {
    answer = () => Response.json(body);
    await expect(next()).rejects.toThrow("which nonces");
  }
  answer = () =>
    Response.json({ count: 2, next: "?offset=1", results: [proposal(9n)] });
  expect(await next()).toBe(10n);
});

it("never describes a partial or unrelated list as the competing proposals", async () => {
  for (const body of [
    { count: 2, results: [proposal(7n)], next: null },
    { results: [{ ...proposal(7n), safe: delegate }] },
    { results: [{ ...proposal(7n), trusted: false }] },
  ]) {
    answer = () => Response.json(body);
    expect(await competingTransactions(service(), 1, safe, 7n)).toBeUndefined();
  }
});

it("keeps a queue scoped to the requested Safe and pending nonce range", async () => {
  for (const change of [
    { safe: delegate },
    { nonce: "6" },
    { isExecuted: true },
    { trusted: false },
  ]) {
    answer = () => Response.json({ results: [{ ...proposal(7n), ...change }] });
    await expect(getQueuedTransactions(service(), 1, safe, 7n)).rejects.toThrow(
      "queue",
    );
  }
});

it("rejects totals that change between pages of competing proposals", async () => {
  answer = (request) =>
    new URL(request.url).searchParams.get("offset") === "1"
      ? Response.json({ count: 3, results: [proposal(7n, 1n)], next: null })
      : Response.json({ count: 2, results: [proposal(7n)], next: "?offset=1" });
  await expect(
    competingTransactions(service(), 1, safe, 7n),
  ).resolves.toBeUndefined();
});

it("sees competing proposals even when the service caps page size", async () => {
  answer = (request) =>
    new URL(request.url).searchParams.get("offset") === "1"
      ? Response.json({ results: [proposal(7n, 1n)], next: null })
      : Response.json({ results: [proposal(7n)], next: "?offset=1" });
  await expect(
    fetchQueuedSignable(service(), 1, safe, { kind: "nonce", nonce: 7n }),
  ).rejects.toThrow("2 transactions");
  const queued = await getQueuedTransactions(service(), 1, safe, 7n);
  expect(queued.map((tx) => tx.value)).toEqual(["0", "1"]);
});

const delegate = "0x2222222222222222222222222222222222222222";
const delegator = "0x3333333333333333333333333333333333333333";
const grant = {
  safe,
  delegate,
  delegator,
  expiryDate: null,
  label: "delegate",
} as const;

it("propagates cancellation through delegate and competing proposal lookups", async () => {
  const reason = new Error("cancel service reads");
  const module = Object.assign(service(), {
    context: { modules: [], signal: AbortSignal.abort(reason) },
    offchain: createOffchainOverlay(),
  });
  addSimulatedDelegate(module, 1, grant);
  await expect(getDelegates(module, 1, { delegate })).rejects.toBe(reason);
  await expect(competingTransactions(module, 1, safe, 7n)).rejects.toBe(reason);
});

it("finds eligible delegates beyond the first page, preserving the original query", async () => {
  const queries: string[] = [];
  answer = (request) => {
    const params = new URL(request.url).searchParams;
    queries.push(params.get("delegate") ?? "");
    return params.get("offset") === "1"
      ? Response.json({ results: [grant] })
      : Response.json({
          results: [{ ...grant, safe: delegator }],
          next: "?offset=1",
        });
  };
  expect(
    await activeDelegations(service(), 1, safe, [delegator], delegate),
  ).toEqual([grant]);
  expect(queries).toEqual([delegate, delegate]);
});

it("ignores delegations outside the requested account and Safe", async () => {
  answer = () =>
    Response.json({
      results: [
        { ...grant, delegate: delegator },
        { ...grant, safe: null },
        { ...grant, delegator: safe },
      ],
    });
  expect(
    await getDelegates(service(), 1, { safe, delegate, delegator }),
  ).toEqual([]);
  expect(
    await activeDelegations(service(), 1, safe, [delegator], delegate),
  ).toEqual([{ ...grant, safe: null }]);
});

it("rejects repeating pages of delegates", async () => {
  answer = () => Response.json({ results: [grant], next: "?offset=1" });
  await expect(getDelegates(service(), 1, { delegate })).rejects.toThrow(
    "repeated",
  );
});
