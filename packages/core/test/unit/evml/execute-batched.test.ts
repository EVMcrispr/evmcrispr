import { describe, it } from "bun:test";
import type { BatchedAction } from "@evmcrispr/sdk";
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
            receipts: [{ logs: [], transactionHash: hash, blockNumber: 4n }],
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
      const { ctx, sent, refusal } = setup({ account: TO });
      expect(await rejection(handlers.batched(action, ctx))).to.equal(refusal);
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
