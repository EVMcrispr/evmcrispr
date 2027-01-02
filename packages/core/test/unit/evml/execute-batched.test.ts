import { describe, it } from "bun:test";
import type { BatchedAction, TransactionAction } from "@evmcrispr/sdk";
import { encodeBatchExecute, RevertError } from "@evmcrispr/sdk";
import { silentReport } from "@evmcrispr/sdk/host";
import { expect } from "@evmcrispr/test-utils";
import {
  AtomicityNotSupportedError,
  BundleTooLargeError,
  MethodNotFoundRpcError,
  UnknownRpcError,
  UserRejectedRequestError,
} from "viem";
import { sentCalls, withSignatures } from "../../../src/clear-signing/details";
import type { ActionHandlerCtx } from "../../../src/evml/execute";
import { makeDefaultHandlers } from "../../../src/evml/execute";

const FROM = "0x3aD736904E9e65189c3000c7DD2c8AC8bB7cD4e3" as const;
const TO = "0x44fA8E6f47987339850636F88629646662444217" as const;

function makeCtx(overrides: Partial<ActionHandlerCtx> = {}): ActionHandlerCtx {
  const ctx: ActionHandlerCtx = {
    walletClient: {
      switchChain: async () => {},
      sendCalls: async () => ({ id: "0x1" }),
      waitForCallsStatus: async () => ({ status: "success", receipts: [] }),
    } as any,
    getPublicClient: () => ({}) as any,
    report: silentReport,
    next: async () => undefined,
    ...overrides,
  };
  return ctx;
}

describe("evml > execute > batched handler", () => {
  const handlers = makeDefaultHandlers({
    account: FROM,
    maximizeGasLimit: false,
  });

  async function expectRejects(promise: Promise<unknown>, message: string) {
    try {
      await promise;
      throw new Error("Expected handler to throw");
    } catch (err: any) {
      expect(err.message).to.include(message);
    }
  }

  it("rejects invalid wait durations before scheduling a timer", async () => {
    for (const seconds of [-1, NaN]) {
      await expectRejects(
        handlers.terminal(
          { type: "terminal", command: "wait", args: { seconds } },
          makeCtx(),
        ),
        "Invalid wait duration",
      );
    }
  });

  it("never submits when the run stops while the wallet switches chain", async () => {
    const controller = new AbortController();
    const ctx = makeCtx({ signal: controller.signal });
    ctx.walletClient.switchChain = async () => controller.abort();
    let sent = false;
    ctx.walletClient.sendCalls = (async () => {
      sent = true;
      return { id: "0x1" };
    }) as typeof ctx.walletClient.sendCalls;
    await expectRejects(
      handlers.batched(
        {
          type: "batched",
          chainId: 1,
          from: FROM,
          actions: [{ to: TO }],
        },
        ctx,
      ),
      "cancelled",
    );
    expect(sent).to.equal(false);
  });

  it("reviews exactly the wallet calls, including a check that would be read-only alone", async () => {
    const check = { to: TO, data: "0x1234", readOnly: true } as const;
    expect(sentCalls(check)).to.deep.equal([]);
    const action: BatchedAction = {
      type: "batched",
      chainId: 1,
      from: FROM,
      actions: [
        { to: FROM, value: 2n },
        check,
        { to: TO, data: "0x5678", value: 0n },
      ],
    };
    const reviewed = sentCalls(structuredClone(withSignatures(action)));
    const ctx = makeCtx();
    let sent: unknown;
    ctx.walletClient.sendCalls = (async ({ calls }: { calls: unknown }) => {
      sent = calls;
      return { id: "0x1" };
    }) as typeof ctx.walletClient.sendCalls;
    ctx.walletClient.waitForCallsStatus = (async () => ({
      status: "success",
      receipts: [
        {
          status: "success",
          logs: [],
          transactionHash: `0x${"01".repeat(32)}`,
          blockNumber: 1n,
        },
      ],
    })) as typeof ctx.walletClient.waitForCallsStatus;
    await handlers.batched(action, ctx);
    expect(
      reviewed.map(({ to, data, value }) => ({
        to,
        data: data === "0x" ? undefined : data,
        value,
      })),
    ).to.deep.equal(sent);
  });

  for (const [inner, reason] of [
    [{ from: TO }, "sender"],
    [{ operation: 1 }, "delegatecall"],
    [{ operation: 2 as never }, "operation"],
    [{ to: "0x1234" }, "target"],
    [{ nonce: 0 }, "nonce"],
    [{ value: -1n }, "uint256"],
    [{ data: "0x123" }, "whole bytes"],
    [{ maxFeePerGas: 2n }, "maxFeePerGas"],
  ] as const) {
    it(`refuses an unsupported ${reason} before opening the wallet`, async () => {
      const tx: TransactionAction = { to: TO, ...inner };
      const ctx = makeCtx();
      let asked = false;
      ctx.walletClient.switchChain = async () => {
        asked = true;
      };
      await expectRejects(
        handlers.batched(
          {
            type: "batched",
            chainId: 1,
            from: FROM,
            actions: [tx],
          },
          ctx,
        ),
        reason,
      );
      expect(asked).to.equal(false);
    });
  }

  it("throws when the batch contains a contract deployment (no target address)", async () => {
    const action: BatchedAction = {
      type: "batched",
      chainId: 1,
      from: FROM,
      actions: [
        { to: TO, data: "0x1234" },
        { data: "0x6080604052", from: FROM }, // plain CREATE deployment
      ],
    };

    await expectRejects(
      handlers.batched(action, makeCtx()),
      "Contract deployments (no target address) cannot be executed in a batch",
    );
  });

  it("throws when the batch mixes chains", async () => {
    const action: BatchedAction = {
      type: "batched",
      chainId: 1,
      from: FROM,
      actions: [{ to: TO, data: "0x1234", chainId: 10 }],
    };

    await expectRejects(
      handlers.batched(action, makeCtx()),
      "Batch contains transactions for multiple chains",
    );
  });

  describe("checking the receipts behind the wallet's batch status", () => {
    const batch: BatchedAction = {
      type: "batched",
      chainId: 1,
      from: FROM,
      actions: [{ to: TO }, { to: TO }],
    };
    const hash = `0x${"cd".repeat(32)}`;
    const mined = {
      status: "success",
      transactionHash: hash,
      blockNumber: 4n,
      logs: [],
    };
    function run(response: object, sent: string[] = []) {
      const ctx = makeCtx({ onSent: (h) => sent.push(h) });
      ctx.walletClient.waitForCallsStatus = (async () => ({
        status: "success",
        receipts: [mined],
        ...response,
      })) as typeof ctx.walletClient.waitForCallsStatus;
      return handlers.batched(batch, ctx);
    }

    it("rejects a receipt for the wrong chain", async () => {
      await expectRejects(run({ chainId: 10 }), "chain 10");
    });

    it("never switches a wallet to a malformed batch chain ID", async () => {
      const ctx = makeCtx();
      const switched: number[] = [];
      ctx.walletClient.switchChain = async ({ id }) => {
        switched.push(id);
      };
      for (const chainId of [0, -1, 1.5, 2 ** 53])
        await expectRejects(
          handlers.batched({ ...batch, chainId }, ctx),
          "chain ID",
        );
      expect(switched).to.deep.equal([]);
    });

    it("carries an unregistered chain ID through switching and the batch request", async () => {
      const requested = 900000000000001;
      const chains: unknown[] = [];
      const ctx = makeCtx();
      ctx.walletClient.switchChain = async ({ id }) => {
        chains.push(id);
      };
      ctx.walletClient.sendCalls = (async ({
        chain,
      }: {
        chain?: { id: number };
      }) => {
        chains.push(chain?.id);
        return { id: "0x1" };
      }) as typeof ctx.walletClient.sendCalls;
      ctx.walletClient.waitForCallsStatus = (async () => ({
        status: "success",
        receipts: [mined],
      })) as typeof ctx.walletClient.waitForCallsStatus;
      await handlers.batched({ ...batch, chainId: requested }, ctx);
      expect(chains).to.deep.equal([requested, requested]);
    });

    it("reports the hash but never confirms a reverted receipt", async () => {
      const sent: string[] = [];
      await expectRejects(
        run({ receipts: [{ ...mined, status: "reverted" }] }, sent),
        "reverted",
      );
      expect(sent).to.eql([hash]);
    });

    it("recognizes raw RPC reverts even when the wallet reports overall success", async () => {
      await expectRejects(
        run({ receipts: [{ ...mined, status: "0x0" }] }),
        "reverted",
      );
    });

    it("stops if the wallet split an atomic batch into non-atomic transactions", async () => {
      await expectRejects(
        run({
          atomic: false,
          receipts: [
            mined,
            { ...mined, transactionHash: `0x${"ab".repeat(32)}` },
          ],
        }),
        "non-atomic",
      );
    });

    it("does not associate a different wallet request with the batch", async () => {
      const sent: string[] = [];
      await expectRejects(run({ id: "0x2" }, sent), "different batch");
      expect(sent).to.eql([]);
    });

    it("never polls for an unidentified submission", async () => {
      const ctx = makeCtx();
      let polled = false;
      ctx.walletClient.sendCalls = async () => ({ id: "" });
      ctx.walletClient.waitForCallsStatus = async () => {
        polled = true;
        throw new Error("unexpected status request");
      };
      await expectRejects(handlers.batched(batch, ctx), "batch ID");
      expect(polled).to.equal(false);
    });

    it("requires evidence of atomicity for multiple transactions", async () => {
      await expectRejects(
        run({
          receipts: [
            mined,
            { ...mined, transactionHash: `0x${"ef".repeat(32)}` },
          ],
        }),
        "atomic",
      );
    });

    for (const [description, response] of [
      [
        "mixed outcomes",
        {
          atomic: true,
          receipts: [
            mined,
            {
              ...mined,
              status: "reverted",
              transactionHash: `0x${"ef".repeat(32)}`,
            },
          ],
        },
      ],
      [
        "partial failure",
        {
          status: "failure",
          statusCode: 600,
          receipts: [{ ...mined, status: "reverted" }],
        },
      ],
      [
        "a reverted transaction without a mined block",
        {
          receipts: [{ ...mined, status: "reverted", blockNumber: undefined }],
        },
      ],
      [
        "an unidentified transaction",
        {
          receipts: [
            { ...mined, status: "reverted", transactionHash: undefined },
          ],
        },
      ],
    ] as const) {
      it(`does not treat ${description} as a catchable batch revert`, async () => {
        const error = await run(response).then(
          () => null,
          (err) => err,
        );
        expect(error).to.be.instanceOf(Error);
        expect(error).not.to.be.instanceOf(RevertError);
      });
    }

    for (const [reason, change] of [
      ["missing status", { status: undefined }],
      ["pending status", { status: "pending" }],
      ["missing block", { blockNumber: undefined }],
      ["invalid block", { blockNumber: -1n }],
      ["invalid hash", { transactionHash: "0x01" }],
      ["missing logs", { logs: undefined }],
      ["a log from another block", { logs: [{ blockNumber: "0x5" }] }],
      [
        "a log at another transaction index",
        { transactionIndex: 0, logs: [{ transactionIndex: "0x1" }] },
      ],
      ["removed log", { logs: [{ removed: true }] }],
      [
        "unrelated log",
        { logs: [{ transactionHash: `0x${"ef".repeat(32)}` }] },
      ],
    ] as const) {
      it(`does not confirm a batch receipt with ${reason}`, async () => {
        await expectRejects(
          run({ receipts: [{ ...mined, ...change }] }),
          "receipt",
        );
      });
    }

    it("accepts matching RPC quantities and formatted event positions", async () => {
      const logs = [{ blockNumber: "0x4", transactionIndex: "0x0" }];
      const result = await run({
        receipts: [{ ...mined, transactionIndex: 0, logs }],
      });
      expect(result).to.have.property("logs").eql(logs);
    });

    it("does not attach the same receipt twice", async () => {
      await expectRejects(
        run({ atomic: true, receipts: [mined, mined] }),
        "duplicate",
      );
    });

    it("keeps every transaction hash in the wallet's order", async () => {
      const second = `0x${"ee".repeat(32)}`;
      const result = await run({
        atomic: true,
        receipts: [mined, { ...mined, transactionHash: second }],
      });
      expect(result).to.have.property("transactionHashes").eql([hash, second]);
    });

    it("keeps a mined hash on a failed wallet status", async () => {
      const sent: string[] = [];
      await expectRejects(run({ status: "failure" }, sent), "batch failed");
      expect(sent).to.eql([hash]);
    });
  });

  it("reports the batch's transaction hash once the wallet returns receipts", async () => {
    const hash = `0x${"cd".repeat(32)}` as const;
    const sent: string[] = [];
    const action: BatchedAction = {
      type: "batched",
      chainId: 1,
      from: FROM,
      actions: [{ to: TO, data: "0x1234" }],
    };
    const result = (await handlers.batched(
      action,
      makeCtx({
        walletClient: {
          switchChain: async () => {},
          sendCalls: async () => ({ id: "0x1" }),
          waitForCallsStatus: async () => ({
            status: "success",
            receipts: [
              {
                status: "success",
                logs: [],
                transactionHash: hash,
                blockNumber: 4n,
              },
            ],
          }),
        } as any,
        onSent: (h) => sent.push(h),
      }),
    )) as { status: string; blockNumber?: bigint };
    expect(sent).to.deep.equal([hash]);
    // A mined batch: the transaction box counts it as confirmed.
    expect(result.status).to.equal("success");
    expect(result.blockNumber).to.equal(4n);
  });
  describe("a batch the wallet refuses as too large", () => {
    const action: BatchedAction = {
      type: "batched",
      chainId: 1,
      from: FROM,
      actions: Array.from({ length: 14 }, () => ({
        to: TO,
        data: "0x1234" as const,
      })),
    };
    const refusing = (err: Error) =>
      makeCtx({
        walletClient: {
          switchChain: async () => {},
          sendCalls: async () => {
            throw err;
          },
        } as any,
      });

    it("says how many calls MetaMask takes, read from its refusal", async () => {
      // What viem hands back for MetaMask's 5740 refusal.
      const err = new BundleTooLargeError(
        Object.assign(new Error("Batch size cannot exceed 10. got: 14"), {
          code: 5740,
        }),
      );
      await expectRejects(
        handlers.batched(action, refusing(err)),
        "MetaMask takes at most 10 calls in one batch, and this batch has 14. Split it into batches of up to 10 calls, or run it through a Safe (safe:execute) to keep it in one transaction.",
      );
    });

    it("does not name a limit another wallet did not give", async () => {
      const err = new BundleTooLargeError(
        Object.assign(new Error("Too many calls"), { code: 5740 }),
      );
      await expectRejects(
        handlers.batched(action, refusing(err)),
        "Your wallet refused this batch of 14 calls as too large. Split it into smaller batches, or run it through a Safe (safe:execute) to keep it in one transaction.",
      );
    });

    it("leaves other wallet errors as they are", async () => {
      const err = new UserRejectedRequestError(new Error("User rejected"));
      try {
        await handlers.batched(action, refusing(err));
        throw new Error("Expected handler to throw");
      } catch (caught) {
        expect(caught).to.equal(err);
      }
    });
  });

  describe("a wallet that cannot send a batch, for an account delegated with EIP-7702", () => {
    const DELEGATE = "0x63c0c19a282a1B52b07dD5a65b58948A07DAE32B" as const;
    const DESIGNATOR = `0xef0100${DELEGATE.slice(2).toLowerCase()}` as const;
    const HASH = `0x${"ab".repeat(32)}` as const;
    const action: BatchedAction = {
      type: "batched",
      chainId: 1,
      from: FROM,
      actions: [
        { to: TO, data: "0x1234" },
        { to: FROM, value: 5n },
      ],
    };
    const noBatches = () =>
      new MethodNotFoundRpcError(new Error("wallet_sendCalls does not exist"));

    function setup({
      refusal = noBatches() as Error,
      code = DESIGNATOR as string | undefined,
      supports = (async () => true) as () => Promise<boolean>,
      status = "success",
      account = FROM as string,
      logs = [] as unknown[],
    } = {}) {
      const sent: any[] = [];
      const hashes: string[] = [];
      const read = { code: 0 };
      const ctx = makeCtx({
        walletClient: {
          account: { address: account, type: "json-rpc" },
          switchChain: async () => {},
          sendCalls: async () => {
            throw refusal;
          },
          sendTransaction: async (request: any) => {
            sent.push(request);
            return HASH;
          },
        } as any,
        getPublicClient: () =>
          ({
            getCode: async () => {
              read.code++;
              return code;
            },
            readContract: supports,
            waitForTransactionReceipt: async () => ({
              status,
              transactionHash: HASH,
              blockNumber: 7n,
              logs,
            }),
          }) as any,
        onSent: (hash) => hashes.push(hash),
      });
      return { ctx, sent, hashes, read, refusal };
    }

    async function rejection(promise: Promise<unknown>): Promise<any> {
      try {
        await promise;
      } catch (err) {
        return err;
      }
      throw new Error("Expected handler to throw");
    }

    it("sends the batch as one transaction to the account, run by its delegate", async () => {
      const { ctx, sent, hashes } = setup();
      const receipt = (await handlers.batched(action, ctx)) as {
        status: string;
        blockNumber: bigint;
      };
      expect(sent).to.have.length(1);
      expect(sent[0].to).to.equal(FROM);
      expect(sent[0].data).to.equal(
        encodeBatchExecute([
          { to: TO, data: "0x1234", value: 0n },
          { to: FROM, data: undefined, value: 5n },
        ]),
      );
      // The calls' ether is the account's own: the transaction carries none.
      expect(sent[0].value).to.equal(undefined);
      expect(hashes).to.deep.equal([HASH]);
      expect(receipt.status).to.equal("success");
      expect(receipt.blockNumber).to.equal(7n);
    });

    it("uses the run's account for delegation when the wallet has no selected account", async () => {
      const { ctx, sent } = setup();
      ctx.walletClient = { ...ctx.walletClient, account: undefined };
      await handlers.batched(action, ctx);
      expect(sent).to.have.length(1);
      expect(sent[0].account).to.equal(FROM);
    });

    it("does the same for a wallet that cannot make a batch atomic", async () => {
      const { ctx, sent } = setup({
        refusal: new AtomicityNotSupportedError(new Error("no atomic batch")),
      });
      await handlers.batched(action, ctx);
      expect(sent).to.have.length(1);
    });

    // Wallets answer in their own words, with or without viem's errors.
    for (const [what, refusal] of [
      ...[-32601, -32004, 4200, 5760].map(
        (code) =>
          [
            `the code ${code}`,
            Object.assign(new Error("refused"), { code }),
          ] as const,
      ),
      ...[
        "The method wallet_sendCalls does not exist / is not available.",
        "Missing or invalid. request() method: wallet_sendCalls",
        "data did not match any variant of untagged enum EthRpc",
        "Account upgraded to unsupported contract version",
        "EIP-7702 not supported on this chain",
        "Unsupported wc_ method. wallet_sendCalls",
      ].map((message) => [`"${message}"`, new Error(message)] as const),
      [
        "a code inside another error",
        new Error("request failed", {
          cause: new Error("rpc", {
            cause: Object.assign(new Error("refused"), { code: 4200 }),
          }),
        }),
      ],
      [
        "words in an error's details",
        Object.assign(new Error("request failed"), {
          details: "EIP-7702 not supported",
        }),
      ],
    ] as const)
      it(`takes ${what} as a wallet that sends no batches`, async () => {
        const { ctx, sent } = setup({ refusal });
        await handlers.batched(action, ctx);
        expect(sent).to.have.length(1);
      });

    it("does not send again after an error that does not say why", async () => {
      // The wallet may have sent the batch: a second one could pay twice.
      for (const refusal of [
        new UnknownRpcError(new Error("something went wrong")),
        new Error("timeout"),
        Object.assign(new Error("internal error"), { code: -32603 }),
      ]) {
        const { ctx, sent } = setup({ refusal });
        expect(await rejection(handlers.batched(action, ctx))).to.equal(
          refusal,
        );
        expect(sent).to.have.length(0);
      }
    });

    it("gives the transaction the most gas when the run asks for it", async () => {
      const most = makeDefaultHandlers({
        account: FROM,
        maximizeGasLimit: true,
      });
      const { ctx, sent } = setup();
      await most.batched(action, ctx);
      expect(sent[0].gas).to.equal(16_777_216n);
      const plain = setup();
      await handlers.batched(action, plain.ctx);
      expect(plain.sent[0].gas).to.equal(undefined);
    });

    it("checks what each of its transactions had to do", async () => {
      const address = TO;
      const successTopic = `0x${"11".repeat(32)}` as const;
      const failureTopic = `0x${"22".repeat(32)}` as const;
      const checked: BatchedAction = {
        ...action,
        actions: [
          { to: FROM, value: 5n },
          {
            to: TO,
            data: "0x1234",
            receiptCheck: { address, successTopic, failureTopic },
          },
        ],
      };
      const log = (topic: string) => ({ address, topics: [topic], data: "0x" });
      await handlers.batched(checked, setup({ logs: [log(successTopic)] }).ctx);
      const failed = await rejection(
        handlers.batched(checked, setup({ logs: [log(failureTopic)] }).ctx),
      );
      expect(failed.message).to.include("ExecutionFailure");
      const missing = await rejection(handlers.batched(checked, setup().ctx));
      expect(missing.message).to.include("missing the expected success event");
    });

    it("says what to do when the account has no delegation", async () => {
      const { ctx, sent, refusal } = setup({ code: "0x" });
      const err = await rejection(handlers.batched(action, ctx));
      expect(err.message).to.include(
        "Your wallet cannot send a batch of calls, and 0x3aD7...D4e3 has no EIP-7702 delegation that runs one.",
      );
      expect(err.cause).to.equal(refusal);
      expect(sent).to.have.length(0);
    });

    it("does not send through a delegate that does not say it runs batches", async () => {
      for (const supports of [
        async () => false,
        async () => {
          throw new Error("execution reverted");
        },
      ]) {
        const { ctx, sent } = setup({ supports });
        const err = await rejection(handlers.batched(action, ctx));
        expect(err.message).to.include("has no EIP-7702 delegation");
        expect(sent).to.have.length(0);
      }
    });

    it("leaves a refusal by the user as it is, without reading the account", async () => {
      const refusal = new UserRejectedRequestError(new Error("User rejected"));
      const { ctx, sent, read } = setup({ refusal });
      expect(await rejection(handlers.batched(action, ctx))).to.equal(refusal);
      expect(read.code).to.equal(0);
      expect(sent).to.have.length(0);
    });

    it("never calls an account other than the wallet's own", async () => {
      const { ctx, sent } = setup({ account: TO });
      let asked = false;
      ctx.walletClient.switchChain = async () => {
        asked = true;
      };
      await expectRejects(handlers.batched(action, ctx), "wallet account");
      expect(asked).to.equal(false);
      expect(sent).to.have.length(0);
    });

    it("reports a batch that reverted as a revert", async () => {
      const { ctx } = setup({ status: "reverted" });
      const err = await rejection(handlers.batched(action, ctx));
      expect(err).to.be.instanceOf(RevertError);
      expect(err.message).to.include(HASH);
    });
  });
});
