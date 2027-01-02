import { describe, it, spyOn } from "bun:test";
import type { TransactionAction } from "@evmcrispr/sdk";
import { failureTiming, silentReport } from "@evmcrispr/sdk/host";
import { CORE_ADDRESS } from "@evmcrispr/sdk/onchain";
import { expect } from "@evmcrispr/test-utils";
import { encodeErrorResult, parseAbi } from "viem";
import type { ActionHandlerCtx } from "../../../src/evml/execute";
import {
  makeDefaultHandlers,
  observeTransaction,
} from "../../../src/evml/execute";
import { createEvml } from "../../../src/evml/tag";
import { classifyError } from "../../../src/interpreter/classify";
import { deserializeError, serializeError } from "../../../src/worker/protocol";

const FROM = "0x3aD736904E9e65189c3000c7DD2c8AC8bB7cD4e3" as const;
const TO = "0x44fA8E6f47987339850636F88629646662444217" as const;
const HASH = `0x${"ab".repeat(32)}` as const;

function makeCtx(status: "success" | "reverted"): ActionHandlerCtx {
  const ctx: ActionHandlerCtx = {
    walletClient: {
      account: { address: FROM, type: "json-rpc" },
      sendTransaction: async () => HASH,
    } as any,
    getPublicClient: () =>
      ({
        waitForTransactionReceipt: async () => ({
          status,
          blockNumber: 104n,
          transactionHash: HASH,
        }),
      }) as any,
    report: silentReport,
    next: async () => undefined,
  };
  return ctx;
}

describe("evml > execute > client selection", () => {
  const script = createEvml().with({ chainId: 1 }).script("print ok");
  const client = { chain: { id: 1 } };
  it("does not report success when the runner finishes after cancellation", async () => {
    const controller = new AbortController();
    let accepted = false;
    const failure = await script
      .execute(undefined, {
        signal: controller.signal,
        interpretRunner: async (_, dispatch) => {
          await dispatch({ to: TO, chainId: 1 });
          accepted = true;
        },
        handlers: {
          async transaction() {
            controller.abort();
            return HASH;
          },
        },
      })
      .then(
        () => "",
        (e: Error) => e.message,
      );
    expect(failure).to.include("cancelled");
    expect(accepted).to.equal(false);
  });

  it("checks cancellation again when a runner returns without dispatching", async () => {
    const controller = new AbortController();
    const result = await script
      .execute(undefined, {
        signal: controller.signal,
        interpretRunner: async () => controller.abort(),
      })
      .then(
        () => "",
        (e: Error) => e.message,
      );
    expect(result).to.include("cancelled");
  });

  it("only skips a wallet chain switch for a run without a wallet", async () => {
    const methods: string[] = [];
    await script.execute(undefined, {
      interpretRunner: async (_, dispatch) => {
        await dispatch({
          type: "wallet",
          method: "wallet_switchEthereumChain",
          params: [{ chainId: "0x1" }],
        });
        await dispatch({
          type: "wallet",
          method: "eth_signTypedData_v4",
          params: [FROM, "{}"],
        });
      },
      handlers: {
        async wallet(action) {
          methods.push(action.method);
        },
      },
    });
    expect(methods).to.deep.equal(["eth_signTypedData_v4"]);
  });

  it("uses the supplied client on its network and the action's client after switching", async () => {
    const seen: unknown[] = [];
    await script.execute(undefined, {
      publicClient: client as never,
      interpretRunner: async (_, dispatch) => {
        await dispatch({ to: TO, chainId: 1 });
        await dispatch({ to: TO, chainId: 100 });
      },
      handlers: {
        async transaction(action, ctx) {
          seen.push(
            ctx.getPublicClient(action.chainId) === client,
            ctx.getPublicClient().chain?.id,
          );
        },
      },
    });
    expect(seen).to.deep.equal([true, 1, false, 100]);
  });

  it("does not use the starting network to read for an unknown action chain", async () => {
    const calls: unknown[] = [];
    const failure = await script
      .execute(undefined, {
        publicClient: {
          ...client,
          call: async () => calls.push(true),
        } as never,
        interpretRunner: async (_, dispatch) => {
          await dispatch({ to: TO, chainId: 900000000000001, readOnly: true });
        },
      })
      .then(
        () => "",
        (e: Error) => e.message,
      );
    expect(failure).to.include("900000000000001");
    expect(calls).to.have.length(0);
  });
});

describe("evml > execute > wait handler", () => {
  const handlers = makeDefaultHandlers({
    account: FROM,
    maximizeGasLimit: false,
  });
  it("uses safe timer intervals for a month-long wait", async () => {
    const delays: number[] = [];
    const timer = spyOn(globalThis, "setTimeout").mockImplementation(((
      fn: () => void,
      ms: number,
    ) => {
      delays.push(ms);
      queueMicrotask(fn);
    }) as unknown as typeof setTimeout);
    try {
      await handlers.terminal(
        { type: "terminal", command: "wait", args: { seconds: 30 * 86400 } },
        makeCtx("success"),
      );
    } finally {
      timer.mockRestore();
    }
    expect(delays.every((ms) => ms > 0 && ms <= 2147483647)).to.equal(true);
    expect(delays.reduce((sum, n) => sum + n, 0)).to.equal(30 * 86400 * 1000);
  });
});

describe("evml > execute > transaction handler", () => {
  const handlers = makeDefaultHandlers({
    account: FROM,
    maximizeGasLimit: false,
  });
  const action: TransactionAction = { to: TO, data: "0x1234", chainId: 1 };

  const replacement = `0x${"ef".repeat(32)}` as const;
  const replaced = (reason: string | undefined, sent: string[] = []) =>
    handlers.transaction(action, {
      ...makeCtx("success"),
      onSent: (hash) => sent.push(hash),
      getPublicClient: () =>
        ({
          waitForTransactionReceipt: async ({ onReplaced }: any) => {
            const receipt = { status: "success", transactionHash: replacement };
            if (reason)
              onReplaced?.({
                reason,
                replacedTransaction: { hash: HASH },
                transaction: { hash: replacement },
                transactionReceipt: receipt,
              });
            return receipt;
          },
        }) as never,
    });

  for (const reason of ["cancelled", "replaced"]) {
    it(`stops when the wallet ${reason} the submitted transaction`, async () => {
      const caught = await replaced(reason).then(
        () => undefined,
        (e: Error) => e,
      );
      const error = caught?.message ?? "";
      expect(error).to.include(reason);
      expect(error).to.include(HASH);
      expect(error).to.include(replacement);
      const revived = deserializeError(structuredClone(serializeError(caught)));
      expect(classifyError(revived)).to.deep.equal({
        kind: "replaced",
        reason: error,
      });
    });
  }

  it("uses the mined hash after a fee bump", async () => {
    const sent: string[] = [];
    await replaced("repriced", sent);
    expect(sent).to.deep.equal([HASH, replacement]);
  });

  it("refuses an unrelated receipt without a replacement notification", async () => {
    const error = await replaced(undefined).then(
      () => "",
      (e: Error) => e.message,
    );
    expect(error).to.include("receipt");
  });

  it("refuses a receipt with no execution status", async () => {
    const error = await handlers
      .transaction(action, {
        ...makeCtx("success"),
        getPublicClient: () =>
          ({
            waitForTransactionReceipt: async () => ({ transactionHash: HASH }),
          }) as never,
      })
      .then(
        () => "",
        (e: Error) => e.message,
      );
    expect(error).to.include("status");
  });

  it("preserves an explicit gas limit even if the host maximizes omitted limits", async () => {
    const ctx = makeCtx("success");
    const send = spyOn(ctx.walletClient, "sendTransaction");
    await makeDefaultHandlers({
      account: FROM,
      maximizeGasLimit: true,
    }).transaction({ ...action, gas: 0n }, ctx);
    expect(send.mock.calls[0][0].gas).to.equal(0n);
  });

  it("never announces or polls a malformed wallet hash", async () => {
    const ctx = makeCtx("success");
    const sent: string[] = [];
    ctx.onSent = (hash) => sent.push(hash);
    let polls = 0;
    ctx.walletClient.sendTransaction = async () => "0x12";
    ctx.getPublicClient = () =>
      ({
        waitForTransactionReceipt: async () => {
          polls++;
          return { transactionHash: "0x12", status: "success" };
        },
      }) as never;
    const error = await handlers.transaction(action, ctx).then(
      () => "",
      (e: Error) => e.message,
    );
    expect(error).to.include("Check the wallet");
    expect(sent).to.deep.equal([]);
    expect(polls).to.equal(0);
  });

  it("refuses malformed call data and out-of-range values before asking the wallet", async () => {
    const ctx = makeCtx("success");
    const send = spyOn(ctx.walletClient, "sendTransaction");
    for (const fields of [
      { value: -1n },
      { value: 1n << 256n },
      { data: "0x123" },
      { to: "0x1234" },
      { operation: 2 as never },
      { nonce: Number.MAX_SAFE_INTEGER + 1 },
      { gas: -1n },
      { maxFeePerGas: 1n, maxPriorityFeePerGas: 2n },
    ] as const) {
      const error = await handlers
        .transaction({ ...action, ...fields }, ctx)
        .then(
          () => "",
          (e: Error) => e.message,
        );
      expect(error).to.match(
        /uint256|whole bytes|target|operation|nonce|priority/,
      );
    }
    expect(send.mock.calls).to.have.length(0);
  });

  it("observes the value and explicit nonce, and uses each transfer only once", async () => {
    const other = "0x1111111111111111111111111111111111111111" as const;
    const hashes = ["11", "aa", "33", "44"].map((x) => `0x${x.repeat(32)}`);
    const tx = {
      from: other,
      to: TO,
      blockNumber: 0n,
      input: "0x1234",
    } as const;
    const client = {
      getBlockNumber: async () => 0n,
      getBlock: async () => ({
        transactions: [
          { ...tx, hash: hashes[0], value: 1n, nonce: 0 },
          { ...tx, hash: hashes[1], value: 3n, nonce: 1 },
          { ...tx, hash: `0x${"AA".repeat(32)}`, value: 3n, nonce: 1 },
          { ...tx, hash: hashes[2], value: 3n, nonce: 2 },
          { ...tx, hash: hashes[3], value: 0n, nonce: 3 },
        ],
      }),
      getTransactionReceipt: async ({ hash }: { hash: string }) => ({
        status: "success",
        transactionHash: hash,
      }),
    };
    const sent: string[] = [];
    const ctx = {
      ...makeCtx("success"),
      getPublicClient: () => client as never,
      onSent: (hash: string) => sent.push(hash),
    };
    for (const fields of [{ value: 3n }, { value: 3n }, {}])
      await handlers.transaction({ ...action, from: other, ...fields }, ctx);
    expect(sent).to.deep.equal(hashes.slice(1));
    const result = await observeTransaction({
      from: other,
      to: TO,
      data: tx.input,
      value: 3n,
      nonce: 2,
      publicClient: client as never,
    });
    expect(result.hash).to.equal(hashes[2]);
  });

  it("checks the block, sender, recipient and input before announcing a match", async () => {
    const blockHash = `0x${"23".repeat(32)}`;
    const otherHash = `0x${"34".repeat(32)}`;
    const tx = {
      blockNumber: 1n,
      blockHash,
      from: FROM,
      to: TO,
      input: "0x12",
      hash: otherHash,
    };
    const result = await observeTransaction({
      from: FROM,
      to: TO,
      data: "0x12",
      lookbackBlocks: 0,
      signal: AbortSignal.timeout(500),
      publicClient: {
        getBlockNumber: async () => 1n,
        getBlock: async () => ({
          number: 1n,
          hash: blockHash,
          transactions: [
            { ...tx, from: TO },
            { ...tx, to: FROM },
            { ...tx, input: "0x13" },
            { ...tx, blockNumber: 0n },
            { ...tx, blockHash: otherHash },
            { ...tx, hash: "0x12" },
            { ...tx, hash: HASH },
          ],
        }),
      } as never,
    });
    expect(result.hash).to.equal(HASH);
  });

  it("rejects invalid lookback windows before reading the head", async () => {
    for (const lookbackBlocks of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
      const error = await observeTransaction({
        from: FROM,
        to: TO,
        lookbackBlocks,
        publicClient: {
          getBlockNumber: async () => {
            throw new Error("read head");
          },
        } as never,
      }).catch((e: Error) => e.message);
      expect(error).to.equal("Invalid observation lookback");
    }
  });

  it("can stop waiting for a stalled block read", async () => {
    const controller = new AbortController();
    const observed = observeTransaction({
      from: FROM,
      to: TO,
      signal: controller.signal,
      publicClient: {
        getBlockNumber: async () => {
          controller.abort();
          return new Promise(() => {});
        },
      } as never,
    });
    const failure = await Promise.race([
      observed.then(
        () => "",
        (e: Error) => e.message,
      ),
      Bun.sleep(100).then(() => "still waiting"),
    ]);
    expect(failure).to.include("cancelled");
  });

  it("does not confirm a match returned after cancellation", async () => {
    const controller = new AbortController();
    const updates: string[] = [];
    const error = await observeTransaction({
      from: FROM,
      to: TO,
      signal: controller.signal,
      onStatusUpdate: (s) => updates.push(s),
      publicClient: {
        getBlockNumber: async () => 0n,
        getBlock: async () => {
          controller.abort();
          return {
            transactions: [
              {
                from: FROM,
                to: TO,
                hash: HASH,
                blockNumber: 0n,
                input: "0x",
                value: 0n,
              },
            ],
          };
        },
      } as never,
    }).then(
      () => "",
      (e: Error) => e.message,
    );
    expect(error).to.include("cancelled");
    expect(updates.some((s) => s.includes(":success:"))).to.equal(false);
  });

  it("retries a missed block even when the head has not advanced", async () => {
    let reads = 0;
    const result = await observeTransaction({
      from: FROM,
      to: TO,
      pollingInterval: 1,
      lookbackBlocks: 0,
      signal: AbortSignal.timeout(200),
      publicClient: {
        getBlockNumber: async () => 0n,
        getBlock: async () => {
          if (!reads++) throw new Error("temporarily unavailable");
          return {
            transactions: [
              {
                from: FROM,
                to: TO,
                hash: HASH,
                blockNumber: 0n,
                input: "0x",
                value: 0n,
              },
            ],
          };
        },
      } as never,
    });
    expect(result.hash).to.equal(HASH);
    expect(reads).to.equal(2);
  });

  it("does not send after cancellation during transaction preparation", async () => {
    const controller = new AbortController();
    const ctx = makeCtx("success");
    ctx.signal = controller.signal;
    let sent = false;
    ctx.walletClient.sendTransaction = async () => {
      sent = true;
      return HASH;
    };
    const result = handlers.transaction(action, ctx);
    controller.abort();
    const error = await result.then(
      () => undefined,
      (e) => e,
    );
    expect(sent).to.equal(false);
    expect(error?.message).to.include("cancelled");
  });

  it("sends from the configured account when neither the action nor the wallet specifies one", async () => {
    const ctx = makeCtx("success");
    let sender: unknown;
    ctx.walletClient = {
      ...ctx.walletClient,
      account: undefined,
      sendTransaction: async (request) => {
        sender = request.account;
        return HASH;
      },
    };
    await handlers.transaction(action, ctx);
    expect(sender).to.equal(FROM);
  });

  it("does not inherit the wallet's chain for an unregistered network", async () => {
    const ctx = makeCtx("success");
    let chain: unknown;
    ctx.walletClient.sendTransaction = async (request) => {
      chain = request.chain;
      return HASH;
    };
    await handlers.transaction({ ...action, chainId: 900000000000001 }, ctx);
    expect(chain).to.have.property("id", 900000000000001);
  });

  it("does not ask a wallet to choose a sender when none was configured", async () => {
    const ctx = makeCtx("success");
    let sent = false;
    ctx.walletClient = {
      ...ctx.walletClient,
      account: undefined,
      sendTransaction: async () => {
        sent = true;
        return HASH;
      },
    };
    const handler = makeDefaultHandlers({
      account: undefined,
      maximizeGasLimit: false,
    });
    const failure = await handler.transaction(action, ctx).then(
      () => "",
      (e: Error) => e.message,
    );
    expect(sent).to.equal(false);
    expect(failure).to.include("account");
  });

  it("does not substitute a different wallet account for the configured sender", async () => {
    const ctx = makeCtx("success");
    let sent = false;
    ctx.walletClient = {
      ...ctx.walletClient,
      account: { address: TO, type: "json-rpc" },
      sendTransaction: async () => {
        sent = true;
        return HASH;
      },
    } as typeof ctx.walletClient;
    let error: unknown;
    try {
      await handlers.transaction({ ...action, from: FROM }, ctx);
    } catch (e) {
      error = e;
    }
    expect(sent).to.equal(false);
    expect(String(error)).to.include("wallet account");
  });

  it("returns the receipt of a successful transaction", async () => {
    const receipt = (await handlers.transaction(
      action,
      makeCtx("success"),
    )) as {
      status: string;
    };
    expect(receipt.status).to.equal("success");
  });

  it("reports the sent hash and leaves the confirmation to the transaction box", async () => {
    const sent: string[] = [];
    await handlers.transaction(action, {
      ...makeCtx("success"),
      onSent: (hash) => sent.push(hash),
    });
    expect(sent).to.deep.equal([HASH]);
  });

  it("fails loudly when the mined transaction reverted", async () => {
    try {
      await handlers.transaction(action, makeCtx("reverted"));
      throw new Error("Expected handler to throw");
    } catch (err: any) {
      expect(err.message).to.include("reverted on-chain");
      expect(deserializeError(serializeError(err))).to.have.property(
        "blockNumber",
        104n,
      );
      expect(err.message).to.include(HASH);
    }
  });

  // Sent with an explicit gas limit viem skips estimation, so a mined
  // revert is the only failure the line sees — the revert captures
  // (`-!>` / `-?!>`) must recognise it as one.
  it("reports the mined revert as a revert, not a refusal", async () => {
    try {
      await handlers.transaction(action, makeCtx("reverted"));
      throw new Error("Expected handler to throw");
    } catch (err) {
      expect(failureTiming(err)).to.equal("revert");
    }
  });

  it("points at the requested endpoint when a routed transaction reverted", async () => {
    try {
      await handlers.transaction(
        { ...action, rpcUrl: "https://ingress.example" },
        makeCtx("reverted"),
      );
      throw new Error("Expected handler to throw");
    } catch (err: any) {
      expect(err.message).to.include("https://ingress.example");
    }
  });

  it("refuses a standalone assertion when the core has no code", async () => {
    let called = false;
    const result = await Promise.resolve(
      handlers.transaction(
        { ...action, to: CORE_ADDRESS, readOnly: true } as never,
        {
          ...makeCtx("success"),
          getPublicClient: () =>
            ({
              getCode: async () => "0x",
              call: async () => {
                called = true;
                return { data: undefined };
              },
            }) as any,
        },
      ),
    ).then(
      () => "",
      (e: Error) => e.message,
    );
    expect(result).to.match(/core.*not deployed/i);
    expect(called).to.equal(false);
  });

  it("says why an assertion does not hold", async () => {
    const check = (data?: `0x${string}`, failure?: string) =>
      Promise.resolve(
        handlers.transaction({ ...action, readOnly: true, failure } as never, {
          ...makeCtx("success"),
          getPublicClient: () =>
            ({
              call: async () => {
                throw Object.assign(new Error("reverted"), { data });
              },
            }) as any,
        }),
      ).catch((err) => err.message);
    const failed = (message: string) =>
      encodeErrorResult({
        abi: parseAbi([
          "error ConstraintFailed(string assertion, uint256 entryIndex, uint256 paramIndex, uint256 constraintIndex, uint8 constraintType, bytes32 actual, bytes referenceData)",
        ]),
        args: [message, 0n, 0n, 0n, 1, `0x${"00".repeat(32)}`, "0x"],
      });
    expect(await check(failed("Too few"))).to.equal(
      "Assertion failed: Too few",
    );
    // With a reason, its condition too; not when a value it reads reverted.
    const why = "$a > 1, because it pays the rent";
    expect(await check(failed("it pays the rent"), why)).to.equal(
      `Assertion failed: ${why}`,
    );
    expect(await check(undefined, why)).to.equal("Assertion failed: reverted");
    // "PARAM" is what the core says when the script gave no message.
    for (const none of ["", "PARAM"])
      expect(await check(failed(none))).to.equal(
        "Assertion failed: it does not hold",
      );
    // A value it reads reverted, or the node gave no data.
    expect(
      await check(
        encodeErrorResult({
          abi: parseAbi(["error Error(string)"]),
          args: ["paused"],
        }),
      ),
    ).to.equal("Assertion failed: paused");
    expect(await check()).to.equal("Assertion failed: reverted");
  });

  it("reports the hash of a transaction observed from another signer", async () => {
    const other = "0x1111111111111111111111111111111111111111" as const;
    const sent: string[] = [];
    await handlers.transaction(
      { to: TO, data: "0x1234", chainId: 1, from: other },
      {
        ...makeCtx("success"),
        getPublicClient: () =>
          ({
            getBlockNumber: async () => 0n,
            getBlock: async () => ({
              transactions: [
                {
                  hash: HASH,
                  value: 0n,
                  blockNumber: 0n,
                  from: other,
                  to: TO,
                  input: "0x1234",
                },
              ],
            }),
            getTransactionReceipt: async () => ({
              status: "success",
              transactionHash: HASH,
            }),
          }) as any,
        onSent: (hash) => sent.push(hash),
      },
    );
    expect(sent).to.deep.equal([HASH]);
  });

  for (const [field, wrong] of [
    ["blockNumber", 1n],
    ["blockHash", `0x${"45".repeat(32)}`],
    ["transactionIndex", 1],
  ] as const) {
    it(`refuses an observed transaction receipt with a conflicting ${field}`, async () => {
      const other = "0x1111111111111111111111111111111111111111";
      const position = {
        blockNumber: 0n,
        blockHash: `0x${"23".repeat(32)}`,
        transactionIndex: 0,
      };
      const error = await handlers
        .transaction(
          { to: TO, data: "0x1234", chainId: 1, from: other },
          {
            ...makeCtx("success"),
            getPublicClient: () =>
              ({
                getBlockNumber: async () => 0n,
                getBlock: async () => ({
                  hash: position.blockHash,
                  transactions: [
                    {
                      ...position,
                      hash: HASH,
                      value: 0n,
                      from: other,
                      to: TO,
                      input: "0x1234",
                    },
                  ],
                }),
                getTransactionReceipt: async () => ({
                  ...position,
                  [field]: wrong,
                  transactionHash: HASH,
                  status: "success",
                }),
              }) as never,
          },
        )
        .then(
          () => "",
          (e: Error) => e.message,
        );
      expect(error).to.include("observed transaction");
    });
  }

  it("returns the receipt of an observed transaction and fails on its revert", async () => {
    const other = "0x1111111111111111111111111111111111111111" as const;
    const observe = (status: "success" | "reverted") =>
      handlers.transaction(
        { to: TO, data: "0x1234", chainId: 1, from: other },
        {
          ...makeCtx(status),
          getPublicClient: () =>
            ({
              getBlockNumber: async () => 0n,
              getBlock: async () => ({
                transactions: [
                  {
                    hash: HASH,
                    value: 0n,
                    blockNumber: 0n,
                    from: other,
                    to: TO,
                    input: "0x1234",
                  },
                ],
              }),
              getTransactionReceipt: async () => ({
                status,
                blockNumber: 0n,
                transactionHash: HASH,
                logs: [],
              }),
            }) as any,
        },
      );
    expect(((await observe("success")) as { status: string }).status).to.equal(
      "success",
    );
    try {
      await observe("reverted");
      throw new Error("Expected handler to throw");
    } catch (err) {
      expect(failureTiming(err)).to.equal("revert");
    }
  });
});
