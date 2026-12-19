import { describe, it } from "bun:test";
import type { BatchedAction } from "@evmcrispr/sdk";
import { silentReport } from "@evmcrispr/sdk";
import { expect } from "@evmcrispr/test-utils";
import { BundleTooLargeError, UserRejectedRequestError } from "viem";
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
});
