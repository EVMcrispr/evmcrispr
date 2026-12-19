import { describe, it } from "bun:test";
import type { TransactionAction } from "@evmcrispr/sdk";
import { failureTiming, silentReport } from "@evmcrispr/sdk/host";
import { expect } from "@evmcrispr/test-utils";
import { encodeErrorResult, parseAbi } from "viem";
import type { ActionHandlerCtx } from "../../../src/evml/execute";
import { makeDefaultHandlers } from "../../../src/evml/execute";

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
          transactionHash: HASH,
        }),
      }) as any,
    report: silentReport,
    next: async () => undefined,
  };
  return ctx;
}

describe("evml > execute > transaction handler", () => {
  const handlers = makeDefaultHandlers({
    account: FROM,
    maximizeGasLimit: false,
  });
  const action: TransactionAction = { to: TO, data: "0x1234", chainId: 1 };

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

  it("says why an assertion does not hold", async () => {
    const check = (data?: `0x${string}`) =>
      Promise.resolve(
        handlers.transaction({ ...action, readOnly: true } as never, {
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
